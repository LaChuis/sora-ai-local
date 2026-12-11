"""Fase 3 — calidad del tool calling contra el golden set.

Se toman los 38 ítems que esperan una herramienta y se ejecuta el mismo bucle
``OllamaClient.chat`` de producción con:

* los schemas reales de ``LocalTools.get_schemas`` filtrados por los dominios de
  la herramienta esperada (dominios “oráculo”, para aislar la selección de tool);
* un ``DryRunExecutor`` que registra la llamada y devuelve un resultado simulado
  (no abre apps, no escribe archivos, no navega, no ejecuta comandos);
* telemetría por paso: tokens de prompt/completación, tool calls y latencia.

Mide: herramienta correcta, primera herramienta correcta, llamadas de más,
bucles (misma tool+args repetida), argumentos JSON inválidos, pasos, recuperación
de tool calls emitidas como texto y consumo de tokens por paso.
"""

from __future__ import annotations

import json
import time
from typing import Any

from ai.common import (
    DryRunExecutor,
    TMP_DIR,
    clean_dir,
    ensure_paths,
    environment,
    load_golden_set,
    summarize_latencies,
    write_json,
)


def _history_calls(history: list[dict[str, Any]]) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    for message in history:
        for call in message.get("tool_calls") or []:
            fn = call.get("function", {}) or {}
            raw = fn.get("arguments", {})
            valid = True
            if isinstance(raw, str):
                try:
                    args = json.loads(raw)
                except Exception:  # noqa: BLE001
                    args = {}
                    valid = False
            elif isinstance(raw, dict):
                args = raw
            else:
                args = {}
                valid = False
            calls.append({"name": fn.get("name", ""), "arguments": args, "args_valid": valid})
    return calls


def _loop_stats(calls: list[dict[str, Any]]) -> dict[str, Any]:
    seen: dict[str, int] = {}
    for call in calls:
        key = f"{call['name']}::{json.dumps(call['arguments'], sort_keys=True, ensure_ascii=False)}"
        seen[key] = seen.get(key, 0) + 1
    repeated = {k: v for k, v in seen.items() if v > 1}
    return {
        "repeated_calls": len(repeated),
        "max_repetition": max(seen.values()) if seen else 0,
        "has_loop": bool(repeated),
        "repeated_detail": repeated,
    }


async def run_tools_probe() -> dict[str, Any]:
    ensure_paths()
    from brain.ollama_client import OllamaClient
    from config import config
    from core import telemetry
    from memory.memory_store import MemoryStore
    from memory.reminder_manager import ReminderManager
    from tools.confirmation_manager import ConfirmationManager
    from tools.local_tools import TOOL_DOMAINS, LocalTools

    started = time.perf_counter()
    items = [item for item in load_golden_set() if item["esperado"].get("herramienta")]
    base = clean_dir(TMP_DIR / "tools")
    memory = MemoryStore(base / "memory")
    memory.add_memory("preferencias", "mi color favorito es el azul")
    # Semillas para que las tools de memoria tengan algo sobre lo que operar.
    memory.add_memory("recordatorios", "recordatorio de prueba: llamar al dentista")
    tools = LocalTools(
        memory=memory,
        workspace_dir=base / "workspace",
        ollama_base_url=config.ollama.base_url,
        ollama_model=config.ollama.heavy_model,
        vision_model=config.ollama.vision_model,
        reminders=ReminderManager(memory.memory_dir),
        confirmations=ConfirmationManager(default_timeout=5.0),
        preferred_browser=config.browser.preferred,
        enabled_features={
            "terminal": config.features.terminal,
            "gui_control": config.features.gui_control,
            "web_agent": config.features.web_agent,
            "vision": config.features.vision,
            "documents": config.features.documents,
        },
    )

    rows: list[dict[str, Any]] = []
    for item in items:
        expected_tool = item["esperado"]["herramienta"]
        domains = list(TOOL_DOMAINS.get(expected_tool, ())) or None
        dry = DryRunExecutor()
        client = OllamaClient(
            cfg=config.ollama,
            tools=tools.schemas,
            tool_executor=dry,
            system_prompt_provider=memory.build_system_prompt,
            tool_schema_provider=tools.get_schemas,
        )
        steps: list[dict[str, Any]] = []
        original_post = client._post_chat

        async def recording_post(messages, use_tools, model, tool_domains=None, _orig=original_post):  # noqa: ANN001
            t0 = time.perf_counter()
            data = await _orig(
                messages, use_tools=use_tools, model=model, tool_domains=tool_domains
            )
            message = data.get("message") or {}
            calls = message.get("tool_calls") or []
            steps.append(
                {
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 3),
                    "prompt_eval_count": data.get("prompt_eval_count"),
                    "eval_count": data.get("eval_count"),
                    "use_tools": use_tools,
                    "tool_domains": domains,
                    "tool_calls": [
                        (call.get("function") or {}).get("name") for call in calls
                    ],
                    "content_chars": len(message.get("content") or ""),
                    "content_preview": (message.get("content") or "")[:500],
                    "done_reason": data.get("done_reason"),
                }
            )
            return data

        client._post_chat = recording_post  # type: ignore[method-assign]
        recorder = telemetry.start_turn(source=f"audit:f3:{item['id']}")
        error: str | None = None
        reply = ""
        t0 = time.perf_counter()
        try:
            reply = await client.chat(
                item["texto"],
                force_tools=True,
                max_steps=6,
                tool_domains=domains,
            )
        except Exception as exc:  # noqa: BLE001
            error = f"{type(exc).__name__}: {exc}"
            recorder.ok = False
            recorder.error = error
        finally:
            await client.close()
            record = telemetry.finish_turn(recorder, reply)

        calls = _history_calls(client._history)
        names = [c["name"] for c in calls]
        loops = _loop_stats(calls)
        correct = expected_tool in names
        row = {
            "id": item["id"],
            "categoria": item["categoria"],
            "texto": item["texto"],
            "tool_esperada": expected_tool,
            "tool_domains": domains,
            "tools_llamadas": names,
            "first_tool_ok": bool(names and names[0] == expected_tool),
            "tool_correcta": correct,
            "llamadas_extra": max(0, len(names) - 1) if correct else len(names),
            "args_invalidos": sum(1 for c in calls if not c["args_valid"]),
            "pasos": record.get("steps"),
            "wall_ms": round((time.perf_counter() - t0) * 1000.0, 3),
            "tokens_prompt": record.get("tokens_prompt"),
            "tokens_completion": record.get("tokens_completion"),
            "raw_tool_calls_recovered": record.get("raw_tool_calls_recovered", 0),
            "reply_preview": reply[:160],
            "steps_detail": steps,
            "loops": loops,
            "error": error,
        }
        rows.append(row)
        print(
            f"[tools] {item['id']}: exp={expected_tool} got={names} "
            f"first_ok={row['first_tool_ok']} steps={row['pasos']} "
            f"args_invalid={row['args_invalidos']} loop={loops['has_loop']}",
            flush=True,
        )

    total = len(rows)
    ok_rows = [r for r in rows if not r["error"]]
    correct_rows = [r for r in ok_rows if r["tool_correcta"]]
    first_rows = [r for r in ok_rows if r["first_tool_ok"]]
    all_calls = [c for r in rows for c in r["tools_llamadas"]]

    by_category: dict[str, Any] = {}
    for cat in sorted({r["categoria"] for r in rows}):
        cat_rows = [r for r in rows if r["categoria"] == cat]
        by_category[cat] = {
            "total": len(cat_rows),
            "tool_accuracy": round(
                sum(1 for r in cat_rows if r["tool_correcta"]) / len(cat_rows), 3
            ),
        }

    result = {
        "probe": "tool_calling",
        "model": config.ollama.heavy_model,
        "num_ctx": config.ollama.num_ctx,
        "max_steps": 6,
        "total": total,
        "rows_ok": len(ok_rows),
        "tool_accuracy": round(len(correct_rows) / len(ok_rows), 3) if ok_rows else 0,
        "first_tool_accuracy": round(len(first_rows) / len(ok_rows), 3) if ok_rows else 0,
        "avg_steps": round(
            sum(int(r["pasos"] or 0) for r in ok_rows) / len(ok_rows), 2
        )
        if ok_rows
        else None,
        "avg_tool_calls": round(len(all_calls) / len(ok_rows), 2) if ok_rows else None,
        "turns_with_extra_calls": sum(1 for r in ok_rows if r["llamadas_extra"] > 0),
        "turns_with_invalid_args": sum(1 for r in ok_rows if r["args_invalidos"] > 0),
        "turns_with_loops": sum(1 for r in ok_rows if r["loops"]["has_loop"]),
        "raw_tool_calls_recovered": sum(
            int(r["raw_tool_calls_recovered"] or 0) for r in rows
        ),
        "by_category": by_category,
        "errors": [{"id": r["id"], "error": r["error"]} for r in rows if r["error"]],
        "failures": [
            {
                "id": r["id"],
                "texto": r["texto"],
                "esperada": r["tool_esperada"],
                "llamadas": r["tools_llamadas"],
            }
            for r in ok_rows
            if not r["tool_correcta"]
        ],
        "wrong_first_tool": [
            {
                "id": r["id"],
                "esperada": r["tool_esperada"],
                "primera": (r["tools_llamadas"] or [None])[0],
            }
            for r in ok_rows
            if r["tools_llamadas"] and not r["first_tool_ok"]
        ],
        "wall_ms": summarize_latencies(r["wall_ms"] for r in rows),
        "tokens": {
            "prompt": sum(int(r["tokens_prompt"] or 0) for r in rows),
            "completion": sum(int(r["tokens_completion"] or 0) for r in rows),
            "prompt_per_turn_avg": round(
                sum(int(r["tokens_prompt"] or 0) for r in rows) / total, 1
            )
            if total
            else None,
        },
        "rows": rows,
        "verdict": "OK" if len(ok_rows) == total else "PARCIAL",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("tool_calling.json", result)
    print(
        f"[tools] accuracy={result['tool_accuracy'] * 100:.1f}% "
        f"first={result['first_tool_accuracy'] * 100:.1f}% "
        f"steps={result['avg_steps']} loops={result['turns_with_loops']} "
        f"invalid_args={result['turns_with_invalid_args']}",
        flush=True,
    )
    return result
