"""Fase 0 — instantánea del sistema para la línea base.

Captura hardware, RAM, VRAM, procesos relevantes (Ollama, Electron, Piper) y puertos
en escucha. No requiere que Sora esté arrancada: sirve como referencia de reposo y,
ejecutado durante una sesión, para estimar el pico de VRAM/RAM.

Salida: audit/metrics/system_baseline.json

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\system_snapshot.py
"""

from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import psutil

ROOT = Path(__file__).resolve().parents[2]
OUT_FILE = ROOT / "audit" / "metrics" / "system_baseline.json"
RELEVANT = ("ollama", "electron", "python", "piper", "node")


def nvidia() -> dict:
    exe = shutil.which("nvidia-smi")
    if not exe:
        return {"available": False}
    try:
        out = subprocess.run(
            [
                exe,
                "--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError) as exc:
        return {"available": False, "error": str(exc)}
    rows = []
    for line in out.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 5:
            rows.append(
                {
                    "name": parts[0],
                    "vram_total_mb": int(float(parts[1])),
                    "vram_used_mb": int(float(parts[2])),
                    "vram_free_mb": int(float(parts[3])),
                    "gpu_util_pct": int(float(parts[4])),
                }
            )
    return {"available": True, "gpus": rows}


def listening_ports() -> list[int]:
    ports = set()
    try:
        for conn in psutil.net_connections(kind="inet"):
            if conn.status == psutil.CONN_LISTEN and conn.laddr:
                ports.add(conn.laddr.port)
    except (psutil.AccessDenied, OSError):
        pass
    return sorted(ports)


def processes() -> list[dict]:
    result = []
    for proc in psutil.process_iter(["pid", "name", "memory_info", "cpu_percent"]):
        try:
            name = (proc.info.get("name") or "").lower()
            if not any(key in name for key in RELEVANT):
                continue
            mem = proc.info.get("memory_info")
            result.append(
                {
                    "pid": proc.info["pid"],
                    "name": proc.info.get("name"),
                    "rss_mb": round(mem.rss / 1024 / 1024, 1) if mem else None,
                }
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return sorted(result, key=lambda p: p.get("rss_mb") or 0, reverse=True)


def main() -> int:
    vm = psutil.virtual_memory()
    data = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "host": {
            "cpu_count": psutil.cpu_count(logical=True),
            "ram_total_gb": round(vm.total / 1024**3, 2),
            "ram_used_gb": round(vm.used / 1024**3, 2),
            "ram_pct": vm.percent,
        },
        "gpu": nvidia(),
        "listening_ports": listening_ports(),
        "processes": processes(),
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    print("== FASE 0 · INSTANTÁNEA DEL SISTEMA ==")
    print(f"RAM: {data['host']['ram_used_gb']} / {data['host']['ram_total_gb']} GB ({data['host']['ram_pct']}%)")
    gpu = data["gpu"]
    if gpu.get("available"):
        for g in gpu["gpus"]:
            print(
                f"GPU: {g['name']} | VRAM {g['vram_used_mb']} / {g['vram_total_mb']} MiB "
                f"({g['vram_used_mb'] / max(1, g['vram_total_mb']) * 100:.0f}%) | util {g['gpu_util_pct']}%"
            )
    else:
        print("GPU: nvidia-smi no disponible")
    print(f"Procesos relevantes: {len(data['processes'])}")
    for p in data["processes"][:8]:
        print(f"  {p['pid']:>6}  {p['name']:<30} {p['rss_mb']} MB")
    print(f"Puertos en escucha: {data['listening_ports']}")
    print(f"\nJSON escrito en: {OUT_FILE.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
