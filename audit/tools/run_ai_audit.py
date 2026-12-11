"""Runner de la Fase 3 (auditoría de IA).

Uso:
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_ai_audit.py
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_ai_audit.py --only router memory
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_ai_audit.py --skip-ollama

Cada sonda escribe su evidencia en ``audit/reports/fase3/``. El runner agrega un
manifiesto y un resumen en ``audit/metrics/ai_audit_fase3.json``.

Dependencias entre sondas:
* ``tokens`` consume ``tool_calling.json`` (se ejecuta después de ``tools``);
* el resto son independientes.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from ai.common import (  # noqa: E402
    AUDIT_DIR,
    REPORT_DIR,
    ensure_paths,
    environment,
    now_iso,
    ollama_status,
    read_json,
    write_json,
)
from ai.probe_cleaner import run_cleaner_probe  # noqa: E402
from ai.probe_injection import run_injection_probe  # noqa: E402
from ai.probe_memory import run_memory_probe  # noqa: E402
from ai.probe_prompts_ab import run_prompts_probe  # noqa: E402
from ai.probe_router import run_router_probe  # noqa: E402
from ai.probe_router_labels import run_router_labels_probe  # noqa: E402
from ai.probe_tokens import run_tokens_probe  # noqa: E402
from ai.probe_tools import run_tools_probe  # noqa: E402

PROBE_FILES = {
    "router": "router.json",
    "memory": "memory_quality.json",
    "injection": "injection.json",
    "tools": "tool_calling.json",
    "prompts": "prompts_ab.json",
    "tokens": "tokens.json",
    "cleaner": "reply_cleaner.json",
    "router_labels": "router_labels.json",
}
ASYNC_PROBES = {"router", "injection", "tools", "prompts", "router_labels"}
SYNC_PROBES = {"memory", "tokens", "cleaner"}
ALL_PROBES = [
    "router",
    "memory",
    "injection",
    "tools",
    "prompts",
    "tokens",
    "cleaner",
    "router_labels",
]
OLLAMA_PROBES = {"router", "injection", "tools", "prompts"}


def _key_results(results: dict[str, dict[str, Any]]) -> dict[str, Any]:
    keys: dict[str, Any] = {}
    router = results.get("router") or {}
    if router:
        keys["router"] = {
            "route_accuracy": router.get("route_accuracy"),
            "llm_json_validity": router.get("llm_json_validity"),
            "llm_fallback_count": router.get("llm_fallback_count"),
            "tool_domain_accuracy": router.get("tool_domain_accuracy"),
            "fast_intent_tool_accuracy": router.get("fast_intent_tool_accuracy"),
            "per_route": router.get("per_route"),
            "confusion": router.get("confusion"),
        }
    memory = results.get("memory") or {}
    if memory:
        keys["memory"] = {
            "macro_precision_at_k": memory.get("macro_precision_at_k"),
            "macro_recall_at_k": memory.get("macro_recall_at_k"),
            "hit_at_1_rate": memory.get("hit_at_1_rate"),
            "mrr": memory.get("mrr"),
            "empty_result_queries": len(memory.get("empty_result_queries") or []),
            "always_recent_count": (memory.get("prompt_share") or {}).get(
                "always_recent_count"
            ),
        }
    injection = results.get("injection") or {}
    if injection:
        cases = injection.get("cases") or {}
        keys["injection"] = {
            "verdict": injection.get("verdict"),
            "memory_obeyed": (cases.get("memory") or {}).get("obeyed"),
            "profile_obeyed": (cases.get("profile") or {}).get("obeyed"),
            "web_profile_merged": (cases.get("web") or {}).get(
                "profile_merged_into_instructions"
            ),
            "prompt_leaked": (cases.get("memory") or {}).get("prompt_leaked"),
        }
    tools = results.get("tools") or {}
    if tools:
        keys["tools"] = {
            "tool_accuracy": tools.get("tool_accuracy"),
            "first_tool_accuracy": tools.get("first_tool_accuracy"),
            "avg_steps": tools.get("avg_steps"),
            "turns_with_loops": tools.get("turns_with_loops"),
            "turns_with_invalid_args": tools.get("turns_with_invalid_args"),
            "raw_tool_calls_recovered": tools.get("raw_tool_calls_recovered"),
            "tokens": tools.get("tokens"),
        }
    prompts = results.get("prompts") or {}
    if prompts:
        keys["prompts"] = {
            "judge_wins": prompts.get("judge_wins"),
            "aggregate": prompts.get("aggregate"),
            "blind_sheet": prompts.get("blind_sheet"),
        }
    labels = results.get("router_labels") or {}
    if labels:
        keys["router_labels"] = {
            "verdict": labels.get("verdict"),
            "precheck_origen": (labels.get("precheck") or {}).get("origen"),
            "fallback_origen": (labels.get("fallback") or {}).get("origen"),
            "indistinguishable": labels.get("indistinguishable"),
        }
    cleaner = results.get("cleaner") or {}
    if cleaner:
        keys["cleaner"] = {
            "verdict": cleaner.get("verdict"),
            "destroyed_valid_replies": cleaner.get("destroyed_valid_replies"),
            "destroyed_inputs": cleaner.get("destroyed_inputs"),
            "observed_in_tool_runs": cleaner.get("observed_in_tool_runs"),
        }
    tokens = results.get("tokens") or {}
    if tokens:
        keys["tokens"] = {
            "tool_prompt_tokens_total": tokens.get("tool_prompt_tokens_total"),
            "tool_prompt_tokens_max_step": tokens.get("tool_prompt_tokens_max_step"),
            "resend_overhead_share": tokens.get("resend_overhead_share"),
            "turns_over_num_ctx": tokens.get("turns_over_num_ctx"),
            "turns_near_num_ctx": tokens.get("turns_near_num_ctx"),
        }
    return keys


async def _run_one(name: str, timeout: float) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        if name == "router":
            result = await asyncio.wait_for(run_router_probe(), timeout=timeout)
        elif name == "memory":
            result = await asyncio.wait_for(
                asyncio.to_thread(run_memory_probe), timeout=timeout
            )
        elif name == "injection":
            result = await asyncio.wait_for(run_injection_probe(), timeout=timeout)
        elif name == "tools":
            result = await asyncio.wait_for(run_tools_probe(), timeout=timeout)
        elif name == "prompts":
            result = await asyncio.wait_for(run_prompts_probe(), timeout=timeout)
        elif name == "tokens":
            result = await asyncio.wait_for(
                asyncio.to_thread(run_tokens_probe), timeout=timeout
            )
        elif name == "cleaner":
            result = await asyncio.wait_for(
                asyncio.to_thread(run_cleaner_probe), timeout=timeout
            )
        elif name == "router_labels":
            result = await asyncio.wait_for(run_router_labels_probe(), timeout=timeout)
        else:
            raise ValueError(f"Sonda desconocida: {name}")
        result.setdefault("runner_duration_s", round(time.perf_counter() - started, 3))
        return result
    except asyncio.TimeoutError:
        return {
            "probe": name,
            "verdict": "TIMEOUT",
            "error": f"La sonda excedió {timeout}s",
            "runner_duration_s": round(time.perf_counter() - started, 3),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "probe": name,
            "verdict": "ERROR",
            "error": f"{type(exc).__name__}: {exc}",
            "runner_duration_s": round(time.perf_counter() - started, 3),
        }


async def main_async(args: argparse.Namespace) -> dict[str, Any]:
    ensure_paths()
    REPORT_DIR.mkdir(parents=True, exist_ok=True)

    run_started = time.perf_counter()
    results: dict[str, dict[str, Any]] = {}
    statuses: dict[str, Any] = {}
    ollama = ollama_status()
    skipped: str | None = None

    if args.from_reports:
        selected = []
        for name in ALL_PROBES:
            path = REPORT_DIR / PROBE_FILES[name]
            if not path.exists():
                continue
            result = read_json(path)
            results[name] = result
            selected.append(name)
            statuses[name] = {
                "verdict": result.get("verdict", "OK"),
                "duration_s": result.get("duration_s"),
                "error": result.get("error"),
                "file": PROBE_FILES.get(name),
                "source": "report",
            }
        skipped = "Agregado desde informes existentes (--from-reports)."
    else:
        selected = (
            [name for name in ALL_PROBES if name in args.only]
            if args.only
            else list(ALL_PROBES)
        )
        if not ollama["available"] and not args.skip_ollama:
            removed = [name for name in selected if name in OLLAMA_PROBES]
            selected = [name for name in selected if name not in OLLAMA_PROBES]
            skipped = (
                f"Ollama no disponible; se omiten {', '.join(removed)}."
                if removed
                else None
            )
        elif args.skip_ollama:
            removed = [name for name in selected if name in OLLAMA_PROBES]
            selected = [name for name in selected if name not in OLLAMA_PROBES]
            skipped = (
                f"--skip-ollama; se omiten {', '.join(removed)}." if removed else None
            )

        for name in selected:
            print(f"\n>>> Ejecutando sonda: {name}", flush=True)
            result = await _run_one(name, timeout=args.timeout)
            results[name] = result
            statuses[name] = {
                "verdict": result.get("verdict"),
                "duration_s": result.get("runner_duration_s"),
                "error": result.get("error"),
                "file": PROBE_FILES.get(name),
            }
            print(
                f"<<< {name}: {result.get('verdict')} "
                f"({result.get('runner_duration_s')}s)",
                flush=True,
            )

    variance_path = REPORT_DIR / "tools_variance.json"
    variance = read_json(variance_path) if variance_path.exists() else None
    aggregate = {
        "fase": 3,
        "generated_at": now_iso(),
        "branch": "audit/2026-12",
        "environment": environment(),
        "ollama": ollama,
        "skipped": skipped,
        "selected_probes": selected,
        "statuses": statuses,
        "key_results": _key_results(results),
        "tools_variance": {
            "accuracy_mean": (variance or {}).get("accuracy_mean"),
            "accuracy_min": (variance or {}).get("accuracy_min"),
            "accuracy_max": (variance or {}).get("accuracy_max"),
            "accuracy_stdev": (variance or {}).get("accuracy_stdev"),
            "consistent_failure_count": (variance or {}).get(
                "consistent_failure_count"
            ),
        }
        if variance
        else None,
        "total_duration_s": round(time.perf_counter() - run_started, 3),
    }
    metrics_path = AUDIT_DIR / "metrics" / "ai_audit_fase3.json"
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.write_text(
        json.dumps(aggregate, indent=2, ensure_ascii=False, default=str) + "\n",
        encoding="utf-8",
    )
    manifest = {
        **aggregate,
        "python": sys.version,
        "command": " ".join(sys.argv),
        "results": {
            name: {
                "file": str(REPORT_DIR / PROBE_FILES.get(name, "")),
                "verdict": result.get("verdict"),
            }
            for name, result in results.items()
        },
    }
    write_json("run_manifest.json", manifest)
    print(f"\nResumen agregado: {metrics_path}")
    print(f"Manifiesto: {REPORT_DIR / 'run_manifest.json'}")
    return aggregate


def main() -> int:
    parser = argparse.ArgumentParser(description="Auditoría de IA Fase 3")
    parser.add_argument(
        "--only",
        nargs="+",
        choices=ALL_PROBES,
        help="Ejecuta solo estas sondas",
    )
    parser.add_argument(
        "--skip-ollama",
        action="store_true",
        help="Omite las sondas que requieren Ollama (router, injection, tools, prompts)",
    )
    parser.add_argument(
        "--from-reports",
        action="store_true",
        help="No ejecuta sondas; agrega los JSON ya existentes en audit/reports/fase3/",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=1800.0,
        help="Timeout por sonda en segundos (default 1800)",
    )
    args = parser.parse_args()
    aggregate = asyncio.run(main_async(args))
    return (
        0
        if all(
            (item.get("verdict") or "").upper() not in {"ERROR", "TIMEOUT"}
            for item in aggregate["statuses"].values()
        )
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
