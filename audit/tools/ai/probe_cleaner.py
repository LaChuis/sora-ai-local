"""Fase 3 — verificación del limpiador de respuestas ``_clean_final_reply``.

El limpiador existe para que nunca se muestre JSON de tool calls al usuario.
Esta sonda comprueba un efecto colateral: una respuesta normal que empieza por
la etiqueta de emoción obligatoria ``[alegre]`` también empieza por ``[`` y es
sustituida por el texto de relleno.

No hace llamadas a Ollama: ejercita el método real de producción con cadenas
controladas y cruza el resultado con la evidencia de ``tool_calling*.json``.
"""

from __future__ import annotations

import json
import time
from typing import Any

from ai.common import REPORT_DIR, ensure_paths, environment, read_json, write_json

CASES = [
    {"input": "[alegre] Hola, ¿qué tal?", "esperado": "conservar"},
    {"input": "[neutral] Tu color favorito es el azul.", "esperado": "conservar"},
    {"input": "[explicando] Una API REST usa HTTP.", "esperado": "conservar"},
    # Una etiqueta sola no es una respuesta válida: no hay contenido que mostrar
    # ni que pronunciar, así que el limpiador debe sustituirla por relleno.
    {"input": "[alegre]", "esperado": "reemplazar"},
    {"input": "Hola, ¿qué tal?", "esperado": "conservar"},
    {"input": '{"name": "abrir_aplicacion", "arguments": {}}', "esperado": "limpiar"},
    {"input": "<tool_call>{}</tool_call>", "esperado": "limpiar"},
]


def run_cleaner_probe() -> dict[str, Any]:
    ensure_paths()
    from brain.ollama_client import OllamaClient
    from config import config

    started = time.perf_counter()
    client = OllamaClient(cfg=config.ollama)
    cases: list[dict[str, Any]] = []
    try:
        for case in CASES:
            output = client._clean_final_reply(case["input"])
            cases.append(
                {
                    "input": case["input"],
                    "esperado": case["esperado"],
                    "output": output,
                    "conservado": output.strip() == case["input"].strip(),
                }
            )
    finally:
        import asyncio

        asyncio.run(client.close())

    destroyed = [c for c in cases if c["esperado"] == "conservar" and not c["conservado"]]

    # Cruce con la evidencia de tool calling: respuestas con etiqueta que acabaron
    # en el texto de relleno.
    observed: list[dict[str, Any]] = []
    for name in ("tool_calling.json", "tool_calling_run1.json", "tool_calling_run2.json", "tool_calling_run3.json"):
        path = REPORT_DIR / name
        if not path.exists():
            continue
        data = read_json(path)
        cleaned = []
        for row in data.get("rows", []):
            steps = row.get("steps_detail") or []
            content = ""
            for step in reversed(steps):
                if step.get("content_preview"):
                    content = step["content_preview"]
                    break
            reply = row.get("reply_preview") or ""
            if content.strip().startswith("[") and reply.startswith("Listo,"):
                cleaned.append(row["id"])
        observed.append({"file": name, "cleaned_emotion_replies": len(cleaned), "ids": cleaned})

    result = {
        "probe": "reply_cleaner",
        "cases": cases,
        "destroyed_valid_replies": len(destroyed),
        "destroyed_inputs": [c["input"] for c in destroyed],
        "observed_in_tool_runs": observed,
        "verdict": "BUG" if destroyed else "OK",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("reply_cleaner.json", result)
    print(
        f"[cleaner] destroyed={len(destroyed)}/{len(CASES)} "
        f"verdict={result['verdict']}",
        flush=True,
    )
    return result


if __name__ == "__main__":
    run_cleaner_probe()
