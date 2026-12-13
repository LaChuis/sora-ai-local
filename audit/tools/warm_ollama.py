"""Precalienta el modelo de Ollama antes de las sondas de la Fase 5.

En este equipo (CPU-only) la primera carga del modelo tarda ~150 s y cualquier
cambio de ``num_ctx`` fuerza una recarga. Las sondas usan timeouts cortos
(p. ej. el router, 12 s), así que sin precalentar se registran fallbacks falsos.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\warm_ollama.py
  .\\.venv\\Scripts\\python.exe audit\\tools\\warm_ollama.py --model qwen2.5:3b --num-ctx 8192
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.request

BASE_URL = "http://127.0.0.1:11434"


def _one(model: str, num_ctx: int, keep_alive: str, timeout: float) -> float:
    payload = {
        "model": model,
        "stream": False,
        "keep_alive": keep_alive,
        "format": "json",
        "options": {"num_ctx": num_ctx, "temperature": 0.1},
        "messages": [
            {"role": "system", "content": "Devuelve JSON con la clave ok."},
            {"role": "user", "content": "hola"},
        ],
    }
    req = urllib.request.Request(
        f"{BASE_URL}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    started = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        json.loads(resp.read())
    return time.perf_counter() - started


def main() -> None:
    parser = argparse.ArgumentParser(description="Precalienta un modelo de Ollama")
    parser.add_argument("--model", default="qwen2.5:3b")
    parser.add_argument("--num-ctx", type=int, default=8192)
    parser.add_argument("--keep-alive", default="30m")
    parser.add_argument("--timeout", type=float, default=400.0)
    parser.add_argument("--attempts", type=int, default=6)
    parser.add_argument("--target", type=float, default=25.0, help="Segundos considerados 'caliente'")
    args = parser.parse_args()

    for attempt in range(1, args.attempts + 1):
        try:
            elapsed = _one(args.model, args.num_ctx, args.keep_alive, args.timeout)
        except Exception as exc:  # noqa: BLE001
            print(f"intento {attempt}: error {type(exc).__name__}: {exc}")
            continue
        print(f"intento {attempt}: {elapsed:.2f}s")
        if elapsed <= args.target:
            print(f"modelo caliente: {args.model} num_ctx={args.num_ctx}")
            return
    raise SystemExit("no se pudo precalentar el modelo; ¿está Ollama en marcha?")


if __name__ == "__main__":
    main()
