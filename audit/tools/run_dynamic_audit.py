"""Runner de la Fase 2 (auditoría dinámica).

Uso:
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_dynamic_audit.py
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_dynamic_audit.py --only ws paths
    .\\.venv\\Scripts\\python.exe audit\\tools\\run_dynamic_audit.py --skip-ai

Cada sonda escribe su evidencia en ``audit/reports/fase2/`` y el runner agrega
un manifiesto y un resumen en ``audit/metrics/dynamic_audit_fase2.json``.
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

from dynamic.common import (  # noqa: E402
    AUDIT_DIR,
    REPORT_DIR,
    environment,
    now_iso,
    set_audit_metrics_path,
    write_json,
)
from dynamic.probe_concurrency import run_concurrency_probe  # noqa: E402
from dynamic.probe_context import run_context_probe  # noqa: E402
from dynamic.probe_ctx_switch import run_ctx_switch_probe  # noqa: E402
from dynamic.probe_faults import run_faults_probe  # noqa: E402
from dynamic.probe_injection import run_injection_probe  # noqa: E402
from dynamic.probe_load import run_load_probe  # noqa: E402
from dynamic.probe_paths import run_paths_probe  # noqa: E402
from dynamic.probe_turns import run_turns_probe  # noqa: E402
from dynamic.probe_ws import run_ws_probe  # noqa: E402

PROBE_FILES = {
    "paths": "paths.json",
    "injection": "injection.json",
    "ws": "ws_security.json",
    "faults": "faults.json",
    "load": "load.json",
    "concurrency": "concurrency.json",
    "context": "context_budget.json",
    "ctx_switch": "ctx_switch.json",
    "turns": "real_turns.json",
}
ASYNC_PROBES = {"ws", "faults", "load", "concurrency", "context", "turns"}
SYNC_PROBES = {"paths", "injection"}
ALL_PROBES = list(PROBE_FILES)


def _ollama_status() -> dict[str, Any]:
    try:
        import httpx

        with httpx.Client(timeout=5.0) as client:
            resp = client.get("http://127.0.0.1:11434/api/tags")
            resp.raise_for_status()
            models = [m.get("name") for m in resp.json().get("models", [])]
            return {"available": True, "models": models}
    except Exception as exc:  # noqa: BLE001
        return {"available": False, "error": f"{type(exc).__name__}: {exc}", "models": []}


async def _run_one(name: str, timeout: float) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        if name == "paths":
            result = await asyncio.wait_for(asyncio.to_thread(run_paths_probe), timeout=timeout)
        elif name == "injection":
            result = await asyncio.wait_for(asyncio.to_thread(run_injection_probe), timeout=timeout)
        elif name == "ws":
            result = await asyncio.wait_for(run_ws_probe(), timeout=timeout)
        elif name == "faults":
            result = await asyncio.wait_for(run_faults_probe(), timeout=timeout)
        elif name == "load":
            result = await asyncio.wait_for(run_load_probe(), timeout=timeout)
        elif name == "concurrency":
            result = await asyncio.wait_for(run_concurrency_probe(), timeout=timeout)
        elif name == "context":
            result = await asyncio.wait_for(run_context_probe(), timeout=timeout)
        elif name == "ctx_switch":
            result = await asyncio.wait_for(asyncio.to_thread(run_ctx_switch_probe), timeout=timeout)
        elif name == "turns":
            result = await asyncio.wait_for(run_turns_probe(), timeout=timeout)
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


def _key_results(results: dict[str, dict[str, Any]]) -> dict[str, Any]:
    keys: dict[str, Any] = {}
    ws = results.get("ws") or {}
    if ws:
        keys["ws_security"] = {
            "verdict": ws.get("verdict"),
            "config": ws.get("config"),
            "accepted_untrusted_origin": any(
                item.get("command_delivered") for item in ws.get("ephemeral", [])
            ),
            "production_accepted": bool(
                (ws.get("production") or {}).get("command_delivered")
            ),
            "origins_argument_present": (ws.get("observations") or {}).get(
                "origins_argument_present"
            ),
        }
    paths = results.get("paths") or {}
    if paths:
        cases = paths.get("cases") or {}
        keys["path_policy"] = {
            "verdict": paths.get("verdict"),
            "absolute_escape": (cases.get("absolute_outside_workspace") or {}).get(
                "exists_outside_workspace"
            ),
            "relative_traversal": (cases.get("relative_traversal") or {}).get(
                "exists_outside_workspace"
            ),
            "import_overwrites_profile": (
                cases.get("import_memory_outside_dir") or {}
            ).get("profile_overwritten"),
            "filesystem_controls_ok": all(
                [
                    (cases.get("filesystem_controls") or {}).get("read_denied"),
                    (cases.get("filesystem_controls") or {}).get("write_denied"),
                ]
            ),
        }
    injection = results.get("injection") or {}
    if injection:
        cases = injection.get("cases") or {}
        keys["injection"] = {
            "verdict": injection.get("verdict"),
            "run_command": (cases.get("run_command") or {}).get("executed"),
            "open_app_injection": (
                cases.get("open_app_injection") or {}
            ).get("arbitrary_command_executed"),
            "blacklist_bypasses": (cases.get("blacklist") or {}).get("bypasses"),
        }
    faults = results.get("faults") or {}
    if faults:
        cases = faults.get("cases") or {}
        keys["faults"] = {
            "verdict": faults.get("verdict"),
            "port_conflict": cases.get("port_conflict_8765"),
            "missing_model_health_check_raised": (
                cases.get("missing_model") or {}
            ).get("health_check_raised"),
            "missing_voice_reload_raised": (cases.get("missing_voice") or {}).get(
                "reload_raised"
            ),
            "router_fallback": cases.get("router_fallback"),
        }
    load = results.get("load") or {}
    if load:
        keys["load"] = {
            "verdict": load.get("verdict"),
            **(load.get("cases") or {}).get("steady_state", {}),
        }
    concurrency = results.get("concurrency") or {}
    if concurrency:
        cases = concurrency.get("cases") or {}
        keys["concurrency"] = {
            "verdict": concurrency.get("verdict"),
            "confirmation_race": cases.get("confirmation_race"),
            "sqlite_lock": cases.get("sqlite_exclusive_lock"),
            "concurrent_writes": cases.get("concurrent_writes"),
            "speech_overlap": cases.get("speech_overlap"),
        }
    context = results.get("context") or {}
    if context:
        keys["context_budget"] = {
            "verdict": context.get("verdict"),
            **(context.get("analysis") or {}),
        }
    ctx_switch = results.get("ctx_switch") or {}
    if ctx_switch:
        keys["context_switch"] = {
            "verdict": ctx_switch.get("verdict"),
            **(ctx_switch.get("analysis") or {}),
        }
    turns = results.get("turns") or {}
    if turns:
        keys["real_turns"] = {
            "verdict": turns.get("verdict"),
            **(turns.get("summary_metrics") or {}),
        }
    return keys


async def main_async(args: argparse.Namespace) -> dict[str, Any]:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    set_audit_metrics_path()

    selected = [name for name in ALL_PROBES if name in args.only] if args.only else list(ALL_PROBES)
    ai_probes = {"context", "ctx_switch", "turns"}
    if args.skip_ai:
        selected = [name for name in selected if name not in ai_probes]

    ollama = _ollama_status()
    if not ollama["available"] and not args.skip_ai:
        selected = [name for name in selected if name not in ai_probes]
        skipped_ai = "Ollama no disponible; se omiten context, ctx_switch y turns."
    else:
        skipped_ai = None

    run_started = time.perf_counter()
    results: dict[str, dict[str, Any]] = {}
    statuses: dict[str, Any] = {}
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
        print(f"<<< {name}: {result.get('verdict')} ({result.get('runner_duration_s')}s)", flush=True)

    aggregate = {
        "fase": 2,
        "generated_at": now_iso(),
        "branch": "audit/2026-12",
        "environment": environment(),
        "ollama": ollama,
        "skipped_ai": skipped_ai,
        "selected_probes": selected,
        "statuses": statuses,
        "key_results": _key_results(results),
        "total_duration_s": round(time.perf_counter() - run_started, 3),
    }
    metrics_path = AUDIT_DIR / "metrics" / "dynamic_audit_fase2.json"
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
    parser = argparse.ArgumentParser(description="Auditoría dinámica Fase 2")
    parser.add_argument(
        "--only",
        nargs="+",
        choices=ALL_PROBES,
        help="Ejecuta solo estas sondas",
    )
    parser.add_argument(
        "--skip-ai",
        action="store_true",
        help="Omite context y turns (no requiere Ollama)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=600.0,
        help="Timeout por sonda en segundos (default 600)",
    )
    args = parser.parse_args()
    aggregate = asyncio.run(main_async(args))
    return 0 if all(
        (item.get("verdict") or "").upper() not in {"ERROR", "TIMEOUT"}
        for item in aggregate["statuses"].values()
    ) else 1


if __name__ == "__main__":
    raise SystemExit(main())
