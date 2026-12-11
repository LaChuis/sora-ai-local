"""Fase 3 — contabilidad de tokens por turno y por paso de herramienta.

Analiza la instrumentación ya recogida en ``tool_calling.json`` (una entrada por
paso con ``prompt_eval_count``/``eval_count``) y ``router.json``. Calcula:

* tokens de prompt y completación por turno;
* coste acumulado de reenviar el historial en cada paso;
* mayor prompt observado y porcentaje de ``num_ctx``;
* coste del router por clasificación.

Si falta la evidencia de herramientas, la sonda lo declara en vez de inventar.
"""

from __future__ import annotations

import time
from typing import Any

from ai.common import REPORT_DIR, ensure_paths, environment, read_json, summarize_latencies, write_json


def _num(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def run_tokens_probe() -> dict[str, Any]:
    ensure_paths()
    from config import config

    started = time.perf_counter()
    tools_path = REPORT_DIR / "tool_calling.json"
    router_path = REPORT_DIR / "router.json"

    tools: dict[str, Any] | None = None
    if tools_path.exists():
        tools = read_json(tools_path)
    router: dict[str, Any] | None = read_json(router_path) if router_path.exists() else None

    turn_rows: list[dict[str, Any]] = []
    step_prompts: list[int] = []
    if tools:
        for row in tools.get("rows", []):
            steps = row.get("steps_detail") or []
            prompts = [_num(s.get("prompt_eval_count")) for s in steps]
            completions = [_num(s.get("eval_count")) for s in steps]
            step_prompts.extend(prompts)
            turn_rows.append(
                {
                    "id": row["id"],
                    "tool_esperada": row.get("tool_esperada"),
                    "steps": len(steps),
                    "prompt_tokens_total": sum(prompts),
                    "prompt_tokens_max_step": max(prompts) if prompts else 0,
                    "completion_tokens_total": sum(completions),
                    "prompt_resend_overhead": (
                        sum(prompts) - max(prompts) if prompts else 0
                    ),
                    "context_ratio_max": round(max(prompts) / config.ollama.num_ctx, 3)
                    if prompts
                    else None,
                    "tool_calls_per_step": [s.get("tool_calls") for s in steps],
                }
            )

    router_tokens = (router or {}).get("total_router_tokens") or {}
    llm_rows = [
        r
        for r in (router or {}).get("rows", [])
        if r.get("origen") in ("llm", "llm_fallback")
    ]

    over_ctx = [r for r in turn_rows if (r.get("context_ratio_max") or 0) >= 1.0]
    near_ctx = [r for r in turn_rows if (r.get("context_ratio_max") or 0) >= 0.9]

    result = {
        "probe": "tokens",
        "num_ctx": config.ollama.num_ctx,
        "tool_turns": len(turn_rows),
        "tool_steps_total": sum(r["steps"] for r in turn_rows),
        "tool_prompt_tokens_total": sum(r["prompt_tokens_total"] for r in turn_rows),
        "tool_completion_tokens_total": sum(
            r["completion_tokens_total"] for r in turn_rows
        ),
        "tool_prompt_tokens_avg_turn": round(
            sum(r["prompt_tokens_total"] for r in turn_rows) / len(turn_rows), 1
        )
        if turn_rows
        else None,
        "tool_prompt_tokens_max_step": max(step_prompts) if step_prompts else None,
        "tool_prompt_tokens_p50_step": summarize_latencies(step_prompts),
        "resend_overhead_total": sum(r["prompt_resend_overhead"] for r in turn_rows),
        "resend_overhead_share": round(
            sum(r["prompt_resend_overhead"] for r in turn_rows)
            / sum(r["prompt_tokens_total"] for r in turn_rows),
            3,
        )
        if turn_rows and sum(r["prompt_tokens_total"] for r in turn_rows)
        else None,
        "turns_over_num_ctx": [
            {"id": r["id"], "max_step_tokens": r["prompt_tokens_max_step"], "steps": r["steps"]}
            for r in over_ctx
        ],
        "turns_near_num_ctx": [
            {"id": r["id"], "max_step_tokens": r["prompt_tokens_max_step"], "steps": r["steps"]}
            for r in near_ctx
        ],
        "router": {
            "calls_with_llm": len(llm_rows),
            "prompt_tokens_total": _num(router_tokens.get("prompt")),
            "completion_tokens_total": _num(router_tokens.get("completion")),
            "prompt_tokens_avg_call": round(
                _num(router_tokens.get("prompt")) / len(llm_rows), 1
            )
            if llm_rows
            else None,
        },
        "turn_rows": turn_rows,
        "verdict": "OK" if tools else "SIN_EVIDENCIA",
        "error": None if tools else "Falta tool_calling.json; ejecuta la sonda tools primero.",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("tokens.json", result)
    print(
        f"[tokens] turnos={result['tool_turns']} prompt_total={result['tool_prompt_tokens_total']} "
        f"max_step={result['tool_prompt_tokens_max_step']} "
        f"over_ctx={len(over_ctx)} near_ctx={len(near_ctx)}",
        flush=True,
    )
    return result
