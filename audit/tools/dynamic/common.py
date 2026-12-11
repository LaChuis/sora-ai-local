"""Utilidades compartidas por las sondas dinámicas de la Fase 2.

El módulo no importa código de producción para que pueda usarse como punto de
entrada antes de ajustar ``sys.path``. Las sondas importan ``backend`` de forma
perezosa después de llamar a :func:`ensure_paths`.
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
REPORT_DIR = AUDIT_DIR / "reports" / "fase2"
TMP_DIR = REPORT_DIR / "tmp"
PROFILE_DIR = REPORT_DIR / "profiles"


def ensure_paths() -> None:
    """Crea los directorios de evidencia y expone ``backend`` en sys.path."""
    for directory in (REPORT_DIR, TMP_DIR, PROFILE_DIR):
        directory.mkdir(parents=True, exist_ok=True)
    backend = str(BACKEND_DIR)
    if backend not in sys.path:
        sys.path.insert(0, backend)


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


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def environment() -> dict[str, Any]:
    """Datos mínimos del entorno para que la evidencia sea reproducible."""
    return {
        "timestamp": now_iso(),
        "platform": platform.platform(),
        "python": sys.version,
        "python_executable": sys.executable,
        "cwd": str(Path.cwd()),
        "repo_root": str(REPO_ROOT),
    }


def print_header(name: str) -> None:
    print(f"\n=== {name} ===", flush=True)


def print_result(name: str, result: dict[str, Any]) -> None:
    verdict = result.get("verdict")
    print(f"[{name}] verdict={verdict!r}", flush=True)
    for key in ("summary", "error", "duration_s"):
        if key in result:
            print(f"[{name}] {key}={result[key]!r}", flush=True)


def timeit() -> float:
    return time.perf_counter()


def elapsed_ms(start: float) -> float:
    return round((time.perf_counter() - start) * 1000.0, 3)


def set_audit_metrics_path() -> Path:
    """Fija la telemetría de la fase antes de importar ``core.telemetry``."""
    path = REPORT_DIR / "turns.jsonl"
    os.environ["SORA_METRICS_PATH"] = str(path)
    os.environ.setdefault("SORA_METRICS_ENABLED", "1")
    return path
