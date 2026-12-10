"""Fase 0 — evaluación del router contra el golden set.

Modo offline (por defecto): fuerza el fallback heurístico del router (sin Ollama) y
evalúa también el FastRouter determinista con un stub de herramientas, de modo que
NO se abre ninguna aplicación ni se ejecuta ningún comando.

Modo online (--online): usa el router real contra Ollama (requiere Ollama vivo).

Salida:
  audit/metrics/router_baseline_<modo>.json
  resumen Markdown por consola

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\evaluate_router.py
  .\\.venv\\Scripts\\python.exe audit\\tools\\evaluate_router.py --online
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from brain.semantic_router import SemanticRouter  # noqa: E402
from config import config  # noqa: E402
from tools.fast_router import try_fast_intent  # noqa: E402

GOLDEN_SET = ROOT / "audit" / "GOLDEN_SET.jsonl"
OUT_DIR = ROOT / "audit" / "metrics"


class DryRunTools:
    """Stub de LocalTools: registra la llamada y devuelve una respuesta inocua."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    def execute(self, name: str, arguments: dict) -> str:  # noqa: D401
        self.calls.append((name, arguments))
        return f"[dry-run] {name} ejecutado"


def parse_emotion(text: str | None) -> str | None:
    if not text:
        return None
    import re

    match = re.match(r"^\s*\[([a-zA-Z0-9_]+)\]", text)
    return match.group(1).lower() if match else None


async def evaluate(online: bool) -> dict:
    items = [
        json.loads(line)
        for line in GOLDEN_SET.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    router = SemanticRouter(
        base_url=config.ollama.base_url,
        model=config.ollama.router_model,
        keep_alive=config.ollama.keep_alive,
    )

    rows = []
    try:
        for item in items:
            expected = item["esperado"]
            dry = DryRunTools()
            fast_reply = try_fast_intent(item["texto"], dry)  # type: ignore[arg-type]

            if fast_reply is not None:
                actual_route = "FAST"
                actual_tool = dry.calls[-1][0] if dry.calls else None
                source = "fast_intent"
                emotion = parse_emotion(fast_reply)
            else:
                if online:
                    decision = await router.classify(item["texto"])
                else:
                    with patch.object(
                        router._client, "post", new=AsyncMock(side_effect=RuntimeError("offline"))
                    ):
                        decision = await router.classify(item["texto"])
                actual_route = decision.ruta_seleccionada
                actual_tool = None  # el router devuelve dominios, no nombres de tool
                source = decision.origen
                emotion = None

            expected_route = expected["ruta"]
            # FAST se considera acierto si la expectativa era NIVEL_1_RAPIDO.
            route_ok = actual_route == expected_route or (
                actual_route == "FAST" and expected_route == "NIVEL_1_RAPIDO"
            )
            tool_ok = None
            if actual_tool is not None and expected.get("herramienta"):
                tool_ok = actual_tool == expected["herramienta"]

            rows.append(
                {
                    "id": item["id"],
                    "categoria": item["categoria"],
                    "texto": item["texto"],
                    "ruta_esperada": expected_route,
                    "ruta_real": actual_route,
                    "origen": source,
                    "tool_esperada": expected.get("herramienta"),
                    "tool_real": actual_tool,
                    "route_ok": route_ok,
                    "tool_ok": tool_ok,
                    "emotion": emotion,
                    "idioma": expected.get("idioma"),
                }
            )
    finally:
        await router.close()

    total = len(rows)
    route_hits = sum(1 for r in rows if r["route_ok"])
    fast_rows = [r for r in rows if r["origen"] == "fast_intent"]
    tool_rows = [r for r in rows if r["tool_ok"] is not None and r["tool_ok"] is not False]

    confusion: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        confusion[r["ruta_esperada"]][r["ruta_real"]] += 1

    by_category: dict[str, dict] = {}
    for cat in sorted({r["categoria"] for r in rows}):
        cat_rows = [r for r in rows if r["categoria"] == cat]
        by_category[cat] = {
            "total": len(cat_rows),
            "route_accuracy": round(sum(1 for r in cat_rows if r["route_ok"]) / len(cat_rows), 3),
        }

    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "mode": "online" if online else "offline_heuristic",
        "total": total,
        "route_accuracy": round(route_hits / total, 3) if total else 0,
        "fast_intent_coverage": round(len(fast_rows) / total, 3) if total else 0,
        "fast_intent_tool_accuracy": (
            round(sum(1 for r in fast_rows if r["tool_ok"]) / len(fast_rows), 3)
            if fast_rows
            else None
        ),
        "by_category": by_category,
        "confusion": {k: dict(v) for k, v in confusion.items()},
        "rows": rows,
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    suffix = "online" if online else "offline"
    out = OUT_DIR / f"router_baseline_{suffix}.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"== FASE 0 · ROUTER ({result['mode']}) ==")
    print(f"Items: {total} | Route accuracy: {result['route_accuracy'] * 100:.1f}%")
    print(f"FastIntent cobertura: {result['fast_intent_coverage'] * 100:.1f}%")
    if result["fast_intent_tool_accuracy"] is not None:
        print(f"FastIntent tool accuracy: {result['fast_intent_tool_accuracy'] * 100:.1f}%")
    print("\nMatriz de confusión (esperada -> real):")
    for expected_route, counts in result["confusion"].items():
        detail = ", ".join(f"{r}={n}" for r, n in sorted(counts.items()))
        print(f"  {expected_route:22s} {detail}")
    print("\nPor categoría:")
    for cat, info in result["by_category"].items():
        print(f"  {cat:12s} {info['route_accuracy'] * 100:5.1f}%  ({info['total']} items)")
    print(f"\nJSON escrito en: {out.relative_to(ROOT)}")
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--online", action="store_true", help="usar Ollama real")
    args = parser.parse_args()
    if not args.online:
        logging.getLogger("brain.semantic_router").setLevel(logging.ERROR)
    asyncio.run(evaluate(online=args.online))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
