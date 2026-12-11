"""Utilidades compartidas por las sondas de IA de la Fase 3.

La Fase 3 mide el comportamiento del router, el tool calling, la memoria y los
prompts contra el modelo real de Ollama, pero **sin efectos secundarios**: las
herramientas se sustituyen por un ejecutor seco que solo registra la llamada y
nunca toca el escritorio, la web, el audio ni los datos reales del usuario.

Igual que en la Fase 2, este módulo no importa código de producción para poder
usarse antes de ajustar ``sys.path``.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

TOOLS_DIR = Path(__file__).resolve().parents[1]
AUDIT_DIR = TOOLS_DIR.parent
REPO_ROOT = AUDIT_DIR.parent
BACKEND_DIR = REPO_ROOT / "backend"
REPORT_DIR = AUDIT_DIR / "reports" / "fase3"
TMP_DIR = REPORT_DIR / "tmp"
GOLDEN_SET = AUDIT_DIR / "GOLDEN_SET.jsonl"


def ensure_paths() -> None:
    """Crea los directorios de evidencia y expone ``backend`` en sys.path."""
    for directory in (REPORT_DIR, TMP_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    backend = str(BACKEND_DIR)
    if backend not in sys.path:
        sys.path.insert(0, backend)
    metrics = REPORT_DIR / "turns.jsonl"
    os.environ.setdefault("SORA_METRICS_PATH", str(metrics))


def clean_dir(path: Path) -> Path:
    """Vacía un directorio de trabajo para que cada ejecución sea reproducible."""
    if path.exists():
        for child in sorted(path.rglob("*"), reverse=True):
            if child.is_file() or child.is_symlink():
                child.unlink(missing_ok=True)
            elif child.is_dir():
                child.rmdir()
    path.mkdir(parents=True, exist_ok=True)
    return path


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def write_json(name: str, payload: Any) -> Path:
    """Escribe una evidencia JSON estable (UTF-8, indentada)."""
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    target = REPORT_DIR / name
    target.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False, default=str) + "\n",
        encoding="utf-8",
    )
    return target


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def percentile(values: Iterable[float], q: float) -> float | None:
    clean = sorted(float(v) for v in values)
    if not clean:
        return None
    if len(clean) == 1:
        return round(clean[0], 3)
    index = (len(clean) - 1) * q
    low = int(index)
    high = min(low + 1, len(clean) - 1)
    weight = index - low
    return round(clean[low] * (1 - weight) + clean[high] * weight, 3)


def summarize_latencies(values: Iterable[float]) -> dict[str, Any]:
    clean = [float(v) for v in values]
    if not clean:
        return {"count": 0, "p50_ms": None, "p95_ms": None, "max_ms": None, "mean_ms": None}
    return {
        "count": len(clean),
        "p50_ms": percentile(clean, 0.50),
        "p95_ms": percentile(clean, 0.95),
        "max_ms": round(max(clean), 3),
        "mean_ms": round(statistics.fmean(clean), 3),
    }


def environment() -> dict[str, Any]:
    return {
        "timestamp": now_iso(),
        "platform": platform.platform(),
        "python": sys.version,
        "python_executable": sys.executable,
        "cwd": str(Path.cwd()),
        "repo_root": str(REPO_ROOT),
    }


def load_golden_set() -> list[dict[str, Any]]:
    items = [
        json.loads(line)
        for line in GOLDEN_SET.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    return items


def ollama_status() -> dict[str, Any]:
    try:
        import httpx

        with httpx.Client(timeout=5.0) as client:
            resp = client.get("http://127.0.0.1:11434/api/tags")
            resp.raise_for_status()
            models = [m.get("name") for m in resp.json().get("models", [])]
            return {"available": True, "models": models}
    except Exception as exc:  # noqa: BLE001
        return {"available": False, "error": f"{type(exc).__name__}: {exc}", "models": []}


class DryRunExecutor:
    """Ejecutor de herramientas inocuo: registra la llamada y no hace nada real.

    Se usa en lugar de ``LocalTools.execute_async`` para que las sondas puedan
    medir el tool calling del modelo sin abrir aplicaciones, escribir archivos,
    navegar ni ejecutar comandos.
    """

    def __init__(self, canned: dict[str, str] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.canned = canned or {}

    def __call__(self, name: str, arguments: dict[str, Any]) -> str:
        self.calls.append({"name": name, "arguments": arguments})
        if name in self.canned:
            return self.canned[name]
        rendered = json.dumps(arguments, ensure_ascii=False)
        return f"[audit-dry-run] {name} ejecutada con argumentos {rendered}. Resultado simulado correcto."

    def execute(self, name: str, arguments: dict[str, Any]) -> str:
        """Compatibilidad con ``try_fast_intent``, que llama ``tools.execute``."""
        return self(name, arguments)

    def reset(self) -> None:
        self.calls.clear()

    @property
    def names(self) -> list[str]:
        return [c["name"] for c in self.calls]
