"""Sonda P0-4: tokens reales del prompt (system + tools) frente a num_ctx.

Se hacen tres llamadas a Ollama con el prompt real de producción:
1. system + user sin tools, num_ctx=8192 (conteo de referencia del system);
2. system + user + los 28 schemas, num_ctx=8192 (conteo real completo);
3. el mismo prompt con num_ctx=4096 (comportamiento de producción).

La diferencia entre (2) y (3) evidencia truncación silenciosa.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import httpx

from dynamic.common import TMP_DIR, clean_dir, ensure_paths, environment, write_json


def _build_prompt(base: Path) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
    from config import config
    from memory.memory_store import MemoryStore
    from tools.local_tools import LocalTools

    memory = MemoryStore(base / "memory")
    tools = LocalTools(
        memory=memory,
        workspace_dir=base / "workspace",
        enabled_features={
            "terminal": config.features.terminal,
            "gui_control": config.features.gui_control,
            "web_agent": config.features.web_agent,
            "vision": config.features.vision,
            "documents": config.features.documents,
        },
    )
    system_prompt = memory.build_system_prompt(config.ollama.system_prompt)
    schemas = tools.schemas
    meta = {
        "system_chars": len(system_prompt),
        "tools_count": len(schemas),
        "tools_json_chars": len(json.dumps(schemas, ensure_ascii=False)),
        "configured_num_ctx": config.ollama.num_ctx,
        "model": config.ollama.model,
    }
    meta["estimated_tokens_chars4"] = round(
        (meta["system_chars"] + meta["tools_json_chars"]) / 4.0, 1
    )
    return system_prompt, schemas, meta


async def _ask(
    client: httpx.AsyncClient,
    model: str,
    keep_alive: str,
    system_prompt: str,
    tools: list[dict[str, Any]] | None,
    num_ctx: int,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": model,
        "stream": False,
        "keep_alive": keep_alive,
        "options": {"num_ctx": num_ctx, "num_predict": 1, "temperature": 0.0},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": "Responde solo: ok"},
        ],
    }
    if tools is not None:
        payload["tools"] = tools
    started = time.perf_counter()
    try:
        resp = await client.post("/api/chat", json=payload)
        elapsed = round((time.perf_counter() - started) * 1000.0, 3)
        body = resp.json()
        return {
            "status": resp.status_code,
            "elapsed_ms": elapsed,
            "prompt_eval_count": body.get("prompt_eval_count"),
            "eval_count": body.get("eval_count"),
            "total_duration_ns": body.get("total_duration"),
            "load_duration_ns": body.get("load_duration"),
            "done_reason": body.get("done_reason"),
            "message_chars": len((body.get("message") or {}).get("content") or ""),
            "error": body.get("error"),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "status": None,
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 3),
            "error": f"{type(exc).__name__}: {exc}",
        }


async def run_context_probe() -> dict[str, Any]:
    ensure_paths()
    from config import config

    started = time.perf_counter()
    base = clean_dir(TMP_DIR / "context")
    result: dict[str, Any] = {"probe": "context_budget", "tmp_dir": str(base)}
    try:
        system_prompt, schemas, meta = _build_prompt(base)
        async with httpx.AsyncClient(
            base_url=config.ollama.base_url,
            timeout=httpx.Timeout(240.0),
        ) as client:
            system_only = await _ask(
                client,
                config.ollama.model,
                config.ollama.keep_alive,
                system_prompt,
                None,
                8192,
            )
            with_tools_8192 = await _ask(
                client,
                config.ollama.model,
                config.ollama.keep_alive,
                system_prompt,
                schemas,
                8192,
            )
            with_tools_4096 = await _ask(
                client,
                config.ollama.model,
                config.ollama.keep_alive,
                system_prompt,
                schemas,
                4096,
            )

        true_tokens = with_tools_8192.get("prompt_eval_count")
        production_tokens = with_tools_4096.get("prompt_eval_count")
        over_budget = bool(true_tokens and true_tokens > config.ollama.num_ctx)
        truncated = bool(
            true_tokens
            and production_tokens is not None
            and production_tokens < true_tokens
        )
        result.update(
            {
                "meta": meta,
                "calls": {
                    "system_only_8192": system_only,
                    "with_tools_8192": with_tools_8192,
                    "with_tools_4096": with_tools_4096,
                },
                "analysis": {
                    "true_prompt_tokens": true_tokens,
                    "production_prompt_tokens": production_tokens,
                    "configured_num_ctx": config.ollama.num_ctx,
                    "over_budget": over_budget,
                    "over_budget_ratio": round(true_tokens / config.ollama.num_ctx, 3)
                    if true_tokens
                    else None,
                    "truncated_in_production": truncated,
                    "truncation_delta_tokens": (true_tokens - production_tokens)
                    if true_tokens and production_tokens is not None
                    else None,
                    "system_share_tokens": system_only.get("prompt_eval_count"),
                },
                "verdict": "DESBORDADO" if over_budget else "DENTRO",
                "summary": (
                    f"Prompt real={true_tokens} tokens vs num_ctx={config.ollama.num_ctx}; "
                    f"con 4096 Ollama reporta {production_tokens} "
                    f"(delta={None if not (true_tokens and production_tokens) else true_tokens - production_tokens})."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("context_budget.json", result)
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
        write_json("context_budget.json", result)
        return result
