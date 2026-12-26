"""API HTTP local (Starlette + Uvicorn) para ciclo de vida, voces y evolución de Soras."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx
import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse
from starlette.routing import Route

from audio.hf_voices import list_installed_voices
from audio.tts import PiperTTSEngine
from brain.persona_exporter import (
    TamperedPersonaError,
    apply_audit_edits,
    autocomplete_character_blueprint,
    build_sorapack_zip,
    get_or_create_signing_secret,
    prepare_export_payload,
    resolve_imported_voice,
    sign_payload_object,
    substitute_user_placeholder,
    verify_and_inspect_sora_file,
    verify_signed_object,
)
from brain.personality_catalog import ARCHETYPE_CARDS, get_catalog_payload
from brain.model_runtime import ModelRuntime
from brain.sora_prompt_assembler import TAG_TO_VISUAL_STATE, assemble_sora_messages, strip_emotion_tag
# MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
# from brain.sora_room import SoraRoomEngine
from config import PIPER_MODELS_DIR, PROJECT_ROOT
from core.feature_flags import FeatureFlagRegistry
from core.settings import load_or_create_settings
from integrations.inbound import InboundError
from integrations.secrets import SecretStore, SecretStoreError
from memory.sora_store import ImmutableSoraError, SoraStore
from server.feature_flags import (
    FLAGS_PATH,
    get_system_flags,
    require_flag_response,
    update_system_flags,
)
from server.local_auth import check_local_token, token_matches
from server.remote_page import render_remote_page

logger = logging.getLogger(__name__)


def _list_bundled_vrms() -> list[dict[str, str]]:
    avatars_dir = PROJECT_ROOT / "avatars"
    if not avatars_dir.exists():
        return []
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for pattern in ("*.vrm", "*.pmx", "*.pmd", "*.model3.json", "*.glb", "*.gltf", "*.fbx", "*.dae", "*.obj"):
        for p in sorted(avatars_dir.rglob(pattern)):
            s = str(p)
            if s not in seen:
                seen.add(s)
                kind = "Live2D" if p.name.endswith(".model3.json") else p.suffix.upper().lstrip(".")
                out.append({"name": f"{p.stem} ({kind})", "path": s})
    return out


async def _generate_greeting_text(
    sora: dict[str, Any],
    ollama_base_url: str,
    model: str,
    num_ctx: int,
    *,
    user_profile: dict[str, Any] | None = None,
    user_facts: list[dict[str, Any]] | None = None,
    model_runtime: ModelRuntime | None = None,
) -> tuple[str, str]:
    core = sora["core_dna"]
    arch = ARCHETYPE_CARDS.get(core.get("archetype", ""), {})
    fallback_raw = str(arch.get("sample_phrase") or f"[happy] ¡Hola, {core['user_nickname']}! Ya desperté.").strip()

    messages = assemble_sora_messages(
        sora,
        sora.get("evolution"),
        [],
        f"Acabas de despertar por primera vez frente a {core['user_nickname']}. Salúdalo con 1 o 2 frases muy naturales fieles a tu personalidad.",
        max_history_messages=0,
        user_profile=user_profile,
        user_facts=user_facts,
    )
    payload: dict[str, Any] = {
        "model": model,
        "stream": False,
        "options": {
            "num_ctx": num_ctx,
            "temperature": core.get("llm_params", {}).get("temperature", 0.78),
            "repeat_penalty": core.get("llm_params", {}).get("repeat_penalty", 1.12),
        },
        "messages": messages,
    }
    if "qwen3" in model.lower():
        payload["think"] = False
    try:
        async with httpx.AsyncClient(base_url=ollama_base_url.rstrip("/"), timeout=httpx.Timeout(6.5)) as client:
            if model_runtime is None:
                resp = await client.post("/api/chat", json=payload)
                resp.raise_for_status()
                raw = (resp.json().get("message", {}).get("content") or "").strip()
            else:
                async with model_runtime.lease(model):
                    resp = await client.post("/api/chat", json=payload)
                    resp.raise_for_status()
                    raw = (resp.json().get("message", {}).get("content") or "").strip()
            if raw:
                return strip_emotion_tag(raw)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Saludo por plantilla offline (%s).", exc)
    return strip_emotion_tag(fallback_raw)


def create_sora_api_app(
    store: SoraStore,
    tts: PiperTTSEngine,
    *,
    ollama_base_url: str = "http://127.0.0.1:11434",
    ollama_model: str = "qwen3:4b",
    num_ctx: int = 4096,
    feature_flags: FeatureFlagRegistry | None = None,
    system_flags_path: Path = FLAGS_PATH,
    on_activate: Callable[[str], Awaitable[None]] | None = None,
    on_deleted: Callable[[str], Awaitable[None]] | None = None,
    integration_registry: Any = None,
    local_api_token: str | None = None,
    model_runtime: ModelRuntime | None = None,
) -> Starlette:
    flags = feature_flags or FeatureFlagRegistry()
    model_provider_names = ("openai", "anthropic", "gemini", "openrouter")

    async def get_model_provider_status(request: Request) -> JSONResponse:
        blocked = check_local_token(request, local_api_token)
        if blocked is not None:
            return blocked
        secrets = SecretStore()
        return JSONResponse(
            {
                "ok": True,
                "secure_store_available": secrets.available(),
                "providers": {
                    provider: secrets.has(f"model-provider:{provider}:api-key")
                    or any(
                        os.environ.get(key, "").strip()
                        for key in {
                            "openai": ("OPENAI_API_KEY", "DEEPSEEK_API_KEY"),
                            "anthropic": ("ANTHROPIC_API_KEY",),
                            "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
                            "openrouter": ("OPENROUTER_API_KEY",),
                        }[provider]
                    )
                    for provider in model_provider_names
                },
            }
        )

    async def update_model_provider_secret(request: Request) -> JSONResponse:
        blocked = check_local_token(request, local_api_token)
        if blocked is not None:
            return blocked
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "JSON inválido."}, status_code=400)
        provider = str(body.get("provider") or "").strip().lower() if isinstance(body, dict) else ""
        if provider not in model_provider_names:
            return JSONResponse({"ok": False, "error": "Proveedor no válido."}, status_code=400)
        secret_name = f"model-provider:{provider}:api-key"
        secrets = SecretStore()
        if bool(body.get("clear")):
            try:
                secrets.delete(secret_name)
            except OSError:
                return JSONResponse({"ok": False, "error": "No se pudo quitar la clave guardada."}, status_code=503)
            return JSONResponse({"ok": True, "configured": False})
        api_key = str(body.get("api_key") or "").strip()
        if not api_key:
            return JSONResponse({"ok": False, "error": "Escribe una clave o elige quitar la guardada."}, status_code=400)
        if not secrets.available():
            return JSONResponse(
                {"ok": False, "error": "El almacén cifrado de Windows no está disponible."},
                status_code=503,
            )
        try:
            secrets.set(secret_name, api_key)
        except (SecretStoreError, OSError):
            return JSONResponse(
                {"ok": False, "error": "No se pudo guardar la clave en el almacén cifrado."},
                status_code=503,
            )
        return JSONResponse({"ok": True, "configured": True})

    async def list_local_model_profiles(request: Request) -> JSONResponse:
        blocked = check_local_token(request, local_api_token)
        if blocked is not None:
            return blocked
        try:
            async with httpx.AsyncClient(base_url=ollama_base_url.rstrip("/"), timeout=httpx.Timeout(4.0)) as client:
                response = await client.get("/api/tags")
                response.raise_for_status()
                payload = response.json()
            settings = load_or_create_settings(PROJECT_ROOT, PROJECT_ROOT / "backend")
            vram_mb = int((settings.get("hardware") or {}).get("vram_mb", 0) or 0)
            models: list[dict[str, Any]] = []
            for row in payload.get("models", []) if isinstance(payload, dict) else []:
                if not isinstance(row, dict):
                    continue
                details = row.get("details") if isinstance(row.get("details"), dict) else {}
                parameter_size = str(details.get("parameter_size") or "")
                match = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*B\b", parameter_size, re.IGNORECASE)
                billions = float(match.group(1)) if match else 0.0
                quantization = str(details.get("quantization_level") or "").upper()
                size_bytes = int(row.get("size", 0) or 0)
                fits_fast = (
                    3.0 <= billions <= 8.0
                    and quantization == "Q4_K_M"
                    and vram_mb > 0
                    and size_bytes <= int(vram_mb * 1024 * 1024 * 0.84)
                )
                models.append(
                    {
                        "name": str(row.get("name") or row.get("model") or ""),
                        "parameter_size": parameter_size,
                        "quantization": quantization,
                        "size_bytes": size_bytes,
                        "fits_fast_profile": fits_fast,
                    }
                )
            recommended = next((item["name"] for item in models if item["fits_fast_profile"]), "")
            return JSONResponse({"ok": True, "vram_mb": vram_mb, "models": models, "recommended": recommended})
        except (httpx.HTTPError, ValueError, TypeError):
            return JSONResponse({"ok": False, "error": "No se pudo consultar el catálogo local de Ollama."}, status_code=503)

    def _global_fish_key() -> str:
        try:
            from integrations.secrets import SecretStore

            secret = SecretStore().get("tts:fish_api_key")
            if secret:
                return secret
        except Exception:  # noqa: BLE001
            pass
        settings = load_or_create_settings(PROJECT_ROOT, PROJECT_ROOT / "backend")
        return str(settings.get("tts", {}).get("fish_api_key") or tts.cfg.fish_api_key or "").strip()

    # MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
    # room_engine = SoraRoomEngine(
    #     store,
    #     tts,
    #     ollama_base_url=ollama_base_url,
    #     ollama_model=ollama_model,
    #     num_ctx=num_ctx,
    #     fish_key_getter=_global_fish_key,
    # )

    async def get_flags(_request: Request) -> JSONResponse:
        return JSONResponse(flags.as_dict())

    async def get_catalog(_request: Request) -> JSONResponse:
        cat = get_catalog_payload()
        voices = list_installed_voices(PIPER_MODELS_DIR)
        cat["voices"] = voices
        cat["vrm_models"] = _list_bundled_vrms()
        cat["fish_api_key_configured"] = bool(_global_fish_key())
        cat["flags"] = flags.as_dict()
        return JSONResponse(cat)

    async def list_soras(_request: Request) -> JSONResponse:
        return JSONResponse({"soras": store.list_soras()})

    async def create_sora(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)

        try:
            sora = store.create_sora(
                name=str(body.get("name", "")),
                user_nickname=str(body.get("user_nickname", "")),
                archetype_card=str(body.get("archetype_card", "")),
                modifier_cards=list(body.get("modifier_cards") or []),
                source_vrm_path=str(body.get("vrm_path", "")),
                voice_provider=str(body.get("voice_provider", "piper")),
                voice_id=str(body.get("voice_id", "")),
                fallback_voice_provider=str(body.get("fallback_voice_provider", "piper")),
                fallback_voice_id=str(body.get("fallback_voice_id", "es_MX-claude-high|0")),
                thumbnail_path=str(body.get("thumbnail_path", "")),
                custom_persona=body.get("custom_persona") if isinstance(body.get("custom_persona"), dict) else None,
                locked=int(body.get("locked", 1)),
                relationship_role=str(body.get("relationship_role", "")),
                shared_lore=str(body.get("shared_lore", "")),
                response_length=str(body.get("response_length", "concise")),
                character_blueprint=body.get("character_blueprint") if isinstance(body.get("character_blueprint"), dict) else None,
                axes_override=body.get("axes") if isinstance(body.get("axes"), dict) else None,
            )
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"error": f"No se pudo crear Sora: {exc}"}, status_code=500)

        return JSONResponse({"sora": sora}, status_code=201)

    async def get_sora_detail(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        messages = store.get_recent_messages(sid, limit=20)
        return JSONResponse({"sora": sora, "messages": messages})

    async def update_sora(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)

        try:
            updated = store.update_sora(sid, body if isinstance(body, dict) else {})
            return JSONResponse({"sora": updated})
        except KeyError:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        except ImmutableSoraError as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    async def delete_sora(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        deleted = store.delete_sora(sid)
        if not deleted:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        if on_deleted is not None:
            await on_deleted(sid)
        return JSONResponse({"ok": True, "id": sid})

    async def preview_voice(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)

        provider = str(body.get("voice_provider", "piper")).strip().lower()
        voice_id = str(body.get("voice_id", "")).strip()
        arch_id = str(body.get("archetype_card", "tsundere")).strip()
        custom_text = str(body.get("text", "")).strip()
        if not custom_text:
            raw_sample = ARCHETYPE_CARDS.get(arch_id, {}).get("sample_phrase") or "[happy] Hola, ya estoy lista."
            _, custom_text = strip_emotion_tag(raw_sample)

        fish_key = str(body.get("fish_api_key", "")).strip() or _global_fish_key()

        try:
            pcm, sw, ch, rate, _, active_prov = await asyncio.to_thread(
                tts.synthesize_with_profile,
                custom_text,
                provider=provider,
                voice_id=voice_id,
                fish_api_key=fish_key,
                allow_fallback=False,
            )
            audio_b64 = tts.pcm_to_wav_base64(pcm, sw, ch, rate)
            return JSONResponse(
                {
                    "ok": True,
                    "text": custom_text,
                    "provider": active_prov,
                    "audio_base64": audio_b64,
                }
            )
        except Exception as exc:
            status = 400 if "API Key" in str(exc) or "reference_id" in str(exc) else 502
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=status)

    async def sora_greeting(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)

        emotion_tag, clean_text = await _generate_greeting_text(
            sora,
            ollama_base_url,
            ollama_model,
            num_ctx,
            user_profile=store.get_user_profile(),
            user_facts=store.list_user_facts(limit=10),
            model_runtime=model_runtime,
        )
        fish_key = _global_fish_key()

        pcm, sw, ch, rate, used_fallback, active_prov = await asyncio.to_thread(
            tts.synthesize_with_profile,
            clean_text,
            provider=sora["voice_provider"],
            voice_id=sora["voice_id"],
            fallback_provider=sora["fallback_voice_provider"],
            fallback_voice_id=sora["fallback_voice_id"],
            fish_api_key=fish_key,
            allow_fallback=True,
        )
        audio_b64 = tts.pcm_to_wav_base64(pcm, sw, ch, rate)
        store.append_chat_message(sid, "assistant", clean_text, emotion_tag=emotion_tag)
        store.touch_last_active(sid)

        raw_key = emotion_tag.strip("[]").lower()
        return JSONResponse(
            {
                "text": clean_text,
                "emotion_tag": emotion_tag,
                "visual_state": TAG_TO_VISUAL_STATE.get(raw_key, "saludo"),
                "audio_base64": audio_b64,
                "used_fallback": used_fallback,
                "active_provider": active_prov,
            }
        )

    async def activate_sora(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        store.touch_last_active(sid)
        if on_activate is not None:
            await on_activate(sid)
        updated = store.get_sora(sid)
        messages = store.get_recent_messages(sid, limit=20)
        return JSONResponse({"ok": True, "sora": updated, "messages": messages})

    async def delete_evolution_rule(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        rid = request.path_params["rule_id"]
        evo = store.delete_learned_rule(sid, rid)
        if evo is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "evolution": evo})

    async def reset_evolution(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        evo = store.reset_evolution(sid)
        if evo is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "evolution": evo})

    async def seal_sora_endpoint(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sealed = store.seal_sora(sid)
        if sealed is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "sora": sealed})

    async def clone_sora_endpoint(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        try:
            body = await request.json()
        except Exception:
            body = {}
        cloned = store.clone_sora_editable(
            sid,
            new_name=str(body.get("name", "")).strip() or None if isinstance(body, dict) else None,
            user_nickname=str(body.get("user_nickname", "")).strip() or None if isinstance(body, dict) else None,
        )
        if cloned is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "sora": cloned}, status_code=201)

    async def get_user_profile_endpoint(_request: Request) -> JSONResponse:
        return JSONResponse({"profile": store.get_user_profile()})

    async def update_user_profile_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        try:
            prof = store.update_user_profile(body if isinstance(body, dict) else {})
            return JSONResponse({"ok": True, "profile": prof})
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    async def list_user_facts_endpoint(_request: Request) -> JSONResponse:
        return JSONResponse({"facts": store.list_user_facts()})

    async def add_user_fact_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        item = store.add_user_fact(
            str(body.get("fact", "")),
            source_sora_id=str(body.get("source_sora_id", "")),
        )
        if item is None:
            return JSONResponse({"error": "Hecho vacío o demasiado corto"}, status_code=400)
        return JSONResponse({"ok": True, "fact": item, "facts": store.list_user_facts()}, status_code=201)

    async def update_user_fact_endpoint(request: Request) -> JSONResponse:
        try:
            fid = int(request.path_params["fact_id"])
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Petición inválida"}, status_code=400)
        try:
            item = store.update_user_fact(fid, str(body.get("fact", "")))
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        if item is None:
            return JSONResponse({"error": "Hecho no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "fact": item, "facts": store.list_user_facts()})

    async def delete_user_fact_endpoint(request: Request) -> JSONResponse:
        try:
            fid = int(request.path_params["fact_id"])
        except ValueError:
            return JSONResponse({"error": "ID inválido"}, status_code=400)
        ok = store.delete_user_fact(fid)
        if not ok:
            return JSONResponse({"error": "Hecho no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "facts": store.list_user_facts()})

    async def autocomplete_persona_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        bp, used_llm = await autocomplete_character_blueprint(
            str(body.get("description", "")),
            archetype_card=str(body.get("archetype_card", "tsundere")),
            name=str(body.get("name", "Sora")),
            user_nickname=str(body.get("user_nickname", "tú")),
            ollama_base_url=ollama_base_url,
            model=ollama_model,
            num_ctx=num_ctx,
            runtime=model_runtime,
        )
        return JSONResponse({"ok": True, "blueprint": bp, "used_llm": used_llm})

    async def prepare_export_endpoint(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        res = await prepare_export_payload(
            sora,
            sora.get("evolution"),
            user_profile=store.get_user_profile(),
            user_facts=store.list_user_facts(limit=15),
            ollama_base_url=ollama_base_url,
            model=ollama_model,
            num_ctx=num_ctx,
            runtime=model_runtime,
        )
        return JSONResponse({"ok": True, **res})

    async def export_sign_endpoint(request: Request) -> JSONResponse:
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        try:
            body = await request.json()
        except Exception:
            body = {}

        fmt = str(body.get("format") or "sora.json").strip().lower()
        if fmt not in ("sora.json", "sorapack"):
            return JSONResponse({"error": "Formato no soportado; usa 'sora.json' o 'sorapack'."}, status_code=400)

        base_payload = body.get("payload")
        if not isinstance(base_payload, dict):
            prep = await prepare_export_payload(
                sora,
                sora.get("evolution"),
                user_profile=store.get_user_profile(),
                user_facts=store.list_user_facts(limit=15),
                ollama_base_url=ollama_base_url,
                model=ollama_model,
                num_ctx=num_ctx,
                runtime=model_runtime,
            )
            base_payload = prep["payload"]

        edited_payload = apply_audit_edits(
            base_payload,
            body.get("audit_edits") if isinstance(body.get("audit_edits"), dict) else None,
            user_nickname=sora.get("user_nickname", ""),
            user_profile=store.get_user_profile(),
            user_facts=store.list_user_facts(limit=15),
        )
        secret = get_or_create_signing_secret(store.user_data_dir)
        signed_persona = sign_payload_object(edited_payload, signing_secret=secret)

        slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", sora["name"]).strip("_").lower() or "sora"
        output_raw = str(body.get("output_path") or "").strip()

        if fmt == "sora.json":
            if output_raw:
                out_path = Path(output_raw)
                out_path.parent.mkdir(parents=True, exist_ok=True)
                out_path.write_text(json.dumps(signed_persona, ensure_ascii=False, indent=2), encoding="utf-8")
            return JSONResponse(
                {
                    "ok": True,
                    "format": "sora.json",
                    "suggested_filename": f"{slug}.sora.json",
                    "signed_persona": signed_persona,
                    "output_path": output_raw,
                }
            )

        exports_dir = store.user_data_dir / "exports"
        dest_zip = Path(output_raw) if output_raw else (exports_dir / f"{slug}.sorapack")
        build_sorapack_zip(signed_persona, sora, dest_zip, signing_secret=secret)
        return JSONResponse(
            {
                "ok": True,
                "format": "sorapack",
                "suggested_filename": f"{slug}.sorapack",
                "output_path": str(dest_zip),
                "signed_persona": signed_persona,
            }
        )

    def _inspect_import_body(body: dict[str, Any], stage_dir: Path | None = None) -> dict[str, Any]:
        secret = get_or_create_signing_secret(store.user_data_dir)
        file_path = str(body.get("file_path") or "").strip()
        content_json = body.get("content_json")
        content_b64 = str(body.get("content_base64") or "").strip()

        if file_path:
            return verify_and_inspect_sora_file(Path(file_path), signing_secret=secret, extract_dir=stage_dir)
        if isinstance(content_json, dict):
            clean = verify_signed_object(content_json, signing_secret=secret)
            return {"format": "sora.json", "data": clean, "primary_model": None, "extracted_model_path": "", "extracted_thumb_path": ""}
        if content_b64:
            raw_bytes = base64.b64decode(content_b64)
            tmp_dir = Path(tempfile.mkdtemp(prefix="sora_imp_"))
            try:
                fn = Path(str(body.get("filename") or "import.sora.json")).name
                tmp_file = tmp_dir / fn
                tmp_file.write_bytes(raw_bytes)
                return verify_and_inspect_sora_file(tmp_file, signing_secret=secret, extract_dir=stage_dir)
            finally:
                shutil.rmtree(tmp_dir, ignore_errors=True)
        raise ValueError("Debes proporcionar file_path, content_json o content_base64.")

    def _check_kokoro_installed() -> bool:
        kokoro_dir = PROJECT_ROOT / "backend" / "models" / "kokoro"
        return kokoro_dir.is_dir() and any(kokoro_dir.glob("*.onnx"))

    async def import_preview_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        try:
            inspected = _inspect_import_body(body if isinstance(body, dict) else {})
        except TamperedPersonaError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=422)
        except (ValueError, FileNotFoundError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

        clean_data = inspected["data"]
        installed_voices = list_installed_voices(PIPER_MODELS_DIR)
        prov, vid, fb_prov, fb_id, used_fb = resolve_imported_voice(
            clean_data["voice_preset"],
            installed_voices,
            fish_api_key_configured=bool(_global_fish_key()),
            kokoro_installed=_check_kokoro_installed(),
        )
        return JSONResponse(
            {
                "ok": True,
                "format": inspected["format"],
                "persona": clean_data["persona"],
                "evolution_seed": clean_data["evolution_seed"],
                "voice_preset": clean_data["voice_preset"],
                "resolved_voice": {
                    "voice_provider": prov,
                    "voice_id": vid,
                    "fallback_voice_provider": fb_prov,
                    "fallback_voice_id": fb_id,
                    "used_voice_fallback": used_fb,
                },
                "needs_vrm_selection": inspected["format"] != "sorapack",
                "primary_model": inspected["primary_model"],
            }
        )

    async def import_confirm_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"error": "Cuerpo inválido"}, status_code=400)

        stage_dir = Path(tempfile.mkdtemp(prefix="sora_stage_"))
        try:
            try:
                inspected = _inspect_import_body(body, stage_dir=stage_dir)
            except TamperedPersonaError as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=422)
            except (ValueError, FileNotFoundError) as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

            user_nick = str(body.get("user_nickname") or "tú").strip()[:40] or "tú"
            hydrated = substitute_user_placeholder(inspected["data"], user_nick)
            p = hydrated["persona"]
            dna = p["core_dna"]
            evo_seed = hydrated["evolution_seed"]

            installed_voices = list_installed_voices(PIPER_MODELS_DIR)
            prov, vid, fb_prov, fb_id, used_fb = resolve_imported_voice(
                hydrated["voice_preset"],
                installed_voices,
                fish_api_key_configured=bool(_global_fish_key()),
                kokoro_installed=_check_kokoro_installed(),
            )

            model_path = inspected["extracted_model_path"] if inspected["format"] == "sorapack" else str(body.get("vrm_path") or "").strip()
            if not model_path:
                bundled = _list_bundled_vrms()
                if bundled:
                    model_path = bundled[0]["path"]
            if not model_path:
                return JSONResponse({"ok": False, "error": "Selecciona un modelo .vrm para completar la importación."}, status_code=400)

            try:
                sora = store.create_sora(
                    name=str(body.get("name") or p["name"]).strip()[:40],
                    user_nickname=user_nick,
                    archetype_card=p["archetype_card"],
                    modifier_cards=p.get("modifier_cards") or [],
                    source_vrm_path=model_path,
                    voice_provider=prov,
                    voice_id=vid,
                    fallback_voice_provider=fb_prov,
                    fallback_voice_id=fb_id,
                    thumbnail_path=inspected.get("extracted_thumb_path") or "",
                    locked=int(body.get("locked", 0)),
                    relationship_role=str(dna.get("relationship_role", "")),
                    shared_lore=str(dna.get("shared_lore", "")),
                    response_length=str(dna.get("response_length", "concise")),
                    character_blueprint=dna.get("character_blueprint"),
                    axes_override=evo_seed.get("axes") or dna.get("axes_initial"),
                    learned_rules_seed=evo_seed.get("learned_rules") or [],
                    golden_few_shot_seed=evo_seed.get("golden_few_shot") or [],
                )
            except ValueError as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

            return JSONResponse({"ok": True, "sora": sora, "used_voice_fallback": used_fb}, status_code=201)
        finally:
            shutil.rmtree(stage_dir, ignore_errors=True)

    _GAME_LABELS = {
        "minesweeper": "Buscaminas",
        "snake": "Serpiente (Snake)",
        "chess": "Ajedrez",
        "poker": "Póker Heads-Up",
        "blackjack": "Blackjack",
        "connect4": "Conecta 4",
        "tetris": "Tetris",
    }

    _GAME_EVENT_FALLBACKS = {
        "game_start": "[smug] Vamos a ver qué tan rápido pierdes esta partida.",
        "big_combo": "[happy] Oye, esa racha sí estuvo decente, nada mal.",
        "blunder": "[smug] ¿En serio hiciste ese movimiento? Qué clásico tuyo.",
        "mine_exploded": "[smug] ¡Boom! ¿Ni siquiera pensaste antes de hacer clic?",
        "player_wins": "[shy] Hmpf... tuviste suerte esta vez, felicidades.",
        "sora_wins": "[happy] ¡Victoria mía! No esperaba menos.",
        "checkmate": "[smug] Jaque mate, ni lo viste venir.",
    }

    async def read_system_flags_endpoint(_request: Request) -> JSONResponse:
        return JSONResponse(get_system_flags(system_flags_path))

    async def update_system_flags_endpoint(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"error": "Cuerpo inválido"}, status_code=400)
        updated = update_system_flags(body, system_flags_path)
        return JSONResponse({"ok": True, "flags": updated})

    async def get_game_scores_endpoint(request: Request) -> JSONResponse:
        blocked = require_flag_response("sections", "minijuegos", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        sid = str(request.query_params.get("sora_id") or "").strip()
        if not sid:
            return JSONResponse({"scores": {}})
        return JSONResponse({"scores": store.get_game_scores(sid)})

    async def record_game_score_endpoint(request: Request) -> JSONResponse:
        blocked = require_flag_response("sections", "minijuegos", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        gid = str(request.path_params["game_id"]).strip().lower()
        blocked_g = require_flag_response("games", gid, flags_path=system_flags_path)
        if blocked_g is not None:
            return blocked_g
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)
        sid = str(body.get("sora_id") or "").strip()
        if not sid:
            return JSONResponse({"error": "sora_id requerido"}, status_code=400)
        try:
            res = store.record_game_result(
                sid,
                gid,
                winner=str(body.get("winner") or ""),
                score=int(body.get("score") or 0),
            )
        except KeyError:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        return JSONResponse({"ok": True, "score": res, "scores": store.get_game_scores(sid)})

    async def game_react_endpoint(request: Request) -> JSONResponse:
        blocked = require_flag_response("sections", "minijuegos", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        sid = request.path_params["id"]
        sora = store.get_sora(sid)
        if sora is None:
            return JSONResponse({"error": "Sora no encontrado"}, status_code=404)
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "JSON inválido"}, status_code=400)

        gid = str(body.get("game_id") or "").strip().lower()
        blocked_g = require_flag_response("games", gid, flags_path=system_flags_path)
        if blocked_g is not None:
            return blocked_g

        event_name = str(body.get("event") or "game_start").strip().lower()
        detail = str(body.get("detail") or "").strip()[:180]
        game_label = _GAME_LABELS.get(gid, gid or "Minijuego")

        ephemeral_prompt = (
            f"[Nota efímera: Están jugando {game_label}. Evento: {event_name}. "
            f"{detail or 'Reacciona a la jugada actual.'} "
            f"Reacciona o búrlate en máximo 1 oración corta en español natural con tu tag emocional.]"
        )
        messages = assemble_sora_messages(
            sora,
            sora.get("evolution"),
            [],
            ephemeral_prompt,
            max_history_messages=0,
            user_profile=store.get_user_profile(),
            user_facts=store.list_user_facts(limit=5),
        )
        llm_payload: dict[str, Any] = {
            "model": ollama_model,
            "stream": False,
            "options": {
                "num_ctx": num_ctx,
                "temperature": sora["core_dna"].get("llm_params", {}).get("temperature", 0.72),
                "repeat_penalty": sora["core_dna"].get("llm_params", {}).get("repeat_penalty", 1.05),
            },
            "messages": messages,
        }
        if "qwen3" in ollama_model.lower():
            llm_payload["think"] = False

        raw_reply = ""
        try:
            async with httpx.AsyncClient(base_url=ollama_base_url.rstrip("/"), timeout=httpx.Timeout(6.0)) as client:
                if model_runtime is None:
                    resp = await client.post("/api/chat", json=llm_payload)
                    resp.raise_for_status()
                    raw_reply = (resp.json().get("message", {}).get("content") or "").strip()
                else:
                    async with model_runtime.lease(ollama_model):
                        resp = await client.post("/api/chat", json=llm_payload)
                        resp.raise_for_status()
                        raw_reply = (resp.json().get("message", {}).get("content") or "").strip()
        except Exception:
            raw_reply = ""

        if not raw_reply:
            raw_reply = _GAME_EVENT_FALLBACKS.get(event_name, "[smug] Interesante jugada... veamos qué sigue.")

        emotion_tag, clean_text = strip_emotion_tag(raw_reply)
        audio_b64 = ""
        used_fallback = False
        active_provider = sora["voice_provider"]
        rvc_active = bool(getattr(getattr(tts, "_rvc", None), "is_active", False))

        if not body.get("skip_audio"):
            settings_tts = load_or_create_settings(PROJECT_ROOT, PROJECT_ROOT / "backend").get("tts", {})
            fish_key = _global_fish_key()
            global_fish_id = str(settings_tts.get("fish_voice_id") or getattr(tts.cfg, "fish_voice_id", "") or "").strip()
            global_engine = str(settings_tts.get("engine") or "").strip().lower()
            voice_mode = str(body.get("voice_mode") or "auto").strip().lower()

            req_prov = sora["voice_provider"]
            req_vid = sora["voice_id"]
            if voice_mode == "local":
                req_prov = sora["fallback_voice_provider"]
                req_vid = sora["fallback_voice_id"]
            elif req_prov != "fish_audio" and global_engine == "fish_audio" and fish_key and global_fish_id:
                req_prov = "fish_audio"
                req_vid = global_fish_id

            try:
                pcm, sw, ch, rate, used_fallback, active_provider = await asyncio.to_thread(
                    tts.synthesize_with_profile,
                    clean_text,
                    provider=req_prov,
                    voice_id=req_vid,
                    fallback_provider=sora["fallback_voice_provider"],
                    fallback_voice_id=sora["fallback_voice_id"],
                    fish_api_key=fish_key,
                    allow_fallback=True,
                    apply_rvc_on_fallback=True,
                )
                audio_b64 = tts.pcm_to_wav_base64(pcm, sw, ch, rate)
            except Exception:
                audio_b64 = ""

        raw_key = emotion_tag.strip("[]").lower()
        return JSONResponse(
            {
                "ok": True,
                "game_id": gid,
                "event": event_name,
                "text": clean_text,
                "emotion_tag": emotion_tag,
                "visual_state": TAG_TO_VISUAL_STATE.get(raw_key, "smug"),
                "audio_base64": audio_b64,
                "used_fallback": used_fallback,
                "active_provider": active_provider,
                "rvc_active": rvc_active,
            }
        )

    # MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
    # async def room_state_endpoint(_request: Request) -> JSONResponse:
    #     blocked = require_flag_response("sections", "modo_sala", flags_path=system_flags_path)
    #     if blocked is not None:
    #         return blocked
    #     return JSONResponse({"ok": True, "room": room_engine.get_state()})
    #
    # async def room_open_endpoint(request: Request) -> JSONResponse:
    #     blocked = require_flag_response("sections", "modo_sala", flags_path=system_flags_path)
    #     if blocked is not None:
    #         return blocked
    #     try:
    #         body = await request.json()
    #     except Exception:
    #         return JSONResponse({"error": "JSON inválido"}, status_code=400)
    #     sora_ids = list(body.get("sora_ids") or []) if isinstance(body, dict) else []
    #     try:
    #         state = room_engine.open_room(
    #             sora_ids,
    #             list_installed_voices(PIPER_MODELS_DIR),
    #             kokoro_installed=_check_kokoro_installed(),
    #             fish_api_key_configured=bool(_global_fish_key()),
    #         )
    #         return JSONResponse({"ok": True, "room": state})
    #     except ValueError as exc:
    #         return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    #     except KeyError as exc:
    #         return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)
    #
    # async def room_close_endpoint(_request: Request) -> JSONResponse:
    #     blocked = require_flag_response("sections", "modo_sala", flags_path=system_flags_path)
    #     if blocked is not None:
    #         return blocked
    #     return JSONResponse({"ok": True, "room": room_engine.close_room()})
    #
    # async def room_chat_endpoint(request: Request) -> JSONResponse:
    #     blocked = require_flag_response("sections", "modo_sala", flags_path=system_flags_path)
    #     if blocked is not None:
    #         return blocked
    #     try:
    #         body = await request.json()
    #     except Exception:
    #         return JSONResponse({"error": "JSON inválido"}, status_code=400)
    #     try:
    #         turns = await room_engine.handle_user_chat(
    #             str(body.get("text") or ""),
    #             target_sora_id=str(body.get("target_sora_id") or ""),
    #             max_replies=int(body.get("max_replies", 1)),
    #             skip_audio=bool(body.get("skip_audio", False)),
    #         )
    #         return JSONResponse({"ok": True, "turns": turns, "room": room_engine.get_state()})
    #     except ValueError as exc:
    #         return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    #
    # async def room_converse_endpoint(request: Request) -> JSONResponse:
    #     blocked = require_flag_response("sections", "modo_sala", flags_path=system_flags_path)
    #     if blocked is not None:
    #         return blocked
    #     try:
    #         body = await request.json()
    #     except Exception:
    #         body = {}
    #     try:
    #         turns = await room_engine.converse_between_soras(
    #             topic=str(body.get("topic") or "") if isinstance(body, dict) else "",
    #             turns_count=int(body.get("turns", 2)) if isinstance(body, dict) else 2,
    #             skip_audio=bool(body.get("skip_audio", False)) if isinstance(body, dict) else False,
    #         )
    #         return JSONResponse({"ok": True, "turns": turns, "room": room_engine.get_state()})
    #     except ValueError as exc:
    #         return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

    async def _guard_integrations(request: Request, *, require_token: bool = True) -> JSONResponse | None:
        blocked = require_flag_response("sections", "integraciones", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        if integration_registry is None:
            return JSONResponse(
                {"ok": False, "error": "Integraciones no disponibles.", "code": "NOT_AVAILABLE"},
                status_code=503,
            )
        if require_token:
            auth_blocked = check_local_token(request, local_api_token)
            if auth_blocked is not None:
                return auth_blocked
        return None

    async def list_integrations_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        return JSONResponse({"ok": True, "integraciones": integration_registry.estado()})

    async def update_integration_config_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        integration_id = str(request.path_params.get("id") or "").strip()
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "JSON inválido"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "Cuerpo inválido"}, status_code=400)
        habilitado = body.get("habilitado") if "habilitado" in body else None
        if habilitado is not None and not isinstance(habilitado, bool):
            return JSONResponse({"ok": False, "error": "habilitado debe ser booleano"}, status_code=400)
        ajustes = body.get("ajustes")
        if ajustes is not None and not isinstance(ajustes, dict):
            return JSONResponse({"ok": False, "error": "ajustes debe ser un objeto"}, status_code=400)
        try:
            integration_registry.update_config(integration_id, habilitado=habilitado, ajustes=ajustes)
        except KeyError:
            return JSONResponse({"ok": False, "error": "Integración no encontrada"}, status_code=404)
        estado = next((e for e in integration_registry.estado() if e.get("id") == integration_id), None)
        return JSONResponse({"ok": True, "integracion": estado})

    async def test_integration_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        integration_id = str(request.path_params.get("id") or "").strip()
        result = await integration_registry.test_integration(integration_id)
        if result is None:
            return JSONResponse({"ok": False, "error": "Integración no encontrada"}, status_code=404)
        return JSONResponse({"ok": bool(result.get("ok", False)), "resultado": result})

    async def integration_auth_start_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        integration_id = str(request.path_params.get("id") or "").strip()
        result = await integration_registry.start_auth(integration_id)
        if result is None:
            return JSONResponse({"ok": False, "error": "Integración no encontrada"}, status_code=404)
        return JSONResponse(result, status_code=200 if result.get("ok", True) else 400)

    async def integration_auth_callback_endpoint(request: Request) -> JSONResponse:
        # El navegador vuelve del proveedor OAuth sin cabecera de token; la integración valida "state".
        blocked = await _guard_integrations(request, require_token=False)
        if blocked is not None:
            return blocked
        integration_id = str(request.path_params.get("id") or "").strip()
        params = {str(k): str(v) for k, v in request.query_params.items()}
        result = await integration_registry.handle_auth_callback(integration_id, params)
        if result is None:
            return JSONResponse({"ok": False, "error": "Integración no encontrada"}, status_code=404)
        return JSONResponse(result, status_code=200 if result.get("ok", True) else 400)

    async def delete_integration_credentials_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        integration_id = str(request.path_params.get("id") or "").strip()
        removed = await integration_registry.delete_credentials(integration_id)
        if removed is None:
            return JSONResponse({"ok": False, "error": "Integración no encontrada"}, status_code=404)
        return JSONResponse({"ok": True, "secretos_eliminados": removed})

    async def post_integration_command_endpoint(request: Request) -> JSONResponse:
        blocked = await _guard_integrations(request)
        if blocked is not None:
            return blocked
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"ok": False, "error": "JSON inválido"}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"ok": False, "error": "Cuerpo inválido"}, status_code=400)
        texto = str(body.get("texto") or "").strip()
        if not texto:
            return JSONResponse({"ok": False, "error": "texto requerido"}, status_code=400)
        origen = str(body.get("origen") or "externo")
        hablar = bool(body.get("hablar", True))
        try:
            reply = await integration_registry.submit_inbound(texto, origen=origen, hablar=hablar)
        except InboundError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": f"Error procesando solicitud: {exc}"}, status_code=500)
        return JSONResponse({"ok": True, "respuesta": reply})

    def _alexa_error_response(text: str, status_code: int) -> JSONResponse:
        return JSONResponse(
            {
                "version": "1.0",
                "response": {
                    "outputSpeech": {"type": "PlainText", "text": text},
                    "shouldEndSession": True,
                },
            },
            status_code=status_code,
        )

    async def alexa_utterance_endpoint(request: Request) -> JSONResponse:
        blocked = require_flag_response("integrations", "alexa", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        if integration_registry is None:
            return _alexa_error_response("El puente de Alexa no está disponible.", 503)
        token = request.headers.get("x-sora-token") or str(request.query_params.get("token") or "")
        if not token_matches(local_api_token, token):
            return _alexa_error_response("Token requerido.", 401)
        try:
            body = await request.json()
        except Exception:
            return _alexa_error_response("Solicitud inválida.", 400)
        if not isinstance(body, dict):
            return _alexa_error_response("Solicitud inválida.", 400)
        integ = integration_registry.get("alexa")
        handler_fn = getattr(integ, "handle_request", None) if integ is not None else None
        if not callable(handler_fn):
            return _alexa_error_response("El puente de Alexa no está activo.", 503)
        try:
            response = await handler_fn(body)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Error procesando solicitud de Alexa")
            return _alexa_error_response(f"Ocurrió un error procesando la solicitud: {exc}", 500)
        if not isinstance(response, dict):
            return _alexa_error_response("Respuesta inválida del puente de Alexa.", 500)
        return JSONResponse(response)

    async def integration_remote_page_endpoint(request: Request) -> JSONResponse | HTMLResponse:
        # Página para navegador/móvil: el token llega por query porque una navegación no envía cabeceras.
        blocked = require_flag_response("sections", "integraciones", flags_path=system_flags_path)
        if blocked is not None:
            return blocked
        if integration_registry is None:
            return JSONResponse(
                {"ok": False, "error": "Integraciones no disponibles.", "code": "NOT_AVAILABLE"},
                status_code=503,
            )
        token = str(request.query_params.get("token") or "")
        if not token_matches(local_api_token, token):
            return HTMLResponse(
                "<html><body style='font-family:sans-serif;padding:32px'><h2>Sora Remoto</h2>"
                "<p>Token inválido. Abre esta página con ?token=TU_TOKEN_LOCAL.</p></body></html>",
                status_code=401,
            )
        return HTMLResponse(render_remote_page(token))

    routes = [
        Route("/models/providers", get_model_provider_status, methods=["GET"]),
        Route("/models/providers", update_model_provider_secret, methods=["PUT"]),
        Route("/models/local", list_local_model_profiles, methods=["GET"]),
        Route("/integrations", list_integrations_endpoint, methods=["GET"]),
        Route("/integrations/alexa/utterance", alexa_utterance_endpoint, methods=["POST"]),
        Route("/integrations/remote", integration_remote_page_endpoint, methods=["GET"]),
        Route("/integrations/commands", post_integration_command_endpoint, methods=["POST"]),
        Route("/integrations/{id}/config", update_integration_config_endpoint, methods=["PUT"]),
        Route("/integrations/{id}/test", test_integration_endpoint, methods=["POST"]),
        Route("/integrations/{id}/auth/start", integration_auth_start_endpoint, methods=["POST"]),
        Route("/integrations/{id}/auth/callback", integration_auth_callback_endpoint, methods=["GET"]),
        Route("/integrations/{id}/credentials", delete_integration_credentials_endpoint, methods=["DELETE"]),
        Route("/system/flags", read_system_flags_endpoint, methods=["GET"]),
        Route("/system/flags", update_system_flags_endpoint, methods=["PUT"]),
        Route("/games/scores", get_game_scores_endpoint, methods=["GET"]),
        Route("/games/{game_id}/score", record_game_score_endpoint, methods=["POST"]),
        Route("/soras/{id}/game-react", game_react_endpoint, methods=["POST"]),
        # Route("/room", room_state_endpoint, methods=["GET"]),
        # Route("/room/open", room_open_endpoint, methods=["POST"]),
        # Route("/room/close", room_close_endpoint, methods=["POST"]),
        # Route("/room/chat", room_chat_endpoint, methods=["POST"]),
        # Route("/room/converse", room_converse_endpoint, methods=["POST"]),
        Route("/soras/flags", get_flags, methods=["GET"]),
        Route("/soras/catalog", get_catalog, methods=["GET"]),
        Route("/soras/preview-voice", preview_voice, methods=["POST"]),
        Route("/soras/autocomplete-persona", autocomplete_persona_endpoint, methods=["POST"]),
        Route("/soras/import-preview", import_preview_endpoint, methods=["POST"]),
        Route("/soras/import-confirm", import_confirm_endpoint, methods=["POST"]),
        Route("/soras", list_soras, methods=["GET"]),
        Route("/soras", create_sora, methods=["POST"]),
        Route("/soras/{id}", get_sora_detail, methods=["GET"]),
        Route("/soras/{id}", update_sora, methods=["PUT", "PATCH"]),
        Route("/soras/{id}", delete_sora, methods=["DELETE"]),
        Route("/soras/{id}/seal", seal_sora_endpoint, methods=["POST"]),
        Route("/soras/{id}/clone", clone_sora_endpoint, methods=["POST"]),
        Route("/soras/{id}/greeting", sora_greeting, methods=["POST"]),
        Route("/soras/{id}/activate", activate_sora, methods=["POST"]),
        Route("/soras/{id}/prepare-export", prepare_export_endpoint, methods=["POST"]),
        Route("/soras/{id}/export-sign", export_sign_endpoint, methods=["POST"]),
        Route("/soras/{id}/evolution/rules/{rule_id}", delete_evolution_rule, methods=["DELETE"]),
        Route("/soras/{id}/evolution/reset", reset_evolution, methods=["POST"]),
        Route("/user-profile", get_user_profile_endpoint, methods=["GET"]),
        Route("/user-profile", update_user_profile_endpoint, methods=["PUT"]),
        Route("/user-facts", list_user_facts_endpoint, methods=["GET"]),
        Route("/user-facts", add_user_fact_endpoint, methods=["POST"]),
        Route("/user-facts/{fact_id}", update_user_fact_endpoint, methods=["PUT"]),
        Route("/user-facts/{fact_id}", delete_user_fact_endpoint, methods=["DELETE"]),
    ]
    return Starlette(routes=routes)


def start_uvicorn_task(app: Starlette, host: str = "127.0.0.1", port: int = 8766) -> tuple[uvicorn.Server, asyncio.Task[None]]:
    cfg = uvicorn.Config(
        app,
        host=host,
        port=port,
        log_level="warning",
        use_colors=False,
        access_log=False,
    )
    server = uvicorn.Server(cfg)
    task = asyncio.create_task(server.serve())
    return server, task
