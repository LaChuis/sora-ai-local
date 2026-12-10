"""Fase 0 — medición estática reproducible del presupuesto de contexto.

Calcula, sin arrancar la aplicación ni necesitar Ollama:
  * número de herramientas y coste (chars/tokens) de sus JSON Schemas;
  * coste del system prompt base y del system prompt construido;
  * coste por subconjunto de dominio (os_control, memory, documents, ...);
  * métricas de tamaño del repositorio (archivos, líneas de los monolitos).

Salida:
  audit/metrics/static_baseline.json   (datos crudos, versionables)
  resumen por consola (tabla markdown)

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\measure_static.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))

try:  # tokenizer de referencia; si falta, se usa la estimación chars/3.5
    import tiktoken

    _ENC = tiktoken.get_encoding("cl100k_base")
except Exception:  # noqa: BLE001
    _ENC = None

from config import config  # noqa: E402
from memory.memory_store import MemoryStore  # noqa: E402
from tools.local_tools import LocalTools, TOOL_DOMAINS  # noqa: E402

OUT_DIR = ROOT / "audit" / "metrics"
OUT_FILE = OUT_DIR / "static_baseline.json"


def count(text: str) -> dict[str, float]:
    chars = len(text)
    return {
        "chars": chars,
        "tokens_chars_3_5": round(chars / 3.5, 1),
        "tokens_cl100k": len(_ENC.encode(text)) if _ENC is not None else round(chars / 3.5, 1),
    }


def track(text: str, bucket: dict[str, float]) -> None:
    c = count(text)
    bucket["chars"] += c["chars"]
    bucket["tokens_chars_3_5"] += c["tokens_chars_3_5"]
    bucket["tokens_cl100k"] += c["tokens_cl100k"]


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="sora_audit_") as tmp:
        tmp_path = Path(tmp)
        memory = MemoryStore(tmp_path / "memory")
        tools = LocalTools(memory=memory, workspace_dir=tmp_path / "workspace")

        all_schemas = tools.get_schemas(None)
        names = [s["function"]["name"] for s in all_schemas]

        schema_total: dict[str, float] = {"chars": 0.0, "tokens_chars_3_5": 0.0, "tokens_cl100k": 0.0}
        schema_detail: dict[str, dict[str, float]] = {}
        for schema in all_schemas:
            blob = json.dumps(schema, ensure_ascii=False)
            info = count(blob)
            schema_detail[schema["function"]["name"]] = info
            track(blob, schema_total)

        domains = sorted({d for ds in TOOL_DOMAINS.values() for d in ds})
        by_domain: dict[str, dict[str, float]] = {}
        for domain in domains:
            subset = tools.get_schemas([domain])
            bucket: dict[str, float] = {"chars": 0.0, "tokens_chars_3_5": 0.0, "tokens_cl100k": 0.0}
            for schema in subset:
                track(json.dumps(schema, ensure_ascii=False), bucket)
            bucket["tools"] = len(subset)  # type: ignore[assignment]
            bucket["names"] = [s["function"]["name"] for s in subset]  # type: ignore[assignment]
            by_domain[domain] = bucket

        base_prompt = config.ollama.system_prompt
        built_prompt = memory.build_system_prompt(base_prompt, current_query="")

        # Sensibilidad al tamaño del contexto: cuántos recuerdos/perfil se inyectan hoy.
        profile = memory.load_profile()
        recent = memory.get_recent_memories(limit=15)

        monoliths = [
            "frontend-pet/vrm_animator.js",
            "frontend-pet/renderer.js",
            "frontend-pet/main.js",
            "frontend-pet/control.js",
            "frontend-pet/control.html",
            "backend/tools/local_tools.py",
            "backend/main.py",
            "backend/brain/ollama_client.py",
        ]
        file_metrics = {}
        for rel in monoliths:
            path = ROOT / rel
            if path.exists():
                text = path.read_text(encoding="utf-8", errors="replace")
                file_metrics[rel] = {
                    "lines": text.count("\n") + 1,
                    "bytes": path.stat().st_size,
                }

        # Estimación de tokens por turno con la configuración actual (peor caso).
        worst_case = {
            "system_built": count(built_prompt),
            "tools_all": schema_total,
            "history_6_messages_placeholder_600_tokens": 600,
            "output_estimate_400_tokens": 400,
        }

        result = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "config": {
                "num_ctx": config.ollama.num_ctx,
                "max_history_messages": config.ollama.max_history_messages,
                "model": config.ollama.model,
                "router_model": config.ollama.router_model,
            },
            "tools": {
                "count": len(all_schemas),
                "names": names,
                "total": schema_total,
                "detail": schema_detail,
                "by_domain": by_domain,
            },
            "system_prompt": {
                "base": count(base_prompt),
                "built_empty_profile": count(built_prompt),
                "profile_fields_present": len([v for v in profile.values() if v not in ("", [], None)]),
                "recent_memories_loaded": len(recent),
            },
            "worst_case_turn": worst_case,
            "files": file_metrics,
        }

        OUT_DIR.mkdir(parents=True, exist_ok=True)
        OUT_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print("== FASE 0 · MEDICIÓN ESTÁTICA ==")
    print(f"num_ctx={result['config']['num_ctx']}  historial_max={result['config']['max_history_messages']} mensajes")
    print(f"Herramientas: {result['tools']['count']}")
    print(
        "Schemas: {chars} chars | {a} tok(chars/3.5) | {b} tok(cl100k)".format(
            chars=result["tools"]["total"]["chars"],
            a=result["tools"]["total"]["tokens_chars_3_5"],
            b=result["tools"]["total"]["tokens_cl100k"],
        )
    )
    print(
        "System prompt base: {a} tok / construido: {b} tok (cl100k)".format(
            a=result["system_prompt"]["base"]["tokens_cl100k"],
            b=result["system_prompt"]["built_empty_profile"]["tokens_cl100k"],
        )
    )
    print("\nCoste por dominio (cl100k):")
    for domain, bucket in result["tools"]["by_domain"].items():
        print(
            f"  {domain:16s} tools={int(bucket['tools']):2d}  "
            f"{bucket['tokens_cl100k']:7.1f} tok"
        )
    print(f"\nJSON escrito en: {OUT_FILE.relative_to(ROOT)}")

    # Comprobación de la conclusión P0-4: tools + system > num_ctx
    system_tokens = result["system_prompt"]["built_empty_profile"]["tokens_cl100k"]
    tools_tokens = result["tools"]["total"]["tokens_cl100k"]
    reserved = system_tokens + tools_tokens
    print(
        f"\n[P0-4] tools + system = {reserved} tok cl100k "
        f"({reserved / result['config']['num_ctx'] * 100:.0f}% de num_ctx={result['config']['num_ctx']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
