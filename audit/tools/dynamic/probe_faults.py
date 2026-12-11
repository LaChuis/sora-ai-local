"""Sonda de inyección de fallos: Ollama caído, modelo ausente, puerto ocupado y voz ausente.

No se detiene el Ollama del usuario ni se ejecutan acciones destructivas: los
fallos se simulan con puertos cerrados, nombres de modelo inexistentes y rutas
de voz que no existen.
"""

from __future__ import annotations

import asyncio
import dataclasses
import socket
import time
from pathlib import Path
from typing import Any

import httpx

from dynamic.common import TMP_DIR, ensure_paths, environment, write_json


async def _ollama_down(base_url: str) -> dict[str, Any]:
    from brain.ollama_client import OllamaClient, OllamaError
    from config import config

    cfg = dataclasses.replace(config.ollama, base_url=base_url, timeout_seconds=2.0)
    client = OllamaClient(cfg)
    out: dict[str, Any] = {"base_url": base_url}
    started = time.perf_counter()
    try:
        await client.health_check()
        out["health_check_raised"] = False
    except Exception as exc:  # noqa: BLE001
        out["health_check_raised"] = True
        out["health_check_error"] = f"{type(exc).__name__}: {exc}"
        out["health_check_is_ollama_error"] = isinstance(exc, OllamaError)
    out["health_check_ms"] = round((time.perf_counter() - started) * 1000.0, 3)

    started = time.perf_counter()
    try:
        await client.chat("hola")
        out["chat_raised"] = False
    except Exception as exc:  # noqa: BLE001
        out["chat_raised"] = True
        out["chat_error"] = f"{type(exc).__name__}: {exc}"
        out["chat_is_ollama_error"] = isinstance(exc, OllamaError)
    out["chat_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
    await client.close()
    return out


async def _missing_model() -> dict[str, Any]:
    from brain.ollama_client import OllamaClient, OllamaError
    from config import config

    missing = "sora-modelo-inexistente:0b"
    cfg = dataclasses.replace(
        config.ollama,
        model=missing,
        heavy_model=missing,
        timeout_seconds=10.0,
    )
    client = OllamaClient(cfg)
    out: dict[str, Any] = {"model": missing}
    started = time.perf_counter()
    try:
        await client.health_check()
        out["health_check_raised"] = False
        out["health_check_behavior"] = "solo advierte; no bloquea el arranque"
    except Exception as exc:  # noqa: BLE001
        out["health_check_raised"] = True
        out["health_check_error"] = f"{type(exc).__name__}: {exc}"
    out["health_check_ms"] = round((time.perf_counter() - started) * 1000.0, 3)

    started = time.perf_counter()
    try:
        await client.chat("hola")
        out["chat_raised"] = False
    except Exception as exc:  # noqa: BLE001
        out["chat_raised"] = True
        out["chat_error"] = f"{type(exc).__name__}: {exc}"
        out["chat_is_ollama_error"] = isinstance(exc, OllamaError)
    out["chat_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
    await client.close()

    # Error crudo de la API para conservar el mensaje exacto.
    try:
        async with httpx.AsyncClient(
            base_url=config.ollama.base_url,
            timeout=10.0,
        ) as raw:
            resp = await raw.post(
                "/api/chat",
                json={
                    "model": missing,
                    "stream": False,
                    "messages": [{"role": "user", "content": "hola"}],
                    "options": {"num_predict": 1},
                },
            )
            out["api_status"] = resp.status_code
            out["api_body"] = resp.text[:1000]
    except Exception as exc:  # noqa: BLE001
        out["api_error"] = f"{type(exc).__name__}: {exc}"
    return out


async def _router_fallback() -> dict[str, Any]:
    from brain.semantic_router import SemanticRouter
    from config import config

    router = SemanticRouter(base_url="http://127.0.0.1:11499", model=config.ollama.router_model)
    started = time.perf_counter()
    try:
        decision = await router.classify("Refactoriza el orquestador y elimina la duplicación")
        return {
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 3),
            "route": decision.ruta_seleccionada,
            "origin": decision.origen,
            "tools": decision.requiere_herramientas,
            "fallback_ok": decision.origen == "heuristica",
        }
    finally:
        await router.close()


def _port_conflict() -> dict[str, Any]:
    from config import WebSocketConfig
    from server.ws_server import PetWebSocketServer

    host, port = "127.0.0.1", 8765
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        try:
            blocker.bind((host, port))
            blocker.listen(1)
        except OSError as exc:
            return {
                "skipped": True,
                "reason": f"{host}:{port} ya estaba ocupado: {exc}",
            }

        async def _try_start() -> dict[str, Any]:
            server = PetWebSocketServer(WebSocketConfig(host=host, port=port))
            started = time.perf_counter()
            try:
                await server.start()
                await server.stop()
                return {
                    "started": True,
                    "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 3),
                }
            except Exception as exc:  # noqa: BLE001
                return {
                    "started": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 3),
                }

        return asyncio.run(_try_start())


def _missing_voice() -> dict[str, Any]:
    from audio.tts import PiperTTSEngine
    from config import TTSConfig, config

    out: dict[str, Any] = {}
    missing_model = TMP_DIR / "faults" / "voz_inexistente.onnx"
    missing_cfg = TMP_DIR / "faults" / "voz_inexistente.onnx.json"
    started = time.perf_counter()
    try:
        engine = PiperTTSEngine(
            TTSConfig(model_path=missing_model, config_path=missing_cfg),
        )
        engine.load()
        out["load_raised"] = False
    except Exception as exc:  # noqa: BLE001
        out["load_raised"] = True
        out["load_error"] = f"{type(exc).__name__}: {exc}"
    out["load_ms"] = round((time.perf_counter() - started) * 1000.0, 3)

    # reload_voice con una voz inexistente: ¿cae a la voz instalada? (P1-10)
    started = time.perf_counter()
    try:
        engine = PiperTTSEngine(config.tts)
        engine.reload_voice("voz_que_no_existe|0")
        out["reload_raised"] = False
    except Exception as exc:  # noqa: BLE001
        out["reload_raised"] = True
        out["reload_error"] = f"{type(exc).__name__}: {exc}"
    out["reload_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
    out["configured_voice"] = Path(config.tts.model_path).name
    out["configured_voice_exists"] = Path(config.tts.model_path).exists()
    return out


async def run_faults_probe() -> dict[str, Any]:
    ensure_paths()
    from config import config

    started = time.perf_counter()
    result: dict[str, Any] = {
        "probe": "fault_injection",
        "cases": {},
        "ollama_base_url": config.ollama.base_url,
    }
    try:
        result["cases"]["ollama_down"] = await _ollama_down("http://127.0.0.1:11499")
        result["cases"]["missing_model"] = await _missing_model()
        result["cases"]["router_fallback"] = await _router_fallback()
        result["cases"]["port_conflict_8765"] = await asyncio.to_thread(_port_conflict)
        result["cases"]["missing_voice"] = await asyncio.to_thread(_missing_voice)

        port = result["cases"]["port_conflict_8765"]
        missing = result["cases"]["missing_model"]
        voice = result["cases"]["missing_voice"]
        problems = [
            port.get("started") is False,
            missing.get("health_check_raised") is False,
            voice.get("load_raised") is True,
            voice.get("reload_raised") is True,
        ]
        result.update(
            {
                "verdict": "HALLAZGOS" if any(problems) else "OK",
                "summary": (
                    "Ollama caído falla al primer turno; un modelo ausente solo "
                    "advierte en health_check; el puerto ocupado impide arrancar; "
                    "una voz Piper ausente no cae a la voz instalada."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("faults.json", result)
        return result
    except Exception as exc:  # noqa: BLE001
        result.update(
            {
                "verdict": "ERROR",
                "error": f"{type(exc).__name__}: {exc}",
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("faults.json", result)
        return result
