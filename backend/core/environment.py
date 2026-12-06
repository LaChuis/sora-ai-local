"""Detección automática de hardware y software del equipo para adaptar Sora sin configuración manual."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import psutil

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HardwareProfile:
    ram_gb: float
    cpu_cores: int
    gpu_name: str
    vram_mb: int
    tier: str  # "eco", "medio", "alto"
    recommended_ollama_model: str
    recommended_vision_model: str
    recommended_num_ctx: int
    recommended_stt_model: str
    recommended_stt_device: str


def detect_gpu_vram_mb() -> tuple[str, int]:
    """Consulta GPU NVIDIA mediante nvidia-smi o CTranslate2 sin fallar si no hay GPU."""
    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi:
        try:
            proc = subprocess.run(
                [nvidia_smi, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=3,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                first_line = proc.stdout.strip().splitlines()[0]
                parts = [p.strip() for p in first_line.split(",")]
                if len(parts) >= 2:
                    return parts[0], int(float(parts[1]))
        except Exception:  # noqa: BLE001
            pass
    return "", 0


def detect_hardware_profile() -> HardwareProfile:
    """Detecta RAM, CPU y VRAM para recomendar modelos y parámetros óptimos."""
    ram_gb = round(psutil.virtual_memory().total / (1024**3), 1)
    cpu_cores = os.cpu_count() or 4
    gpu_name, vram_mb = detect_gpu_vram_mb()

    if vram_mb >= 7500:
        return HardwareProfile(
            ram_gb=ram_gb,
            cpu_cores=cpu_cores,
            gpu_name=gpu_name,
            vram_mb=vram_mb,
            tier="alto",
            recommended_ollama_model="qwen2.5:7b",
            recommended_vision_model="qwen2.5-vl:7b",
            recommended_num_ctx=4096,
            recommended_stt_model="small",
            recommended_stt_device="cuda",
        )
    if vram_mb >= 3800:
        return HardwareProfile(
            ram_gb=ram_gb,
            cpu_cores=cpu_cores,
            gpu_name=gpu_name,
            vram_mb=vram_mb,
            tier="medio",
            recommended_ollama_model="qwen2.5:3b",
            recommended_vision_model="qwen2.5-vl:7b",
            recommended_num_ctx=4096,
            recommended_stt_model="base",
            recommended_stt_device="cpu",
        )
    return HardwareProfile(
        ram_gb=ram_gb,
        cpu_cores=cpu_cores,
        gpu_name=gpu_name or "CPU / Integrada",
        vram_mb=vram_mb,
        tier="eco",
        recommended_ollama_model="qwen2.5:1.5b" if ram_gb < 10 else "qwen2.5:3b",
        recommended_vision_model="qwen2.5-vl:3b",
        recommended_num_ctx=2048,
        recommended_stt_model="tiny" if cpu_cores <= 4 else "base",
        recommended_stt_device="cpu",
    )


def detect_hardware_dict() -> dict[str, Any]:
    return asdict(detect_hardware_profile())


def detect_default_browser_alias() -> str:
    """Detecta el navegador predeterminado en Windows leyendo el registro (UserChoice)."""
    if os.name != "nt":
        return "chrome"
    try:
        import winreg

        key_path = r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as key:
            prog_id, _ = winreg.QueryValueEx(key, "ProgId")
        prog_lower = str(prog_id).lower()
        if "operagx" in prog_lower:
            return "opera gx"
        if "opera" in prog_lower:
            return "opera"
        if "chrome" in prog_lower:
            return "chrome"
        if "msedge" in prog_lower or "edge" in prog_lower:
            return "edge"
        if "brave" in prog_lower:
            return "brave"
        if "firefox" in prog_lower:
            return "firefox"
    except Exception:  # noqa: BLE001
        pass
    return "edge"


def find_first_installed_piper_voice(piper_dir: Path) -> str:
    """Devuelve el nombre base de la primera voz Piper disponible en disco."""
    if piper_dir.exists():
        onnx_files = sorted(piper_dir.glob("*.onnx"))
        for f in onnx_files:
            if "es_" in f.stem:
                return f.stem
        if onnx_files:
            return onnx_files[0].stem
    return "es_MX-claude-high"
