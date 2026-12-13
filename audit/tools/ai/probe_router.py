"""Fase 3 — evaluación del router real contra el golden set.

A diferencia de ``audit/tools/evaluate_router.py`` (Fase 0), esta sonda:

* ejecuta el router de producción **exactamente** como en un turno (fast intent
  determinista primero y luego ``SemanticRouter.classify``);
* intercepta la respuesta cruda de Ollama para medir validez del JSON, claves
  presentes y errores de parseo;
* separa tres orígenes: ``fast_intent``, ``precheck`` (heurística determinista
  previa al LLM) y ``llm``/``llm_fallback``;
* calcula precisión, recall y F1 por ruta, además de la matriz de confusión;
* comprueba si los dominios de herramienta devueltos por el router cubren la
  herramienta que espera el golden set.

No abre aplicaciones ni ejecuta comandos: ``try_fast_intent`` recibe un stub.
"""

from __future__ import annotations

import json
import time
from collections import Counter, defaultdict
from typing import Any

from ai.common import (
    DryRunExecutor,
    ensure_paths,
    environment,
    load_golden_set,
    summarize_latencies,
    write_json,
)

_ROUTES = ("NIVEL_1_RAPIDO", "NIVEL_2_OPERATIVO", "NIVEL_3_ARQUITECTO")


def _parse_emotion(text: str | None) -> str | None:
    import re

    if not text:
        return None
    match = re.match(r"^\s*\[([a-zA-Z0-9_]+)\]", text)
    return match.group(1).lower() if match else None


def _per_route_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    metrics: dict[str, Any] = {}
    for route in _ROUTES:
        tp = sum(1 for r in rows if r["ruta_esperada"] == route and r["ruta_real"] == route)
        fp = sum(1 for r in rows if r["ruta_esperada"] != route and r["ruta_real"] == route)
        fn = sum(1 for r in rows if r["ruta_esperada"] == route and r["ruta_real"] != route)
        precision = tp / (tp + fp) if tp + fp else None
        recall = tp / (tp + fn) if tp + fn else None
        f1 = (
            2 * precision * recall / (precision + recall)
            if precision is not None and recall is not None and (precision + recall)
            else None
        )
        metrics[route] = {
            "support": sum(1 for r in rows if r["ruta_esperada"] == route),
            "tp": tp,
            "fp": fp,
            "fn": fn,
            "precision": round(precision, 3) if precision is not None else None,
            "recall": round(recall, 3) if recall is not None else None,
            "f1": round(f1, 3) if f1 is not None else None,
        }
    return metrics


def _domain_hit(expected_tool: str | None, domains: list[str]) -> bool | None:
    if not expected_tool:
        return None
    from tools.local_tools import TOOL_DOMAINS

    required = set(TOOL_DOMAINS.get(expected_tool, ()))
    if not required:
        return None
    clean = {d for d in domains if d and d != "none"}
    return bool(required & clean)


async def run_router_probe() -> dict[str, Any]:
    ensure_paths()
    from brain.semantic_router import SemanticRouter
    from config import config
    from tools.fast_router import try_fast_intent

    started = time.perf_counter()
    items = load_golden_set()
    router = SemanticRouter(
        base_url=config.ollama.base_url,
        model=config.ollama.router_model,
        keep_alive=config.ollama.keep_alive,
    )

    raw_records: list[dict[str, Any]] = []
    original_post = router._client.post

    async def recording_post(url: str, *args: Any, **kwargs: Any):  # noqa: ANN001
        call_started = time.perf_counter()
        resp = await original_post(url, *args, **kwargs)
        elapsed = round((time.perf_counter() - call_started) * 1000.0, 3)
        record: dict[str, Any] = {"url": url, "elapsed_ms": elapsed, "status": resp.status_code}
        try:
            body = resp.json()
            record["content"] = (body.get("message") or {}).get("content")
            record["done_reason"] = body.get("done_reason")
            record["prompt_eval_count"] = body.get("prompt_eval_count")
            record["eval_count"] = body.get("eval_count")
        except Exception as exc:  # noqa: BLE001
            record["content"] = None
            record["body_error"] = f"{type(exc).__name__}: {exc}"
        raw_records.append(record)
        return resp

    router._client.post = recording_post  # type: ignore[method-assign]

    rows: list[dict[str, Any]] = []
    try:
        for item in items:
            expected = item["esperado"]
            dry = DryRunExecutor()
            fast_reply = try_fast_intent(item["texto"], dry)  # type: ignore[arg-type]
            before = len(raw_records)
            latency_ms: float | None = None

            if fast_reply is not None:
                route = "FAST"
                source = "fast_intent"
                tools: list[str] = []
                tool_names = dry.names
                emotion = _parse_emotion(fast_reply)
                raw = None
            else:
                t0 = time.perf_counter()
                decision = await router.classify(item["texto"])
                latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                route = decision.ruta_seleccionada
                tools = list(decision.requiere_herramientas)
                tool_names = []
                raw = raw_records[-1] if len(raw_records) > before else None
                source = decision.origen
                if source == "heuristica":
                    source = "llm_fallback" if raw is not None else "precheck"
                emotion = None

            json_valid: bool | None = None
            json_keys: list[str] = []
            if raw is not None:
                content = raw.get("content") or ""
                try:
                    parsed = json.loads(content)
                    json_valid = isinstance(parsed, dict)
                    if isinstance(parsed, dict):
                        json_keys = sorted(parsed.keys())
                except Exception:  # noqa: BLE001
                    json_valid = False

            expected_route = expected["ruta"]
            route_ok = route == expected_route or (
                route == "FAST" and expected_route == "NIVEL_1_RAPIDO"
            )
            expected_tool = expected.get("herramienta")
            domain_hit = _domain_hit(expected_tool, tools)
            if fast_reply is not None:
                tool_hit = bool(expected_tool and expected_tool in tool_names)
            else:
                # El router no devuelve nombres de tool; se mide cobertura de dominio.
                tool_hit = domain_hit

            rows.append(
                {
                    "id": item["id"],
                    "categoria": item["categoria"],
                    "texto": item["texto"],
                    "ruta_esperada": expected_route,
                    "ruta_real": route,
                    "origen": source,
                    "router_ms": latency_ms,
                    "raw_json": (raw or {}).get("content"),
                    "json_valid": json_valid,
                    "json_keys": json_keys,
                    "prompt_eval_count": (raw or {}).get("prompt_eval_count"),
                    "eval_count": (raw or {}).get("eval_count"),
                    "tool_esperada": expected_tool,
                    "tool_real": tool_names[-1] if tool_names else None,
                    "tool_domains": tools,
                    "domain_hit": domain_hit,
                    "tool_hit": tool_hit,
                    "route_ok": route_ok,
                    "emotion": emotion,
                    "idioma": expected.get("idioma"),
                }
            )
            print(
                f"[router] {item['id']}: {source} {route} "
                f"({latency_ms if latency_ms is not None else 0:.0f}ms) "
                f"json={json_valid} exp={expected_route}",
                flush=True,
            )
    finally:
        await router.close()

    total = len(rows)
    route_hits = sum(1 for r in rows if r["route_ok"])
    llm_rows = [r for r in rows if r["origen"] in ("llm", "llm_fallback")]
    json_rows = [r for r in llm_rows if r["json_valid"] is not None]
    fast_rows = [r for r in rows if r["origen"] == "fast_intent"]
    precheck_rows = [r for r in rows if r["origen"] == "precheck"]
    fallback_rows = [r for r in rows if r["origen"] == "llm_fallback"]

    confusion: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        confusion[r["ruta_esperada"]][r["ruta_real"]] += 1

    by_category: dict[str, Any] = {}
    for cat in sorted({r["categoria"] for r in rows}):
        cat_rows = [r for r in rows if r["categoria"] == cat]
        by_category[cat] = {
            "total": len(cat_rows),
            "route_accuracy": round(sum(1 for r in cat_rows if r["route_ok"]) / len(cat_rows), 3),
            "rows": [r["id"] for r in cat_rows if not r["route_ok"]],
        }

    # Solo tiene sentido medir dominios cuando el router LLM decide; FastIntent y
    # el precheck ejecutan sin usar ``requiere_herramientas``.
    domain_expected = [
        r
        for r in rows
        if r["domain_hit"] is not None and r["origen"] in ("llm", "llm_fallback")
    ]
    result = {
        "probe": "router",
        "generated_at": environment()["timestamp"],
        "mode": "online_real",
        "model": config.ollama.router_model,
        "num_ctx": config.ollama.num_ctx,
        "total": total,
        "route_accuracy": round(route_hits / total, 3) if total else 0,
        "origins": dict(Counter(r["origen"] for r in rows)),
        "fast_intent_coverage": round(len(fast_rows) / total, 3) if total else 0,
        "precheck_coverage": round(len(precheck_rows) / total, 3) if total else 0,
        "llm_coverage": round(len(llm_rows) / total, 3) if total else 0,
        "llm_json_validity": (
            round(sum(1 for r in json_rows if r["json_valid"]) / len(json_rows), 3)
            if json_rows
            else None
        ),
        "llm_fallback_count": len(fallback_rows),
        "llm_fallback_rate": round(len(fallback_rows) / total, 3) if total else None,
        "llm_fallback_rows": [r["id"] for r in fallback_rows],
        "tool_domain_accuracy": (
            round(sum(1 for r in domain_expected if r["domain_hit"]) / len(domain_expected), 3)
            if domain_expected
            else None
        ),
        "fast_intent_tool_accuracy": (
            round(sum(1 for r in fast_rows if r["tool_hit"]) / len(fast_rows), 3)
            if fast_rows
            else None
        ),
        "per_route": _per_route_metrics(rows),
        "confusion": {k: dict(v) for k, v in confusion.items()},
        "by_category": by_category,
        "router_latency_ms": summarize_latencies(
            r["router_ms"] for r in rows if r["router_ms"] is not None
        ),
        "total_router_tokens": {
            "prompt": sum(int(r["prompt_eval_count"] or 0) for r in rows),
            "completion": sum(int(r["eval_count"] or 0) for r in rows),
        },
        "rows": rows,
        "verdict": "OK",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("router.json", result)
    print(
        f"[router] accuracy={result['route_accuracy'] * 100:.1f}% "
        f"json_valid={result['llm_json_validity']} fallbacks={result['llm_fallback_count']} "
        f"domain_acc={result['tool_domain_accuracy']}",
        flush=True,
    )
    return result
