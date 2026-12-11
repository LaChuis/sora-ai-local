"""Sonda P1 de rendimiento: recarga del modelo por cambio de ``num_ctx``.

El router usa ``num_ctx=1024`` y el chat usa ``num_ctx=4096``. Ollama recarga el
modelo cuando cambia la ventana de contexto, aunque sea el mismo modelo. Esta
sonda mide el coste de mantener la ventana fija frente a alternar 4096/1024.
"""

from __future__ import annotations

import time
from typing import Any

import httpx

from dynamic.common import ensure_paths, environment, summarize_latencies, write_json


def _call(
    client: httpx.Client,
    label: str,
    model: str,
    keep_alive: str,
    num_ctx: int,
    num_predict: int,
    system: str | None,
    user: str,
    json_format: bool,
) -> dict[str, Any]:
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": user})
    payload: dict[str, Any] = {
        "model": model,
        "stream": False,
        "keep_alive": keep_alive,
        "options": {"num_ctx": num_ctx, "num_predict": num_predict, "temperature": 0.1},
        "messages": messages,
    }
    if json_format:
        payload["format"] = "json"
    started = time.perf_counter()
    try:
        body = client.post("/api/chat", json=payload).json()
        wall_ms = round((time.perf_counter() - started) * 1000.0, 3)
        return {
            "label": label,
            "num_ctx": num_ctx,
            "wall_ms": wall_ms,
            "load_ms": round((body.get("load_duration") or 0) / 1e6, 3),
            "prompt_eval_ms": round((body.get("prompt_eval_duration") or 0) / 1e6, 3),
            "eval_ms": round((body.get("eval_duration") or 0) / 1e6, 3),
            "prompt_eval_count": body.get("prompt_eval_count"),
            "eval_count": body.get("eval_count"),
            "error": body.get("error"),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "label": label,
            "num_ctx": num_ctx,
            "wall_ms": round((time.perf_counter() - started) * 1000.0, 3),
            "error": f"{type(exc).__name__}: {exc}",
        }


def run_ctx_switch_probe() -> dict[str, Any]:
    ensure_paths()
    from brain.semantic_router import _ROUTER_SYSTEM_PROMPT
    from config import config

    started = time.perf_counter()
    result: dict[str, Any] = {"probe": "context_switch", "model": config.ollama.model}
    try:
        with httpx.Client(
            base_url=config.ollama.base_url,
            timeout=httpx.Timeout(240.0),
        ) as client:

            def measure(
                label: str,
                num_ctx: int,
                num_predict: int,
                system: str | None,
                user: str,
                json_format: bool,
            ) -> dict[str, Any]:
                return _call(
                    client,
                    label,
                    config.ollama.model,
                    config.ollama.keep_alive,
                    num_ctx,
                    num_predict,
                    system,
                    user,
                    json_format,
                )

            same_4096 = [
                measure(f"same_4096_{i}", 4096, 20, None, "Responde solo: ok", False)
                for i in range(3)
            ]
            same_1024 = [
                measure(
                    f"same_1024_{i}",
                    1024,
                    60,
                    _ROUTER_SYSTEM_PROMPT,
                    "Cuéntame un dato curioso corto.",
                    True,
                )
                for i in range(3)
            ]
            alternating = []
            for i in range(2):
                alternating.append(
                    measure(
                        f"alt_chat_{i}",
                        4096,
                        20,
                        None,
                        "Responde solo: ok",
                        False,
                    )
                )
                alternating.append(
                    measure(
                        f"alt_router_{i}",
                        1024,
                        60,
                        _ROUTER_SYSTEM_PROMPT,
                        "Cuéntame un dato curioso corto.",
                        True,
                    )
                )

        warm_4096 = [item for item in same_4096[1:] if "wall_ms" in item]
        warm_1024 = [item for item in same_1024[1:] if "wall_ms" in item]
        switch_loads = [item.get("load_ms") or 0.0 for item in alternating[1:] if "load_ms" in item]
        warm_4096_summary = summarize_latencies([item["wall_ms"] for item in warm_4096])
        warm_1024_summary = summarize_latencies([item["wall_ms"] for item in warm_1024])
        result.update(
            {
                "calls": {
                    "same_context_4096": same_4096,
                    "same_context_1024": same_1024,
                    "alternating": alternating,
                },
                "analysis": {
                    "warm_4096": warm_4096_summary,
                    "warm_1024": warm_1024_summary,
                    "cold_load_4096_ms": same_4096[0].get("load_ms"),
                    "cold_load_1024_ms": same_1024[0].get("load_ms"),
                    "switch_load_ms": [round(value, 3) for value in switch_loads],
                    "switch_load_total_ms": round(sum(switch_loads), 3),
                    "context_switch_reload_confirmed": all(value > 1000.0 for value in switch_loads),
                    "note": (
                        "Cada cambio 4096<->1024 provoca una recarga de ~4 s del mismo modelo. "
                        "En un turno con router LLM hay dos cambios: 1024 (router) y 4096 (chat)."
                    ),
                },
                "verdict": "RECARGA_CONFIRMADA"
                if all(value > 1000.0 for value in switch_loads)
                else "SIN_RECARGA",
                "summary": (
                    f"4096 en caliente={warm_4096_summary['p50_ms']}ms, "
                    f"1024 en caliente={warm_1024_summary['p50_ms']}ms, "
                    f"recargas por alternancia={[round(v) for v in switch_loads]}ms."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("ctx_switch.json", result)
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
        write_json("ctx_switch.json", result)
        return result
