"""Fase 0 — agregación de métricas por turno (JSONL -> KPIs P50/P95).

Lee audit/metrics/turns.jsonl (o SORA_METRICS_PATH) y calcula:
  * número de turnos y tasa de éxito;
  * distribución de rutas y de herramientas;
  * P50/P95 de router_ms, first_token_ms, tool_ms, ttfa_ms y total_ms;
  * tokens de prompt/completación por turno;
  * tasa de tool-calls inválidas.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\aggregate_metrics.py
  .\\.venv\\Scripts\\python.exe audit\\tools\\aggregate_metrics.py --input ruta.jsonl
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INPUT = ROOT / "audit" / "metrics" / "turns.jsonl"
OUT_FILE = ROOT / "audit" / "metrics" / "turns_summary.json"


def percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    k = (len(ordered) - 1) * (pct / 100.0)
    lo = int(k)
    hi = min(lo + 1, len(ordered) - 1)
    frac = k - lo
    return ordered[lo] + (ordered[hi] - ordered[lo]) * frac


def stats(values: list[float]) -> dict:
    clean = [v for v in values if v is not None]
    if not clean:
        return {"n": 0, "p50": None, "p95": None, "mean": None, "max": None}
    return {
        "n": len(clean),
        "p50": round(percentile(clean, 50), 1),
        "p95": round(percentile(clean, 95), 1),
        "mean": round(statistics.fmean(clean), 1),
        "max": round(max(clean), 1),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    args = parser.parse_args()

    path: Path = args.input
    if not path.exists():
        print(f"No existe el archivo de métricas: {path}")
        print("Arranca Sora, haz algunos turnos y vuelve a ejecutar este script.")
        return 1

    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            continue

    if not records:
        print("El archivo existe pero no contiene turnos válidos.")
        return 1

    total = len(records)
    ok = sum(1 for r in records if r.get("ok"))
    routes = Counter(r.get("route") or "desconocida" for r in records)
    tools = Counter(t for r in records for t in (r.get("tools") or []))
    tool_calls = sum(int(r.get("tool_calls_total") or 0) for r in records)
    invalid_calls = sum(int(r.get("tool_calls_invalid") or 0) for r in records)

    summary = {
        "turns": total,
        "ok_rate": round(ok / total, 3),
        "routes": dict(routes),
        "tools": dict(tools),
        "tool_calls_total": tool_calls,
        "tool_calls_invalid": invalid_calls,
        "tool_call_invalid_rate": round(invalid_calls / tool_calls, 3) if tool_calls else 0.0,
        "router_ms": stats([r.get("router_ms") for r in records]),
        "first_token_ms": stats([r.get("first_token_ms") for r in records]),
        "tool_ms": stats([r.get("tool_ms") for r in records]),
        "ttfa_ms": stats([r.get("ttfa_ms") for r in records]),
        "total_ms": stats([r.get("total_ms") for r in records]),
        "tokens_prompt": stats([r.get("tokens_prompt") for r in records]),
        "tokens_completion": stats([r.get("tokens_completion") for r in records]),
        "reply_chars": stats([r.get("reply_chars") for r in records]),
    }

    OUT_FILE.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print("== FASE 0 · MÉTRICAS POR TURNO ==")
    print(f"Turnos: {total} | Éxito: {summary['ok_rate'] * 100:.1f}%")
    print(f"Rutas: {summary['routes']}")
    print(f"Tool calls: {tool_calls} | inválidas: {invalid_calls} ({summary['tool_call_invalid_rate'] * 100:.1f}%)")
    for key in ("router_ms", "first_token_ms", "tool_ms", "ttfa_ms", "total_ms"):
        s = summary[key]
        if s["n"]:
            print(f"{key:16s} n={s['n']:3d}  P50={s['p50']:8.1f} ms  P95={s['p95']:8.1f} ms  max={s['max']:8.1f}")
    for key in ("tokens_prompt", "tokens_completion"):
        s = summary[key]
        if s["n"]:
            print(f"{key:16s} n={s['n']:3d}  P50={s['p50']:8.1f}  P95={s['p95']:8.1f}")
    print(f"\nResumen escrito en: {OUT_FILE.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
