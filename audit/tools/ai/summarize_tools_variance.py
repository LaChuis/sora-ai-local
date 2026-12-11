"""Fase 3 — varianza del tool calling entre repeticiones.

Lee ``tool_calling_run1..3.json`` (tres ejecuciones independientes de la misma
sonda) y agrega precisión, pasos, bucles y fallos por ítem. Sirve para no
presentar una sola muestra como si fuera estable.
"""

from __future__ import annotations

import json
import statistics
from pathlib import Path

from ai.common import REPORT_DIR, ensure_paths, environment, write_json


def main() -> int:
    ensure_paths()
    runs = []
    for index in (1, 2, 3):
        path = REPORT_DIR / f"tool_calling_run{index}.json"
        if not path.exists():
            print(f"Falta {path.name}")
            return 1
        data = json.loads(path.read_text(encoding="utf-8"))
        runs.append(
            {
                "run": index,
                "tool_accuracy": data["tool_accuracy"],
                "first_tool_accuracy": data["first_tool_accuracy"],
                "avg_steps": data["avg_steps"],
                "turns_with_loops": data["turns_with_loops"],
                "turns_with_invalid_args": data["turns_with_invalid_args"],
                "raw_tool_calls_recovered": data["raw_tool_calls_recovered"],
                "failed_ids": [r["id"] for r in data["rows"] if not r["tool_correcta"]],
                "looped_ids": [r["id"] for r in data["rows"] if r["loops"]["has_loop"]],
            }
        )

    accuracies = [r["tool_accuracy"] for r in runs]
    per_id: dict[str, dict[str, int]] = {}
    for run in runs:
        for item_id in run["failed_ids"]:
            per_id.setdefault(item_id, {"failures": 0})["failures"] += 1
    consistent_failures = [
        {"id": item_id, "failures": stats["failures"]}
        for item_id, stats in sorted(per_id.items())
        if stats["failures"] == len(runs)
    ]

    result = {
        "probe": "tool_calling_variance",
        "runs": runs,
        "accuracy_mean": round(statistics.mean(accuracies), 3),
        "accuracy_min": min(accuracies),
        "accuracy_max": max(accuracies),
        "accuracy_stdev": round(statistics.pstdev(accuracies), 3),
        "consistent_failures": consistent_failures,
        "consistent_failure_count": len(consistent_failures),
        "verdict": "OK",
        **environment(),
    }
    write_json("tools_variance.json", result)
    print(
        f"[tools-variance] acc={[r['tool_accuracy'] for r in runs]} "
        f"mean={result['accuracy_mean']} sd={result['accuracy_stdev']} "
        f"consistent_failures={len(consistent_failures)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
