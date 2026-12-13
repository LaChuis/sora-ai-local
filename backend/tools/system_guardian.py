"""Superpoder DevSecOps + Ventana Activa + Modo Gaming automático (Fase 4)."""

from __future__ import annotations

import asyncio
import ctypes
import logging
import os
import subprocess
import time
from collections.abc import Awaitable, Callable

import psutil
from brain.vram_manager import unload_all_models, unload_models

logger = logging.getLogger(__name__)

IDE_PROCESSES = {"code.exe", "cursor.exe", "pycharm64.exe", "devenv.exe", "windsurf.exe"}
GAME_PROCESSES = {
    "valorant-win64-shipping.exe",
    "cs2.exe",
    "fortniteclient-win64-shipping.exe",
    "league of legends.exe",
    "genshinimpact.exe",
    "eldenring.exe",
    "cyberpunk2077.exe",
    "gta5.exe",
    "javaw.exe",
    "robloxplayerbeta.exe",
    "overwatch.exe",
    "apex_legends.exe",
}


def get_foreground_process_info() -> tuple[str, str]:
    """Obtiene (nombre_proceso, titulo_ventana) de la ventana en primer plano en Windows."""
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return "", ""

        length = user32.GetWindowTextLengthW(hwnd)
        title_buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, title_buf, length + 1)

        pid = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        proc_name = psutil.Process(pid.value).name().lower() if pid.value else ""
        return proc_name, title_buf.value
    except Exception:
        return "", ""


def parse_nvidia_smi_output(output: str) -> tuple[float, float] | None:
    """Interpreta ``memory.used, memory.total`` (MiB) de ``nvidia-smi`` (P1-11)."""
    line = (output or "").strip().splitlines()[0] if (output or "").strip() else ""
    parts = [p.strip() for p in line.split(",") if p.strip()]
    if len(parts) < 2:
        return None
    try:
        used, total = float(parts[0]), float(parts[1])
    except ValueError:
        return None
    if total <= 0 or used < 0:
        return None
    return used, total


def query_gpu_vram() -> tuple[float, float] | None:
    """Devuelve (usado_mb, total_mb) de la GPU NVIDIA o ``None`` si no hay.

    No bloquea más de 2 s y nunca lanza excepción: en equipos sin NVIDIA o con
    drivers ausentes devuelve ``None`` y el guardián sigue con RAM/CPU.
    """
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=2,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    return parse_nvidia_smi_output(proc.stdout)


def inspect_system_and_ports() -> str:
    """Devuelve resumen de RAM, CPU, top procesos, puertos locales y Docker si está activo."""
    mem = psutil.virtual_memory()
    cpu = psutil.cpu_percent(interval=0.2)

    top_procs = sorted(
        psutil.process_iter(["name", "memory_percent"]),
        key=lambda p: p.info.get("memory_percent") or 0.0,
        reverse=True,
    )[:5]
    procs_str = ", ".join(
        f"{p.info['name']} ({(p.info['memory_percent'] or 0):.1f}%)" for p in top_procs if p.info.get("name")
    )

    ports: list[int] = []
    try:
        for conn in psutil.net_connections(kind="inet"):
            if conn.status == "LISTEN" and conn.laddr:
                ports.append(conn.laddr.port)
    except (psutil.AccessDenied, RuntimeError, OSError):
        pass
    ports_unique = sorted(set(ports))[:12]

    docker_info = "Docker no detectado"
    try:
        proc = subprocess.run(
            ["docker", "ps", "--format", "{{.Names}}:{{.Status}}"],
            capture_output=True,
            text=True,
            timeout=3,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode == 0:
            docker_info = proc.stdout.strip() or "Sin contenedores activos"
    except Exception:
        pass

    fg_proc, fg_title = get_foreground_process_info()
    return (
        f"RAM usada: {mem.percent:.1f}% ({mem.used / (1024**3):.1f}/{mem.total / (1024**3):.1f} GB). "
        f"CPU: {cpu:.1f}%. Procesos top: {procs_str}. "
        f"Puertos abiertos: {ports_unique or 'sin acceso/ninguno'}. "
        f"Docker: {docker_info}. Ventana activa: {fg_proc} ({fg_title})."
    )


class SystemGuardian:
    """Monitorea RAM >85%, IDE activo y juegos en primer plano en segundo plano."""

    def __init__(
        self,
        ollama_base_url: str,
        on_gaming_change: Callable[[bool], Awaitable[None]],
        on_ram_alert: Callable[[float], Awaitable[None]],
        ram_threshold: float = 85.0,
        poll_interval: float = 15.0,
        extra_ides: tuple[str, ...] = (),
        extra_games: tuple[str, ...] = (),
        vram_threshold: float = 92.0,
        vram_models: tuple[str, ...] = (),
        on_vram_alert: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        self.ollama_base_url = ollama_base_url
        self.on_gaming_change = on_gaming_change
        self.on_ram_alert = on_ram_alert
        self.ram_threshold = ram_threshold
        self.poll_interval = poll_interval
        self.ide_processes = IDE_PROCESSES | {p.lower() for p in extra_ides if p}
        self.game_processes = GAME_PROCESSES | {p.lower() for p in extra_games if p}
        self.vram_threshold = vram_threshold
        self.vram_models = tuple(m for m in vram_models if m)
        self.on_vram_alert = on_vram_alert
        self.gaming_active = False
        self.active_ide = ""
        self._last_ram_alert = 0.0
        self._last_vram_alert = 0.0

    async def monitor_loop(self) -> None:
        while True:
            try:
                mem_percent = psutil.virtual_memory().percent
                now = time.monotonic()
                if mem_percent >= self.ram_threshold and now - self._last_ram_alert > 120.0:
                    self._last_ram_alert = now
                    await self.on_ram_alert(mem_percent)

                # P1-11: con 6 GB de VRAM, cargar visión 7b + chat 3b desborda.
                # Se liberan modelos pesados de forma selectiva y se avisa una
                # sola vez cada 2 minutos para no saturar el panel.
                vram = query_gpu_vram()
                if vram is not None:
                    used_mb, total_mb = vram
                    vram_percent = used_mb / total_mb * 100.0
                    if (
                        vram_percent >= self.vram_threshold
                        and now - self._last_vram_alert > 120.0
                    ):
                        self._last_vram_alert = now
                        if self.vram_models:
                            freed = await unload_models(
                                self.ollama_base_url, self.vram_models
                            )
                            logger.warning(
                                "VRAM al %.0f%% (%.0f/%.0f MB); modelos descargados: %s",
                                vram_percent,
                                used_mb,
                                total_mb,
                                ", ".join(freed) or "ninguno",
                            )
                        if self.on_vram_alert is not None:
                            await self.on_vram_alert(vram_percent)

                fg_proc, _ = get_foreground_process_info()
                self.active_ide = fg_proc if fg_proc in IDE_PROCESSES else ""

                # Comprobación de ventana activa en primer plano (<0.01ms con GetForegroundWindow, 0% CPU)
                is_game = fg_proc in GAME_PROCESSES

                if is_game != self.gaming_active:
                    self.gaming_active = is_game
                    if is_game:
                        await unload_all_models(self.ollama_base_url)
                    await self.on_gaming_change(is_game)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Error en SystemGuardian: %s", exc)

            await asyncio.sleep(self.poll_interval)

