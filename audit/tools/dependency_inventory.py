"""Fase 0 — inventario de dependencias Python.

Genera audit/metrics/dependencies.json con:
  * versión de Python y del intérprete;
  * distribuciones instaladas (nombre, versión, dependencias declaradas);
  * requisitos de backend/requirements.txt y si están fijados o usan rango abierto;
  * duplicados sospechosos (p. ej. httpx y httpx2).

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\dependency_inventory.py
"""

from __future__ import annotations

import importlib.metadata as md
import json
import platform
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REQUIREMENTS = ROOT / "backend" / "requirements.txt"
OUT_FILE = ROOT / "audit" / "metrics" / "dependencies.json"


def normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def main() -> int:
    installed: dict[str, dict] = {}
    for dist in md.distributions():
        name = dist.metadata.get("Name")
        if not name:
            continue
        key = normalize(name)
        installed[key] = {
            "name": name,
            "version": dist.version,
            "requires": sorted(
                req.split(";")[0].strip()
                for req in (dist.requires or [])
                if req and "extra ==" not in req
            ),
        }

    requirements = []
    if REQUIREMENTS.exists():
        for raw in REQUIREMENTS.read_text(encoding="utf-8").splitlines():
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            match = re.match(r"^([A-Za-z0-9_.\-]+)\s*(.*)$", line)
            if not match:
                continue
            name, spec = match.group(1), match.group(2).strip()
            key = normalize(name)
            requirements.append(
                {
                    "name": name,
                    "spec": spec,
                    "pinned": spec.startswith("=="),
                    "installed": installed.get(key, {}).get("version"),
                }
            )

    suspicious_pairs = [
        pair
        for pair in (("httpx", "httpx2"), ("httpcore", "httpcore2"))
        if all(normalize(p) in installed for p in pair)
    ]

    data = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "python": {
            "version": sys.version,
            "implementation": platform.python_implementation(),
            "executable": sys.executable,
        },
        "installed_count": len(installed),
        "requirements": requirements,
        "requirements_pinned": sum(1 for r in requirements if r["pinned"]),
        "requirements_total": len(requirements),
        "suspicious_duplicate_pairs": suspicious_pairs,
        "installed": {k: v for k, v in sorted(installed.items())},
    }

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    print("== FASE 0 · INVENTARIO DE DEPENDENCIAS PYTHON ==")
    print(f"Python: {data['python']['version'].splitlines()[0]}")
    print(f"Distribuciones instaladas: {data['installed_count']}")
    print(
        f"requirements.txt: {data['requirements_pinned']}/{data['requirements_total']} "
        "fijados con == (el resto usa rangos abiertos)"
    )
    if suspicious_pairs:
        print(f"Posibles duplicados: {suspicious_pairs}")
    print(f"\nJSON escrito en: {OUT_FILE.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
