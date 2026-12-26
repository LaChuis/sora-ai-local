"""Exportación/importación segura (.sora.json y .sorapack) con sanitización de privacidad, destilación LLM y firma HMAC-SHA256."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import stat
import zipfile
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from brain.model_runtime import ModelRuntime

from brain.personality_catalog import VALID_EMOTION_TAGS, compile_core_dna

FORMAT_VERSION = 1
MAX_ZIP_UNCOMPRESSED_BYTES = 300 * 1024 * 1024

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>]+")
_POSIX_PATH_RE = re.compile(r"/(?:Users|home|var|etc|opt|tmp)/[^\s\"'<>]+")
_PHONE_RE = re.compile(r"(?<!\w)(?:\+?\d[\d\s\-()]{7,}\d)(?!\w)")

_FORBIDDEN_EXPORT_OR_IMPORT_KEYS = frozenset(
    {
        "fish_api_key",
        "api_key",
        "vrm_path",
        "thumbnail_path",
        "chat_messages",
        "user_profile",
        "user_facts",
        "use_tools",
        "enabled_features",
        "tools",
        "command",
        "terminal",
        "gui_control",
        "web_agent",
    }
)


class TamperedPersonaError(ValueError):
    """Se lanza cuando la firma criptográfica, hash canónico o manifest ZIP no coincide."""


def get_or_create_signing_secret(user_data_dir: Path) -> bytes:
    """Obtiene o crea la clave secreta local HMAC-SHA256 dentro de userData."""
    user_data_dir = Path(user_data_dir)
    user_data_dir.mkdir(parents=True, exist_ok=True)
    key_file = user_data_dir / ".sora_signing.key"
    if key_file.is_file():
        raw = key_file.read_text(encoding="utf-8").strip()
        try:
            data = bytes.fromhex(raw)
            if len(data) >= 32:
                return data
        except ValueError:
            pass
    secret = os.urandom(32)
    key_file.write_text(secret.hex(), encoding="utf-8")
    return secret


def canonical_json_bytes(payload: dict[str, Any]) -> bytes:
    clean = {k: v for k, v in payload.items() if k != "integrity"}
    return json.dumps(clean, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _extract_sensitive_tokens(
    user_nickname: str,
    user_profile: dict[str, Any] | None,
    user_facts: list[dict[str, Any]] | None,
) -> tuple[list[str], list[str]]:
    """Separa apodo del usuario (reemplazable por {{user}}) y otros datos privados (reemplazables por [dato_omitido])."""
    nick_tokens: list[str] = []
    nick = (user_nickname or "").strip()
    if len(nick) >= 2 and nick.lower() not in ("tú", "tu", "usuario", "user"):
        nick_tokens.append(nick)

    private_phrases: list[str] = []
    prof = user_profile if isinstance(user_profile, dict) else {}
    for item in prof.get("interests") or []:
        s = str(item).strip()
        if len(s) >= 3:
            private_phrases.append(s)
    for item in prof.get("avoid_topics") or []:
        s = str(item).strip()
        if len(s) >= 3:
            private_phrases.append(s)
    _SPANISH_CAPITAL_STOPWORDS = frozenset(
        {"pero", "para", "como", "cuando", "donde", "trabajo", "estudio", "vive", "tiene", "gusta", "algo", "nada", "todo", "sobre"}
    )

    def _collect_entities_from_text(src_txt: str) -> None:
        # Secuencias de 2+ palabras con mayúscula inicial (nombres propios, proyectos, ciudades compuestas)
        for multi in re.findall(
            r"\b[A-ZÁÉÍÓÚÑ][a-záéíóúñA-Z0-9_-]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñA-Z0-9_-]+)+\b",
            src_txt,
        ):
            private_phrases.append(multi)
        # Palabras capitalizadas individuales (excluyendo conectores/verbos comunes de inicio)
        for idx, cap in enumerate(re.findall(r"\b[A-ZÁÉÍÓÚÑ][a-záéíóúñ]{3,}\b", src_txt)):
            if cap.lower() not in _SPANISH_CAPITAL_STOPWORDS and not (idx == 0 and cap.lower() in ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")):
                private_phrases.append(cap)

    routine = str(prof.get("routine") or "").strip()
    if len(routine) >= 4:
        private_phrases.append(routine)
        for seg in re.split(r"[,;|\n]+", routine):
            seg = seg.strip()
            if len(seg) >= 4:
                private_phrases.append(seg)
                _collect_entities_from_text(seg)

    for row in user_facts or []:
        fact_txt = str(row.get("fact") if isinstance(row, dict) else row).strip()
        if len(fact_txt) >= 4:
            private_phrases.append(fact_txt)
            _collect_entities_from_text(fact_txt)

    private_phrases = sorted({p for p in private_phrases if p}, key=len, reverse=True)
    return nick_tokens, private_phrases


def _scrub_string(text: str, nick_tokens: list[str], private_phrases: list[str]) -> str:
    out = text
    out = _EMAIL_RE.sub("[dato_omitido]", out)
    out = _WIN_PATH_RE.sub("[dato_omitido]", out)
    out = _POSIX_PATH_RE.sub("[dato_omitido]", out)
    out = _PHONE_RE.sub("[dato_omitido]", out)

    for nick in nick_tokens:
        pat = re.compile(rf"(?<!\w){re.escape(nick)}(?!\w)", re.IGNORECASE)
        out = pat.sub("{{user}}", out)

    for phrase in private_phrases:
        pat = re.compile(re.escape(phrase), re.IGNORECASE)
        out = pat.sub("[dato_omitido]", out)
    return out


def scrub_pii_recursive(obj: Any, nick_tokens: list[str], private_phrases: list[str]) -> Any:
    if isinstance(obj, str):
        return _scrub_string(obj, nick_tokens, private_phrases)
    if isinstance(obj, list):
        return [scrub_pii_recursive(x, nick_tokens, private_phrases) for x in obj]
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            if str(k) in _FORBIDDEN_EXPORT_OR_IMPORT_KEYS:
                continue
            cleaned[k] = scrub_pii_recursive(v, nick_tokens, private_phrases)
        return cleaned
    return obj


def _extract_isolated_seed(
    sora: dict[str, Any],
    evolution: dict[str, Any] | None,
) -> dict[str, Any]:
    """Capa 1: Lee únicamente identidad base de core_dna, preset de voz y evolución; jamás chat_messages ni rutas."""
    core = deepcopy(sora.get("core_dna") or {})
    allowed_dna = {
        "name": core.get("name", sora.get("name", "Sora")),
        "user_nickname": "{{user}}",
        "archetype": core.get("archetype", sora.get("archetype_card", "tsundere")),
        "archetype_label": core.get("archetype_label", ""),
        "relationship_role": core.get("relationship_role", ""),
        "shared_lore": core.get("shared_lore", ""),
        "response_length": core.get("response_length", "concise"),
        "edginess": core.get("edginess", "spicy"),
        "modifiers": list(core.get("modifiers") or sora.get("modifier_cards") or []),
        "modifier_labels": list(core.get("modifier_labels") or []),
        "axes_initial": dict(core.get("axes_initial") or {}),
        "hard_rules": list(core.get("hard_rules") or []),
        "character_blueprint": deepcopy(core.get("character_blueprint") or {}),
        "base_few_shot": list(core.get("base_few_shot") or []),
        "llm_params": dict(core.get("llm_params") or {}),
    }

    evo = evolution if isinstance(evolution, dict) else {}
    rules = [
        {
            "id": str(r.get("id") or ""),
            "rule": str(r.get("rule") or ""),
            "confidence": float(r.get("confidence", 0.75)),
        }
        for r in (evo.get("learned_rules") or [])[:8]
        if isinstance(r, dict) and str(r.get("rule", "")).strip()
    ]
    few_shot = [
        {"user": str(p.get("user") or ""), "assistant": str(p.get("assistant") or "")}
        for p in (evo.get("golden_few_shot") or [])[:4]
        if isinstance(p, dict) and p.get("user") and p.get("assistant")
    ]

    voice_preset = {
        "voice_provider": str(sora.get("voice_provider") or "piper"),
        "voice_id": str(sora.get("voice_id") or "es_MX-claude-high|0"),
        "fallback_voice_provider": str(sora.get("fallback_voice_provider") or "piper"),
        "fallback_voice_id": str(sora.get("fallback_voice_id") or "es_MX-claude-high|0"),
    }

    return {
        "format_version": FORMAT_VERSION,
        "persona": {
            "name": str(sora.get("name") or allowed_dna["name"]),
            "archetype_card": str(sora.get("archetype_card") or allowed_dna["archetype"]),
            "modifier_cards": list(sora.get("modifier_cards") or []),
            "core_dna": allowed_dna,
        },
        "evolution_seed": {
            "axes": dict(evo.get("axes") or allowed_dna["axes_initial"]),
            "learned_rules": rules,
            "golden_few_shot": few_shot,
        },
        "voice_preset": voice_preset,
    }


async def distill_persona_with_ollama(
    seed: dict[str, Any],
    *,
    ollama_base_url: str,
    model: str,
    num_ctx: int = 4096,
    runtime: ModelRuntime | None = None,
) -> tuple[dict[str, Any], bool]:
    """Capa 3: Destila reglas y ejemplos con Ollama (temperature=0.1) eliminando vida privada del creador."""
    persona = seed["persona"]
    dna = persona["core_dna"]
    evo = seed["evolution_seed"]

    system_prompt = (
        "Eres un sanitizador estricto de privacidad para presets de personajes IA compartibles. "
        "Reescribe `essence`, `shared_lore`, `learned_rules` y `golden_few_shot` conservando intacto el tono anime, "
        "carácter, muletillas y las etiquetas emocionales iniciales ([happy], [annoyed], [shy], [smug], [soft]), "
        "pero ELIMINANDO o generalizando cualquier referencia a proyectos personales, nombres reales, ciudades, escuelas, "
        "trabajos, horarios específicos o vida privada del creador. Usa exactamente `{{user}}` para referirte al usuario. "
        "Devuelve SOLO un JSON válido con claves: essence, shared_lore, learned_rules (lista de strings), "
        "golden_few_shot (lista de {user, assistant})."
    )
    user_payload = {
        "name": persona["name"],
        "essence": (dna.get("character_blueprint") or {}).get("essence", ""),
        "shared_lore": dna.get("shared_lore", ""),
        "learned_rules": [r["rule"] for r in evo.get("learned_rules", [])],
        "golden_few_shot": evo.get("golden_few_shot", []),
    }
    req_body: dict[str, Any] = {
        "model": model,
        "stream": False,
        "format": "json",
        "options": {"num_ctx": int(num_ctx), "temperature": 0.1},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
        ],
    }
    if "qwen3" in model.lower():
        req_body["think"] = False

    try:
        async with httpx.AsyncClient(base_url=ollama_base_url.rstrip("/"), timeout=httpx.Timeout(12.0)) as client:
            if runtime is None:
                resp = await client.post("/api/chat", json=req_body)
                resp.raise_for_status()
                raw = resp.json().get("message", {}).get("content", "{}")
            else:
                async with runtime.lease(model):
                    resp = await client.post("/api/chat", json=req_body)
                    resp.raise_for_status()
                    raw = resp.json().get("message", {}).get("content", "{}")
            distilled = json.loads(raw)
            if not isinstance(distilled, dict):
                return seed, False
    except Exception:
        return seed, False

    out = deepcopy(seed)
    out_dna = out["persona"]["core_dna"]
    out_bp = out_dna.setdefault("character_blueprint", {})
    if isinstance(distilled.get("essence"), str) and distilled["essence"].strip():
        out_bp["essence"] = distilled["essence"].strip()[:360]
    if isinstance(distilled.get("shared_lore"), str):
        out_dna["shared_lore"] = distilled["shared_lore"].strip()[:220]

    orig_rules = out["evolution_seed"]["learned_rules"]
    if isinstance(distilled.get("learned_rules"), list):
        new_rules = []
        for idx, item in enumerate(distilled["learned_rules"][:8]):
            txt = item.get("rule") if isinstance(item, dict) else str(item)
            txt = str(txt or "").strip()[:200]
            if txt:
                prev = orig_rules[idx] if idx < len(orig_rules) else {}
                new_rules.append(
                    {
                        "id": prev.get("id") or f"r_{idx}",
                        "rule": txt,
                        "confidence": float(prev.get("confidence", 0.75)),
                    }
                )
        out["evolution_seed"]["learned_rules"] = new_rules

    if isinstance(distilled.get("golden_few_shot"), list):
        new_fs = []
        for pair in distilled["golden_few_shot"][:4]:
            if isinstance(pair, dict) and pair.get("user") and pair.get("assistant"):
                new_fs.append(
                    {
                        "user": str(pair["user"]).strip()[:260],
                        "assistant": str(pair["assistant"]).strip()[:260],
                    }
                )
        out["evolution_seed"]["golden_few_shot"] = new_fs

    return out, True


async def prepare_export_payload(
    sora: dict[str, Any],
    evolution: dict[str, Any] | None,
    *,
    user_profile: dict[str, Any] | None,
    user_facts: list[dict[str, Any]] | None,
    ollama_base_url: str,
    model: str,
    num_ctx: int = 4096,
    runtime: ModelRuntime | None = None,
) -> dict[str, Any]:
    """Ejecuta el pipeline de exportación en 3 capas: Aislamiento -> Scrubber determinista -> Destilador LLM."""
    raw_seed = _extract_isolated_seed(sora, evolution)
    nick_tokens, private_phrases = _extract_sensitive_tokens(
        str(sora.get("user_nickname") or ""),
        user_profile,
        user_facts,
    )
    scrubbed_seed = scrub_pii_recursive(raw_seed, nick_tokens, private_phrases)
    distilled_seed, llm_used = await distill_persona_with_ollama(
        scrubbed_seed,
        ollama_base_url=ollama_base_url,
        model=model,
        num_ctx=num_ctx,
        runtime=runtime,
    )
    final_seed = scrub_pii_recursive(distilled_seed, nick_tokens, private_phrases)
    return {
        "payload": final_seed,
        "audit": {
            "llm_distilled": llm_used,
            "excluded_sources": ["chat_messages", "user_profile", "user_facts", "fish_api_key", "local_paths"],
            "model_filename": Path(str(sora.get("vrm_path") or "avatar.vrm")).name,
        },
    }


def apply_audit_edits(
    base_payload: dict[str, Any],
    edits: dict[str, Any] | None,
    *,
    user_nickname: str = "",
    user_profile: dict[str, Any] | None = None,
    user_facts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Aplica ediciones del modal de auditoría y vuelve a pasar scrubber determinista."""
    out = deepcopy(base_payload)
    ed = edits if isinstance(edits, dict) else {}
    dna = out.setdefault("persona", {}).setdefault("core_dna", {})
    bp = dna.setdefault("character_blueprint", {})
    evo = out.setdefault("evolution_seed", {})

    if isinstance(ed.get("essence"), str):
        bp["essence"] = ed["essence"].strip()[:360]
    if isinstance(ed.get("shared_lore"), str):
        dna["shared_lore"] = ed["shared_lore"].strip()[:220]
    if isinstance(ed.get("learned_rules"), list):
        cleaned_rules = []
        for i, r in enumerate(ed["learned_rules"][:8]):
            txt = r.get("rule") if isinstance(r, dict) else str(r)
            txt = str(txt or "").strip()[:200]
            if txt:
                cleaned_rules.append({"id": (r.get("id") if isinstance(r, dict) else None) or f"r_{i}", "rule": txt, "confidence": 0.75})
        evo["learned_rules"] = cleaned_rules
    if isinstance(ed.get("golden_few_shot"), list):
        cleaned_fs = []
        for pair in ed["golden_few_shot"][:4]:
            if isinstance(pair, dict) and str(pair.get("user", "")).strip() and str(pair.get("assistant", "")).strip():
                cleaned_fs.append(
                    {
                        "user": str(pair["user"]).strip()[:260],
                        "assistant": str(pair["assistant"]).strip()[:260],
                    }
                )
        evo["golden_few_shot"] = cleaned_fs

    nick_tokens, private_phrases = _extract_sensitive_tokens(user_nickname, user_profile, user_facts)
    return scrub_pii_recursive(out, nick_tokens, private_phrases)


def sign_payload_object(payload: dict[str, Any], *, signing_secret: bytes) -> dict[str, Any]:
    """Adjunta bloque `integrity` con SHA-256 canónico y firma HMAC-SHA256."""
    body = {k: deepcopy(v) for k, v in payload.items() if k != "integrity"}
    canon = canonical_json_bytes(body)
    canonical_sha = hashlib.sha256(canon).hexdigest()
    signature = hmac.new(signing_secret, canon, hashlib.sha256).hexdigest()
    key_id = f"local-{hashlib.sha256(signing_secret).hexdigest()[:8]}"
    body["integrity"] = {
        "alg": "hmac-sha256",
        "key_id": key_id,
        "canonical_sha256": canonical_sha,
        "signature": signature,
        "signed_at": datetime.now().isoformat(timespec="seconds"),
    }
    return body


def verify_signed_object(signed_obj: Any, *, signing_secret: bytes) -> dict[str, Any]:
    """Verifica estrictamente canonical_sha256 y HMAC-SHA256 antes de aceptar contenido importado."""
    if not isinstance(signed_obj, dict):
        raise TamperedPersonaError("El archivo importado no es un objeto JSON válido.")
    integrity = signed_obj.get("integrity")
    if not isinstance(integrity, dict):
        raise TamperedPersonaError("Falta el bloque de firma criptográfica (integrity).")

    alg = str(integrity.get("alg") or "").strip().lower()
    claimed_sha = str(integrity.get("canonical_sha256") or "").strip().lower()
    claimed_sig = str(integrity.get("signature") or "").strip().lower()
    if alg != "hmac-sha256" or not claimed_sha or not claimed_sig:
        raise TamperedPersonaError("Firma criptográfica ausente o algoritmo no compatible.")

    canon = canonical_json_bytes(signed_obj)
    actual_sha = hashlib.sha256(canon).hexdigest().lower()
    if not hmac.compare_digest(actual_sha, claimed_sha):
        raise TamperedPersonaError("El contenido fue alterado fuera de Sora (hash SHA-256 no coincide).")

    expected_sig = hmac.new(signing_secret, canon, hashlib.sha256).hexdigest().lower()
    if not hmac.compare_digest(expected_sig, claimed_sig):
        raise TamperedPersonaError("Firma HMAC inválida: el paquete fue manipulado o no proviene de esta clave.")

    return sanitize_imported_persona_whitelist(signed_obj)


def sanitize_imported_persona_whitelist(raw: dict[str, Any]) -> dict[str, Any]:
    """Aplica whitelist estricta de campos permitidos al importar (impide inyección de herramientas/rutas)."""
    persona_in = raw.get("persona")
    if not isinstance(persona_in, dict):
        raise TamperedPersonaError("Estructura de persona ausente.")
    dna_in = persona_in.get("core_dna")
    if not isinstance(dna_in, dict):
        raise TamperedPersonaError("Core DNA ausente en archivo importado.")

    bp_in = dna_in.get("character_blueprint") if isinstance(dna_in.get("character_blueprint"), dict) else {}
    quirks_in = bp_in.get("speech_quirks") if isinstance(bp_in.get("speech_quirks"), dict) else {}
    clean_bp = {
        "essence": str(bp_in.get("essence") or "").strip()[:360],
        "speech_quirks": {
            "catchphrases": [str(x).strip()[:60] for x in (quirks_in.get("catchphrases") or [])[:12] if str(x).strip()],
            "allow_roleplay_actions": bool(quirks_in.get("allow_roleplay_actions", False)),
        },
        "emotion_triggers": {
            tag: str((bp_in.get("emotion_triggers") or {}).get(tag, "")).strip()[:160]
            for tag in VALID_EMOTION_TAGS
            if str((bp_in.get("emotion_triggers") or {}).get(tag, "")).strip()
        },
        "base_few_shot": [
            {"role": str(m["role"]), "content": str(m["content"])[:280]}
            for m in (bp_in.get("base_few_shot") or dna_in.get("base_few_shot") or [])[:6]
            if isinstance(m, dict) and m.get("role") in ("user", "assistant") and str(m.get("content", "")).strip()
        ],
    }

    safe_dna = {
        "name": str(dna_in.get("name") or persona_in.get("name") or "Sora").strip()[:40],
        "user_nickname": "{{user}}",
        "archetype": str(dna_in.get("archetype") or persona_in.get("archetype_card") or "tsundere").strip()[:40],
        "archetype_label": str(dna_in.get("archetype_label") or "").strip()[:60],
        "relationship_role": str(dna_in.get("relationship_role") or "").strip()[:80],
        "shared_lore": str(dna_in.get("shared_lore") or "").strip()[:220],
        "response_length": str(dna_in.get("response_length") or "concise").strip().lower(),
        "edginess": str(dna_in.get("edginess") or "spicy").strip().lower(),
        "modifiers": [str(m).strip()[:40] for m in (dna_in.get("modifiers") or [])[:2]],
        "axes_initial": {
            ax: max(0, min(100, int((dna_in.get("axes_initial") or {}).get(ax, 50))))
            for ax in ("affection", "teasing", "sarcasm", "patience", "boldness")
        },
        "character_blueprint": clean_bp,
        "base_few_shot": clean_bp["base_few_shot"],
    }

    evo_in = raw.get("evolution_seed") if isinstance(raw.get("evolution_seed"), dict) else {}
    safe_evo = {
        "axes": {
            ax: max(0, min(100, int((evo_in.get("axes") or safe_dna["axes_initial"]).get(ax, 50))))
            for ax in ("affection", "teasing", "sarcasm", "patience", "boldness")
        },
        "learned_rules": [
            {"id": str(r.get("id") or f"imp_{i}"), "rule": str(r.get("rule") or "").strip()[:200], "confidence": float(r.get("confidence", 0.75))}
            for i, r in enumerate((evo_in.get("learned_rules") or [])[:8])
            if isinstance(r, dict) and str(r.get("rule", "")).strip()
        ],
        "golden_few_shot": [
            {"user": str(p["user"]).strip()[:260], "assistant": str(p["assistant"]).strip()[:260]}
            for p in (evo_in.get("golden_few_shot") or [])[:4]
            if isinstance(p, dict) and str(p.get("user", "")).strip() and str(p.get("assistant", "")).strip()
        ],
    }

    vp_in = raw.get("voice_preset") if isinstance(raw.get("voice_preset"), dict) else {}
    prov = str(vp_in.get("voice_provider") or "piper").strip().lower()
    if prov not in ("piper", "kokoro", "fish_audio"):
        prov = "piper"
    fb_prov = str(vp_in.get("fallback_voice_provider") or "piper").strip().lower()
    if fb_prov not in ("piper", "kokoro"):
        fb_prov = "piper"

    return {
        "format_version": int(raw.get("format_version") or FORMAT_VERSION),
        "persona": {
            "name": str(persona_in.get("name") or safe_dna["name"]).strip()[:40],
            "archetype_card": safe_dna["archetype"],
            "modifier_cards": safe_dna["modifiers"],
            "core_dna": safe_dna,
        },
        "evolution_seed": safe_evo,
        "voice_preset": {
            "voice_provider": prov,
            "voice_id": str(vp_in.get("voice_id") or "es_MX-claude-high|0").strip()[:120],
            "fallback_voice_provider": fb_prov,
            "fallback_voice_id": str(vp_in.get("fallback_voice_id") or "es_MX-claude-high|0").strip()[:120],
        },
    }


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_sorapack_zip(
    signed_persona: dict[str, Any],
    sora: dict[str, Any],
    output_zip_path: Path,
    *,
    signing_secret: bytes,
) -> Path:
    """Empaqueta .sorapack ZIP firmado (persona.json + modelo + thumbnail + manifest.json firmado)."""
    output_zip_path = Path(output_zip_path)
    output_zip_path.parent.mkdir(parents=True, exist_ok=True)
    files_hashes: dict[str, str] = {}

    src_vrm = Path(str(sora.get("vrm_path") or ""))
    if not src_vrm.is_file():
        raise FileNotFoundError("El archivo de modelo del Sora no existe en disco.")

    with zipfile.ZipFile(output_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        persona_bytes = json.dumps(signed_persona, ensure_ascii=False, indent=2).encode("utf-8")
        zf.writestr("persona.json", persona_bytes)
        files_hashes["persona.json"] = _sha256_bytes(persona_bytes)

        if src_vrm.suffix.lower() == ".vrm":
            rel_model = "model/avatar.vrm"
            data = src_vrm.read_bytes()
            zf.writestr(rel_model, data)
            files_hashes[rel_model] = _sha256_bytes(data)
            primary_model = rel_model
        else:
            model_root = src_vrm.parent
            primary_model = f"model/{src_vrm.name}"
            for f in sorted(model_root.rglob("*")):
                if f.is_file():
                    rel = f"model/{f.relative_to(model_root).as_posix()}"
                    data = f.read_bytes()
                    zf.writestr(rel, data)
                    files_hashes[rel] = _sha256_bytes(data)

        thumb_rel: str | None = None
        thumb_path = Path(str(sora.get("thumbnail_path") or ""))
        if thumb_path.is_file() and thumb_path.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
            thumb_rel = f"thumbnail{thumb_path.suffix.lower()}"
            t_bytes = thumb_path.read_bytes()
            zf.writestr(thumb_rel, t_bytes)
            files_hashes[thumb_rel] = _sha256_bytes(t_bytes)

        manifest_body = {
            "format": "sorapack",
            "format_version": FORMAT_VERSION,
            "primary_model": primary_model,
            "thumbnail": thumb_rel,
            "files": files_hashes,
        }
        signed_manifest = sign_payload_object(manifest_body, signing_secret=signing_secret)
        zf.writestr("manifest.json", json.dumps(signed_manifest, ensure_ascii=False, indent=2).encode("utf-8"))

    return output_zip_path


def _assert_safe_zip_member(info: zipfile.ZipInfo) -> str:
    name = info.filename.replace("\\", "/")
    if not name or name.startswith("/") or ".." in name.split("/") or ":" in name:
        raise TamperedPersonaError(f"Ruta insegura detectada en .sorapack: {info.filename}")
    mode = (info.external_attr >> 16) & 0o170000
    if stat.S_ISLNK(mode):
        raise TamperedPersonaError(f"Enlace simbólico prohibido en .sorapack: {info.filename}")
    return name


def verify_and_inspect_sorapack(
    zip_path: Path,
    *,
    signing_secret: bytes,
    extract_dir: Path | None = None,
) -> dict[str, Any]:
    """Valida firma de manifest.json, SHA-256 de todos los archivos y persona.json ANTES de extraer."""
    try:
        zf_ctx = zipfile.ZipFile(zip_path, "r")
    except zipfile.BadZipFile as exc:
        raise TamperedPersonaError("El archivo .sorapack no es un ZIP válido.") from exc

    with zf_ctx as zf:
        total_size = 0
        entries: dict[str, zipfile.ZipInfo] = {}
        for info in zf.infolist():
            norm = _assert_safe_zip_member(info)
            if info.is_dir():
                continue
            total_size += info.file_size
            if total_size > MAX_ZIP_UNCOMPRESSED_BYTES:
                raise TamperedPersonaError("El paquete .sorapack supera el tamaño máximo permitido.")
            entries[norm] = info

        if "manifest.json" not in entries or "persona.json" not in entries:
            raise TamperedPersonaError("Falta manifest.json o persona.json en .sorapack.")

        try:
            manifest_raw = json.loads(zf.read("manifest.json").decode("utf-8"))
        except Exception as exc:
            raise TamperedPersonaError("manifest.json corrupto en .sorapack.") from exc

        # Verificar firma canónica de manifest.json directamente
        integrity = manifest_raw.get("integrity")
        if not isinstance(integrity, dict):
            raise TamperedPersonaError("manifest.json no está firmado.")
        alg = str(integrity.get("alg") or "").lower()
        claimed_sha = str(integrity.get("canonical_sha256") or "").lower()
        claimed_sig = str(integrity.get("signature") or "").lower()
        canon_m = canonical_json_bytes(manifest_raw)
        if (
            alg != "hmac-sha256"
            or not hmac.compare_digest(hashlib.sha256(canon_m).hexdigest().lower(), claimed_sha)
            or not hmac.compare_digest(hmac.new(signing_secret, canon_m, hashlib.sha256).hexdigest().lower(), claimed_sig)
        ):
            raise TamperedPersonaError("Firma de manifest.json inválida (.sorapack manipulado).")

        listed_files = manifest_raw.get("files")
        if not isinstance(listed_files, dict) or "persona.json" not in listed_files:
            raise TamperedPersonaError("Lista de archivos inválida en manifest.json.")

        actual_non_manifest = set(entries.keys()) - {"manifest.json"}
        if actual_non_manifest != set(listed_files.keys()):
            raise TamperedPersonaError("Archivos añadidos o faltantes respecto a manifest.json.")

        for rel_path, expected_sha in listed_files.items():
            raw_bytes = zf.read(rel_path)
            if not hmac.compare_digest(_sha256_bytes(raw_bytes).lower(), str(expected_sha).strip().lower()):
                raise TamperedPersonaError(f"Checksum alterado para archivo: {rel_path}")

        try:
            persona_raw = json.loads(zf.read("persona.json").decode("utf-8"))
        except Exception as exc:
            raise TamperedPersonaError("persona.json corrupto en .sorapack.") from exc

        clean_persona = verify_signed_object(persona_raw, signing_secret=signing_secret)
        primary_model = str(manifest_raw.get("primary_model") or "")
        if primary_model not in entries:
            raise TamperedPersonaError("Modelo principal no encontrado en .sorapack.")

        extracted_model_path = ""
        extracted_thumb_path = ""
        if extract_dir is not None:
            extract_dir.mkdir(parents=True, exist_ok=True)
            for rel_path in listed_files:
                if rel_path == "persona.json":
                    continue
                dest = (extract_dir / rel_path).resolve()
                if not str(dest).startswith(str(extract_dir.resolve())):
                    raise TamperedPersonaError(f"Escape de directorio bloqueado: {rel_path}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(zf.read(rel_path))
            extracted_model_path = str((extract_dir / primary_model).resolve())
            thumb_rel = manifest_raw.get("thumbnail")
            if isinstance(thumb_rel, str) and thumb_rel in entries:
                extracted_thumb_path = str((extract_dir / thumb_rel).resolve())

        return {
            "format": "sorapack",
            "data": clean_persona,
            "primary_model": primary_model,
            "extracted_model_path": extracted_model_path,
            "extracted_thumb_path": extracted_thumb_path,
        }


def verify_and_inspect_sora_file(
    file_path: Path,
    *,
    signing_secret: bytes,
    extract_dir: Path | None = None,
) -> dict[str, Any]:
    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError("El archivo seleccionado no existe.")
    if zipfile.is_zipfile(path) or path.suffix.lower() == ".sorapack":
        return verify_and_inspect_sorapack(path, signing_secret=signing_secret, extract_dir=extract_dir)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise TamperedPersonaError("El archivo .sora.json no contiene JSON válido.") from exc
    return {
        "format": "sora.json",
        "data": verify_signed_object(raw, signing_secret=signing_secret),
        "primary_model": None,
        "extracted_model_path": "",
        "extracted_thumb_path": "",
    }


def substitute_user_placeholder(obj: Any, user_nickname: str) -> Any:
    nick = (user_nickname or "").strip()[:40] or "tú"
    if isinstance(obj, str):
        return obj.replace("{{user}}", nick)
    if isinstance(obj, list):
        return [substitute_user_placeholder(x, nick) for x in obj]
    if isinstance(obj, dict):
        return {k: substitute_user_placeholder(v, nick) for k, v in obj.items()}
    return obj


def resolve_imported_voice(
    voice_preset: dict[str, Any],
    installed_voices: list[dict[str, Any]],
    *,
    fish_api_key_configured: bool,
    kokoro_installed: bool = False,
) -> tuple[str, str, str, str, bool]:
    """Devuelve (provider, voice_id, fallback_provider, fallback_id, used_fallback)."""
    installed_piper_stems: set[str] = set()
    first_piper_voice = "es_MX-claude-high|0"
    for v in installed_voices:
        vid = str(v.get("voice_id") or v.get("id") or "").strip()
        if not vid:
            continue
        prov = str(v.get("provider") or "piper").lower()
        if prov == "piper":
            stem = vid.split("|")[0]
            installed_piper_stems.add(stem)
            if first_piper_voice == "es_MX-claude-high|0" and stem != "es_MX-claude-high":
                pass
    if installed_piper_stems and "es_MX-claude-high" not in installed_piper_stems:
        first_piper_voice = f"{sorted(installed_piper_stems)[0]}|0"

    def _is_voice_available(prov: str, vid: str) -> bool:
        p = prov.lower()
        if p == "piper":
            stem = vid.split("|")[0]
            return bool(stem and stem in installed_piper_stems)
        if p == "kokoro":
            return bool(kokoro_installed)
        if p == "fish_audio":
            return bool(fish_api_key_configured and vid)
        return False

    fb_prov = str(voice_preset.get("fallback_voice_provider") or "piper").lower()
    fb_id = str(voice_preset.get("fallback_voice_id") or first_piper_voice)
    if fb_prov not in ("piper", "kokoro") or not _is_voice_available(fb_prov, fb_id):
        fb_prov = "piper"
        fb_id = first_piper_voice

    req_prov = str(voice_preset.get("voice_provider") or "piper").lower()
    req_id = str(voice_preset.get("voice_id") or "")

    if _is_voice_available(req_prov, req_id):
        return req_prov, req_id, fb_prov, fb_id, False

    return fb_prov, fb_id, fb_prov, fb_id, True


async def autocomplete_character_blueprint(
    description: str,
    *,
    archetype_card: str = "tsundere",
    name: str = "Sora",
    user_nickname: str = "tú",
    ollama_base_url: str = "http://127.0.0.1:11434",
    model: str = "qwen3:4b",
    num_ctx: int = 4096,
    runtime: ModelRuntime | None = None,
) -> tuple[dict[str, Any], bool]:
    """Genera un character_blueprint estructurado con Ollama (con respaldo offline automático)."""
    desc = (description or "").strip()[:320]
    clean_name = (name or "Sora").strip()[:40]
    clean_nick = (user_nickname or "tú").strip()[:40]

    fallback = {
        "relationship_role": "Compañera de escritorio" if not desc else desc[:55],
        "shared_lore": f"{clean_name} acompaña a {clean_nick} en su escritorio cada día.",
        "essence": desc or f"Personaje estilo anime ({archetype_card}) cercana y expresiva.",
        "speech_quirks": {
            "catchphrases": ["oye", "bueno", "ni te creas"],
            "allow_roleplay_actions": False,
        },
        "emotion_triggers": {
            "[happy]": f"Cuando {clean_nick} logra algo o vuelve con buen ánimo.",
            "[annoyed]": "Cuando la provocan o interrumpen con tonterías.",
            "[shy]": "Cuando la elogian sin avisar.",
            "[smug]": "Cuando hace bromas o acierta primero.",
            "[soft]": "Cuando escucha algo serio o personal.",
        },
        "base_few_shot": [
            {"role": "user", "content": f"¿Qué tal todo, {clean_name}?"},
            {"role": "assistant", "content": f"[smug] Mejor ahora que llegas, {clean_nick}. ¿Qué haremos hoy?"},
            {"role": "user", "content": "Gracias por estar ahí."},
            {"role": "assistant", "content": "[shy] N-no lo digas tan directo... para eso estoy aquí."},
        ],
        "axes": {"affection": 60, "teasing": 55, "sarcasm": 45, "patience": 55, "boldness": 60},
    }

    if not desc:
        return fallback, False

    sys_prompt = (
        "Diseñas fichas compactas para un personaje compañero de escritorio estilo anime en español. "
        "Responde SOLO JSON válido con las claves exactas:\n"
        "- relationship_role (string <= 60 chars)\n"
        "- shared_lore (1 línea <= 140 chars)\n"
        "- essence (descripción <= 240 chars)\n"
        "- catchphrases (lista de 2 a 4 muletillas cortas)\n"
        "- emotion_triggers (objeto con claves [happy], [annoyed], [shy], [smug], [soft])\n"
        "- base_few_shot (lista de 2 pares {user, assistant}, cada assistant iniciando con una etiqueta [tag])\n"
        "- axes (objeto con enteros 0-100: affection, teasing, sarcasm, patience, boldness)"
    )
    req_body: dict[str, Any] = {
        "model": model,
        "stream": False,
        "format": "json",
        "options": {"num_ctx": int(num_ctx), "temperature": 0.6},
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": f"Nombre: {clean_name}. Usuario: {clean_nick}. Arquetipo base: {archetype_card}. Idea: {desc}"},
        ],
    }
    if "qwen3" in model.lower():
        req_body["think"] = False

    try:
        async with httpx.AsyncClient(base_url=ollama_base_url.rstrip("/"), timeout=httpx.Timeout(12.0)) as client:
            if runtime is None:
                resp = await client.post("/api/chat", json=req_body)
                resp.raise_for_status()
                raw = resp.json().get("message", {}).get("content", "{}")
            else:
                async with runtime.lease(model):
                    resp = await client.post("/api/chat", json=req_body)
                    resp.raise_for_status()
                    raw = resp.json().get("message", {}).get("content", "{}")
            data = json.loads(raw)
            if not isinstance(data, dict):
                return fallback, False
    except Exception:
        return fallback, False

    few_shot: list[dict[str, str]] = []
    for p in (data.get("base_few_shot") or [])[:3]:
        if isinstance(p, dict) and p.get("user") and p.get("assistant"):
            a = str(p["assistant"]).strip()
            if not a.startswith("["):
                a = f"[happy] {a}"
            few_shot.append({"role": "user", "content": str(p["user"]).strip()[:200]})
            few_shot.append({"role": "assistant", "content": a[:240]})

    triggers = dict(fallback["emotion_triggers"])
    if isinstance(data.get("emotion_triggers"), dict):
        for tag in VALID_EMOTION_TAGS:
            v = data["emotion_triggers"].get(tag) or data["emotion_triggers"].get(tag.strip("[]"))
            if isinstance(v, str) and v.strip():
                triggers[tag] = v.strip()[:140]

    axes = dict(fallback["axes"])
    if isinstance(data.get("axes"), dict):
        for k in axes:
            try:
                if k in data["axes"]:
                    axes[k] = max(0, min(100, int(round(float(data["axes"][k])))))
            except (TypeError, ValueError):
                pass

    return {
        "relationship_role": str(data.get("relationship_role") or fallback["relationship_role"])[:60],
        "shared_lore": str(data.get("shared_lore") or fallback["shared_lore"])[:180],
        "essence": str(data.get("essence") or fallback["essence"])[:320],
        "speech_quirks": {
            "catchphrases": [str(x).strip()[:40] for x in (data.get("catchphrases") or fallback["speech_quirks"]["catchphrases"])[:6] if str(x).strip()],
            "allow_roleplay_actions": False,
        },
        "emotion_triggers": triggers,
        "base_few_shot": few_shot or fallback["base_few_shot"],
        "axes": axes,
    }, True
