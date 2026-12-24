"""Perfilador de solo lectura de VRAM, RAM y modelos activos de Ollama (KAN-1).

No descarga, carga ni modifica modelos: solo consulta el hardware y la API /api/ps.
La memoria libre reportada por el driver es el presupuesto real de VRAM; ya descuenta
el uso de Windows, navegador y otras aplicaciones abiertas.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import os
import re
import shutil
import ssl
import subprocess
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from enum import Enum
from typing import Any

import httpx
import psutil

logger = logging.getLogger(__name__)

_MB = 1024 * 1024
_REASON_MAX = 240
_UNSET = object()


class InvalidPayloadError(ValueError):
    """Estructura de herramienta externa inválida o incompleta."""


class DataState(str, Enum):
    """Estado explícito de una lectura; un error nunca se representa como cero."""

    AVAILABLE = "available"
    UNSUPPORTED = "unsupported"
    UNAVAILABLE = "unavailable"
    ERROR = "error"


class ComputeLocation(str, Enum):
    """Ubicación de cómputo conocida de un modelo activo de Ollama."""

    GPU = "gpu"
    CPU = "cpu"
    MIXED = "mixed"
    UNKNOWN = "unknown"


def _short(text: str, limit: int = _REASON_MAX) -> str:
    cleaned = " ".join(str(text).split())
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1] + "..."


def _dedupe(items: Sequence[str]) -> tuple[str, ...]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            result.append(item)
    return tuple(result)


@dataclass(frozen=True)
class GpuInfo:
    """Estado de una GPU individual reportada por su proveedor."""

    index: int
    name: str
    provider: str
    state: DataState
    total_mb: int | None = None
    used_mb: int | None = None
    free_mb: int | None = None
    utilization_percent: float | None = None
    reason: str = ""

    @property
    def budget_mb(self) -> int | None:
        """Presupuesto real actual: memoria libre reportada por el driver."""
        return self.free_mb if self.state == DataState.AVAILABLE else None


@dataclass(frozen=True)
class RamInfo:
    """Memoria RAM del sistema reportada por psutil."""

    state: DataState
    total_mb: int | None = None
    used_mb: int | None = None
    available_mb: int | None = None
    percent: float | None = None
    reason: str = ""


@dataclass(frozen=True)
class ActiveModelInfo:
    """Modelo cargado actualmente en Ollama según /api/ps."""

    name: str
    size_bytes: int | None = None
    size_vram_bytes: int | None = None
    location: ComputeLocation = ComputeLocation.UNKNOWN
    reason: str = ""
    processor: str = ""

    @property
    def size_mb(self) -> float | None:
        return None if self.size_bytes is None else round(self.size_bytes / _MB, 1)

    @property
    def size_vram_mb(self) -> float | None:
        return None if self.size_vram_bytes is None else round(self.size_vram_bytes / _MB, 1)

    @property
    def is_offloaded(self) -> bool:
        return self.location in (ComputeLocation.CPU, ComputeLocation.MIXED)


@dataclass(frozen=True)
class HardwareAlert:
    """Alerta clara derivada del perfilado, con marca temporal."""

    code: str
    severity: str
    message: str
    models: tuple[str, ...]
    timestamp: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "severity": self.severity,
            "message": self.message,
            "models": list(self.models),
            "timestamp": self.timestamp,
        }


@dataclass(frozen=True)
class HardwareSnapshot:
    """Fotografía inmutable del hardware y de los modelos activos."""

    timestamp: str
    provider: str
    gpu_state: DataState
    gpus: tuple[GpuInfo, ...]
    ram: RamInfo
    ollama_state: DataState
    active_models: tuple[ActiveModelInfo, ...]
    supports: tuple[str, ...] = ()
    reasons: tuple[str, ...] = ()

    @property
    def cpu_only(self) -> bool:
        """True cuando no hay ninguna GPU con lectura disponible (modo CPU-only/fallback)."""
        return not any(gpu.state == DataState.AVAILABLE for gpu in self.gpus)

    @property
    def free_vram_mb_summary(self) -> int | None:
        """Resumen de memoria libre de GPU disponibles; no es un bloque contiguo."""
        values = [
            gpu.free_mb
            for gpu in self.gpus
            if gpu.state == DataState.AVAILABLE and gpu.free_mb is not None
        ]
        return sum(values) if values else None

    @property
    def total_vram_mb_summary(self) -> int | None:
        values = [
            gpu.total_mb
            for gpu in self.gpus
            if gpu.state == DataState.AVAILABLE and gpu.total_mb is not None
        ]
        return sum(values) if values else None

    @property
    def used_vram_mb_summary(self) -> int | None:
        values = [
            gpu.used_mb
            for gpu in self.gpus
            if gpu.state == DataState.AVAILABLE and gpu.used_mb is not None
        ]
        return sum(values) if values else None

    @property
    def ram_usage_percent(self) -> float | None:
        return self.ram.percent

    @property
    def has_offloaded_models(self) -> bool:
        return any(model.is_offloaded for model in self.active_models)

    def relevant_signature(self) -> tuple[Any, ...]:
        """Firma sin timestamp para decidir si el snapshot cambió de forma relevante."""
        return (
            self.provider,
            self.gpu_state,
            tuple(
                (
                    gpu.index,
                    gpu.name,
                    gpu.provider,
                    gpu.state,
                    gpu.total_mb,
                    gpu.used_mb,
                    gpu.free_mb,
                    gpu.utilization_percent,
                    gpu.reason,
                )
                for gpu in self.gpus
            ),
            (
                self.ram.state,
                self.ram.total_mb,
                self.ram.used_mb,
                self.ram.available_mb,
                self.ram.percent,
                self.ram.reason,
            ),
            self.ollama_state,
            tuple(
                (
                    model.name,
                    model.size_bytes,
                    model.size_vram_bytes,
                    model.location.value,
                    model.processor,
                    model.reason,
                )
                for model in self.active_models
            ),
            self.supports,
            self.reasons,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "timestamp": self.timestamp,
            "provider": self.provider,
            "gpu_state": self.gpu_state.value,
            "gpus": [
                {
                    "index": gpu.index,
                    "name": gpu.name,
                    "provider": gpu.provider,
                    "state": gpu.state.value,
                    "total_mb": gpu.total_mb,
                    "used_mb": gpu.used_mb,
                    "free_mb": gpu.free_mb,
                    "budget_mb": gpu.budget_mb,
                    "utilization_percent": gpu.utilization_percent,
                    "reason": gpu.reason,
                }
                for gpu in self.gpus
            ],
            "ram": {
                "state": self.ram.state.value,
                "total_mb": self.ram.total_mb,
                "used_mb": self.ram.used_mb,
                "available_mb": self.ram.available_mb,
                "percent": self.ram.percent,
                "reason": self.ram.reason,
            },
            "ollama_state": self.ollama_state.value,
            "active_models": [
                {
                    "name": model.name,
                    "size_bytes": model.size_bytes,
                    "size_vram_bytes": model.size_vram_bytes,
                    "size_mb": model.size_mb,
                    "size_vram_mb": model.size_vram_mb,
                    "location": model.location.value,
                    "processor": model.processor,
                    "reason": model.reason,
                }
                for model in self.active_models
            ],
            "supports": list(self.supports),
            "reasons": list(self.reasons),
            "cpu_only": self.cpu_only,
            "free_vram_mb_summary": self.free_vram_mb_summary,
            "total_vram_mb_summary": self.total_vram_mb_summary,
            "used_vram_mb_summary": self.used_vram_mb_summary,
            "ram_usage_percent": self.ram_usage_percent,
            "has_offloaded_models": self.has_offloaded_models,
        }


@dataclass(frozen=True)
class GpuProbeResult:
    provider: str
    state: DataState
    gpus: tuple[GpuInfo, ...] = ()
    supports: tuple[str, ...] = ()
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class OllamaProbe:
    state: DataState
    models: tuple[ActiveModelInfo, ...] = ()
    reason: str = ""
    notes: tuple[str, ...] = ()


@dataclass(frozen=True)
class CommandResult:
    returncode: int | None
    stdout: str
    stderr: str
    error: str = ""
    timed_out: bool = False


def _run_command(
    args: Sequence[str],
    timeout: float,
    *,
    run: Callable[..., Any] = subprocess.run,
) -> CommandResult:
    """Ejecuta un proceso externo sin shell y sin ventana de consola en Windows."""
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "timeout": timeout,
        "shell": False,
        "check": False,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = run(list(args), **kwargs)
    except subprocess.TimeoutExpired:
        return CommandResult(
            None,
            "",
            "",
            f"tiempo de espera agotado ({timeout:.1f}s) ejecutando {args[0]}",
            timed_out=True,
        )
    except FileNotFoundError:
        return CommandResult(None, "", "", f"comando no encontrado: {args[0]}")
    except PermissionError:
        return CommandResult(None, "", "", f"permiso denegado al ejecutar {args[0]}")
    except OSError as exc:
        return CommandResult(None, "", "", f"no se pudo ejecutar {args[0]}: {exc}")

    stdout = proc.stdout or ""
    stderr = proc.stderr or ""
    if isinstance(stdout, bytes):
        stdout = stdout.decode("utf-8", errors="replace")
    if isinstance(stderr, bytes):
        stderr = stderr.decode("utf-8", errors="replace")
    error = ""
    if proc.returncode != 0:
        detail = stderr.strip() or stdout.strip() or f"código de salida {proc.returncode}"
        error = f"{args[0]} falló (código {proc.returncode}): {detail}"
    return CommandResult(proc.returncode, stdout, stderr, error)


def _parse_optional_number(value: str) -> tuple[float | None, str]:
    raw = value.strip()
    if not raw or raw.lower() in {"n/a", "[n/a]", "na", "[not supported]", "not supported"}:
        return None, "no reportado (N/A)"
    try:
        return float(raw), ""
    except ValueError:
        return None, f"valor no numérico: {raw!r}"


def _parse_optional_int(value: str) -> tuple[int | None, str]:
    number, reason = _parse_optional_number(value)
    if reason:
        return None, reason
    if number is None:
        return None, "no reportado (N/A)"
    return round(number), ""


def parse_nvidia_smi_output(output: str) -> tuple[GpuInfo, ...]:
    """Interpreta la salida CSV de nvidia-smi; preserva errores por GPU sin ocultarlos."""
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    gpus: list[GpuInfo] = []
    for row_index, line in enumerate(lines):
        parts = [part.strip() for part in line.split(",")]
        if len(parts) < 5:
            gpus.append(
                GpuInfo(
                    index=row_index,
                    name=parts[1] if len(parts) > 1 else "",
                    provider="nvidia",
                    state=DataState.ERROR,
                    reason=_short(f"salida incompleta de nvidia-smi: {line!r}"),
                )
            )
            continue

        raw_index, name, raw_total, raw_used, raw_free = parts[:5]
        raw_util = parts[5] if len(parts) > 5 else ""
        try:
            index = int(raw_index)
        except ValueError:
            index = row_index

        total, total_reason = _parse_optional_int(raw_total)
        used, used_reason = _parse_optional_int(raw_used)
        free, free_reason = _parse_optional_int(raw_free)
        utilization, _ = _parse_optional_number(raw_util)

        notes: list[str] = []
        if total is not None and total <= 0:
            total, total_reason = None, f"memoria total inválida ({total})"
        if used is not None and used < 0:
            used, used_reason = None, f"memoria usada inválida ({used})"
        if free is not None and free < 0:
            free, free_reason = None, f"memoria libre inválida ({free})"
        if free is None and free_reason and total is not None and used is not None and used <= total:
            free = total - used
            notes.append("memoria libre calculada como total menos usada")
            free_reason = ""

        problems = [
            ("total", total_reason),
            ("usada", used_reason),
            ("libre", free_reason),
        ]
        reason_parts = [f"{label}: {reason}" for label, reason in problems if reason]
        if total is None or used is None or free is None:
            state = DataState.ERROR
            reason = "datos incompletos de nvidia-smi: " + "; ".join(reason_parts or notes)
        elif used > total or free > total:
            state = DataState.ERROR
            reason = f"datos inconsistentes de nvidia-smi: total={total}, usada={used}, libre={free}"
        else:
            state = DataState.AVAILABLE
            reason = "; ".join(notes)

        gpus.append(
            GpuInfo(
                index=index,
                name=name or "GPU NVIDIA",
                provider="nvidia",
                state=state,
                total_mb=total,
                used_mb=used,
                free_mb=free,
                utilization_percent=utilization,
                reason=_short(reason),
            )
        )
    return tuple(gpus)


def _rocm_metric(entry: dict[str, Any], needle: str) -> int | None:
    for key, value in entry.items():
        if needle not in str(key).lower():
            continue
        if isinstance(value, bool):
            continue
        try:
            number = float(str(value).strip())
        except ValueError:
            match = re.search(r"\d+(?:\.\d+)?", str(value))
            if not match:
                continue
            number = float(match.group(0))
        if number >= 0:
            return round(number)
    return None


def parse_rocm_smi_json(payload: Any) -> tuple[GpuInfo, ...]:
    """Interpreta el JSON de `rocm-smi --showmeminfo vram --json` cuando está disponible."""
    if not isinstance(payload, dict):
        raise InvalidPayloadError("se esperaba un objeto JSON de rocm-smi")
    gpus: list[GpuInfo] = []
    for position, (key, entry) in enumerate(payload.items()):
        lowered = str(key).lower()
        if not (lowered.startswith(("card", "gpu["))):
            continue
        if not isinstance(entry, dict):
            gpus.append(
                GpuInfo(
                    index=position,
                    name=f"GPU AMD {position}",
                    provider="rocm",
                    state=DataState.ERROR,
                    reason=_short(f"entrada inválida de rocm-smi para {key}"),
                )
            )
            continue
        total_bytes = _rocm_metric(entry, "vram total memory")
        used_bytes = _rocm_metric(entry, "vram total used memory")
        match = re.search(r"(\d+)", lowered)
        index = int(match.group(1)) if match else position
        if total_bytes is None or total_bytes <= 0 or used_bytes is None:
            gpus.append(
                GpuInfo(
                    index=index,
                    name=f"GPU AMD {index}",
                    provider="rocm",
                    state=DataState.ERROR,
                    total_mb=None if total_bytes is None else round(total_bytes / _MB),
                    used_mb=None if used_bytes is None else round(used_bytes / _MB),
                    free_mb=None,
                    reason="datos incompletos de rocm-smi: VRAM total/usada no reportada",
                )
            )
            continue
        total_mb = round(total_bytes / _MB)
        used_mb = round(used_bytes / _MB)
        if used_mb > total_mb:
            gpus.append(
                GpuInfo(
                    index=index,
                    name=f"GPU AMD {index}",
                    provider="rocm",
                    state=DataState.ERROR,
                    total_mb=total_mb,
                    used_mb=used_mb,
                    free_mb=None,
                    reason="datos inconsistentes de rocm-smi: VRAM usada mayor que la total",
                )
            )
            continue
        gpus.append(
            GpuInfo(
                index=index,
                name=f"GPU AMD {index}",
                provider="rocm",
                state=DataState.AVAILABLE,
                total_mb=total_mb,
                used_mb=used_mb,
                free_mb=total_mb - used_mb,
                reason="",
            )
        )
    return tuple(gpus)


def detect_supported_providers(*, which: Callable[[str], str | None] = shutil.which) -> tuple[str, ...]:
    """Detecta herramientas ROCm/Vulkan presentes sin asumir que estén instaladas."""
    supports: list[str] = []
    if any(which(tool) for tool in ("rocm-smi", "amd-smi")):
        supports.append("rocm")
    if which("vulkaninfo"):
        supports.append("vulkan")
    return tuple(supports)


def query_rocm_gpus(
    timeout: float = 5.0,
    *,
    which: Callable[[str], str | None] = shutil.which,
    run: Callable[..., Any] = subprocess.run,
) -> GpuProbeResult | None:
    rocm_smi = which("rocm-smi")
    if not rocm_smi:
        return None
    result = _run_command([rocm_smi, "--showmeminfo", "vram", "--json"], timeout, run=run)
    if result.error:
        return GpuProbeResult(
            provider="rocm",
            state=DataState.ERROR,
            supports=("rocm",),
            reasons=(_short(result.error),),
        )
    try:
        payload = json.loads(result.stdout)
    except (TypeError, ValueError) as exc:
        return GpuProbeResult(
            provider="rocm",
            state=DataState.ERROR,
            supports=("rocm",),
            reasons=(_short(f"salida JSON inválida de rocm-smi: {exc}"),),
        )
    try:
        gpus = parse_rocm_smi_json(payload)
    except ValueError as exc:
        return GpuProbeResult(
            provider="rocm",
            state=DataState.ERROR,
            supports=("rocm",),
            reasons=(_short(str(exc)),),
        )
    if not gpus:
        return GpuProbeResult(
            provider="rocm",
            state=DataState.UNAVAILABLE,
            supports=("rocm",),
            reasons=("rocm-smi no devolvió ninguna GPU interpretable",),
        )
    has_available = any(gpu.state == DataState.AVAILABLE for gpu in gpus)
    state = DataState.AVAILABLE if has_available else DataState.ERROR
    reasons = tuple(gpu.reason for gpu in gpus if gpu.reason)
    return GpuProbeResult("rocm", state, gpus, supports=("rocm",), reasons=reasons)


def probe_gpus(
    timeout: float = 5.0,
    *,
    which: Callable[[str], str | None] = shutil.which,
    run: Callable[..., Any] = subprocess.run,
) -> GpuProbeResult:
    """Detecta proveedor y memoria de GPU; si no hay proveedor compatible devuelve CPU-only."""
    supports = detect_supported_providers(which=which)
    nvidia_smi = which("nvidia-smi")
    reasons: list[str] = []
    nvidia_failed_state: DataState | None = None

    if nvidia_smi:
        query = (
            "index,name,memory.total,memory.used,memory.free,utilization.gpu"
        )
        result = _run_command(
            [nvidia_smi, "--query-gpu=" + query, "--format=csv,noheader,nounits"],
            timeout,
            run=run,
        )
        if result.error:
            nvidia_failed_state = DataState.ERROR
            reasons.append(f"NVIDIA: {result.error}")
        elif not result.stdout.strip():
            nvidia_failed_state = DataState.UNAVAILABLE
            reasons.append("NVIDIA: nvidia-smi no devolvió dispositivos GPU")
        else:
            gpus = parse_nvidia_smi_output(result.stdout)
            if gpus:
                if any(gpu.state == DataState.AVAILABLE for gpu in gpus):
                    state = DataState.AVAILABLE
                elif all(gpu.state == DataState.ERROR for gpu in gpus):
                    state = DataState.ERROR
                else:
                    state = DataState.UNAVAILABLE
                row_reasons = tuple(gpu.reason for gpu in gpus if gpu.reason)
                return GpuProbeResult(
                    provider="nvidia",
                    state=state,
                    gpus=gpus,
                    supports=supports,
                    reasons=_dedupe([*reasons, *row_reasons]),
                )
            nvidia_failed_state = DataState.ERROR
            reasons.append("NVIDIA: salida de nvidia-smi sin GPUs interpretables")
    else:
        reasons.append("NVIDIA: nvidia-smi no está disponible en PATH")

    rocm_probe = query_rocm_gpus(timeout, which=which, run=run)
    if rocm_probe is not None:
        if rocm_probe.state == DataState.AVAILABLE:
            return GpuProbeResult(
                provider="rocm",
                state=rocm_probe.state,
                gpus=rocm_probe.gpus,
                supports=_dedupe([*supports, *rocm_probe.supports]),
                reasons=_dedupe([*reasons, *rocm_probe.reasons]),
            )
        reasons.extend(rocm_probe.reasons)

    if nvidia_failed_state is not None or (rocm_probe is not None):
        provider = "nvidia" if nvidia_failed_state is not None else "rocm"
        failed_state = nvidia_failed_state or rocm_probe.state  # type: ignore[union-attr]
        if supports:
            reasons.append("Proveedores detectados: " + ", ".join(supports))
        return GpuProbeResult(
            provider=provider,
            state=failed_state,
            supports=supports,
            reasons=(_short("; ".join(reasons)),),
        )

    reason = "No hay proveedor de memoria GPU compatible (nvidia-smi/rocm-smi ausentes)"
    if supports:
        reason += "; herramientas detectadas sin lector de VRAM habilitado: " + ", ".join(supports)
    reason += ". Usando modo CPU-only."
    return GpuProbeResult(
        provider="cpu",
        state=DataState.UNSUPPORTED,
        supports=supports,
        reasons=(_short(reason),),
    )


def read_ram_info(mem_reader: Callable[[], Any] = psutil.virtual_memory) -> RamInfo:
    """Lee la memoria RAM del sistema sin convertir errores en ceros."""
    try:
        mem = mem_reader()
        total_mb = None if getattr(mem, "total", None) is None else round(mem.total / _MB)
        used_mb = None if getattr(mem, "used", None) is None else round(mem.used / _MB)
        available_mb = None if getattr(mem, "available", None) is None else round(mem.available / _MB)
        raw_percent = getattr(mem, "percent", None)
        percent = None if raw_percent is None else float(raw_percent)
    except Exception as exc:  # noqa: BLE001
        return RamInfo(DataState.ERROR, reason=_short(f"No se pudo leer la RAM: {exc}"))
    if total_mb is None or total_mb <= 0 or used_mb is None or available_mb is None or percent is None:
        return RamInfo(
            DataState.ERROR,
            total_mb=total_mb,
            used_mb=used_mb,
            available_mb=available_mb,
            percent=percent,
            reason="psutil devolvió datos incompletos de RAM",
        )
    return RamInfo(
        DataState.AVAILABLE,
        total_mb=total_mb,
        used_mb=used_mb,
        available_mb=available_mb,
        percent=round(percent, 1),
    )


def _coerce_non_negative_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if value < 0:
            return None
        return int(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            number = float(text)
        except ValueError:
            return None
        if number < 0:
            return None
        return int(number)
    return None


def classify_model_location(
    size_bytes: int | None,
    size_vram_bytes: int | None,
) -> tuple[ComputeLocation, str]:
    """Clasifica un modelo en GPU, CPU, mixto o desconocido a partir de size/size_vram."""
    if size_vram_bytes is None:
        return (
            ComputeLocation.UNKNOWN,
            "Ollama no reportó 'size_vram' (ausente o inválido); ubicación de cómputo desconocida.",
        )
    if size_vram_bytes < 0:
        return ComputeLocation.UNKNOWN, "Valor inválido de 'size_vram'."
    if size_vram_bytes == 0:
        return (
            ComputeLocation.CPU,
            "Ollama no asignó VRAM (size_vram=0); el modelo se ejecuta en RAM/CPU del sistema.",
        )
    if size_bytes is None:
        return (
            ComputeLocation.UNKNOWN,
            "Falta 'size' (ausente o inválido) para comparar con 'size_vram'; ubicación desconocida.",
        )
    if size_bytes <= 0:
        return ComputeLocation.UNKNOWN, "El campo 'size' de Ollama es inválido (<= 0)."
    if size_vram_bytes >= size_bytes:
        return ComputeLocation.GPU, ""
    return (
        ComputeLocation.MIXED,
        (f"VRAM asignada ({size_vram_bytes} B) menor que el tamaño total ({size_bytes} B); "
        "parte del modelo está en RAM del sistema."),
    )


def parse_ollama_ps_payload(payload: Any) -> tuple[tuple[ActiveModelInfo, ...], tuple[str, ...]]:
    """Interpreta el JSON de GET /api/ps; lanza ValueError si la estructura es inválida."""
    if not isinstance(payload, dict):
        raise InvalidPayloadError("se esperaba un objeto JSON")
    raw_models = payload.get("models")
    if not isinstance(raw_models, list):
        raise InvalidPayloadError("el campo 'models' no es una lista")
    models: list[ActiveModelInfo] = []
    notes: list[str] = []
    for index, item in enumerate(raw_models):
        if not isinstance(item, dict):
            notes.append(f"modelo #{index} ignorado: la entrada no es un objeto")
            continue
        name = str(item.get("name") or item.get("model") or "").strip()
        if not name:
            notes.append(f"modelo #{index} ignorado: sin nombre")
            continue
        size = _coerce_non_negative_int(item.get("size"))
        size_vram = _coerce_non_negative_int(item.get("size_vram"))
        location, reason = classify_model_location(size, size_vram)
        models.append(
            ActiveModelInfo(
                name=name,
                size_bytes=size,
                size_vram_bytes=size_vram,
                location=location,
                reason=reason,
            )
        )
    return tuple(models), tuple(notes)


def parse_processor_field(text: str) -> tuple[ComputeLocation, str]:
    """Clasifica la columna PROCESSOR de `ollama ps` (p. ej. '100% GPU', '48%/52% CPU/GPU')."""
    processor = " ".join(text.strip().split())
    lowered = processor.lower()
    if not processor:
        return ComputeLocation.UNKNOWN, "ollama ps no reportó PROCESSOR."
    if "gpu" in lowered and "cpu" in lowered:
        numbers = [int(number) for number in re.findall(r"(\d+)\s*%", lowered)]
        labels = re.findall(r"cpu|gpu", lowered)
        if len(numbers) >= 2 and len(labels) >= 2:
            mapping = {labels[0]: numbers[0], labels[1]: numbers[1]}
            cpu_pct = mapping.get("cpu", 0)
            gpu_pct = mapping.get("gpu", 0)
            if cpu_pct > 0 and gpu_pct > 0:
                return ComputeLocation.MIXED, f"ollama ps PROCESSOR={processor!r}"
            if gpu_pct >= 100 and cpu_pct == 0:
                return ComputeLocation.GPU, f"ollama ps PROCESSOR={processor!r}"
            if cpu_pct >= 100 and gpu_pct == 0:
                return ComputeLocation.CPU, f"ollama ps PROCESSOR={processor!r}"
        return ComputeLocation.MIXED, f"ollama ps PROCESSOR={processor!r}"
    if "gpu" in lowered:
        return ComputeLocation.GPU, f"ollama ps PROCESSOR={processor!r}"
    if "cpu" in lowered:
        return ComputeLocation.CPU, f"ollama ps PROCESSOR={processor!r}"
    return ComputeLocation.UNKNOWN, f"PROCESSOR no reconocido en ollama ps: {processor!r}"


def parse_ollama_ps_output(output: str) -> dict[str, tuple[ComputeLocation, str, str]]:
    """Interpreta la tabla de `ollama ps`; devuelve nombre -> (ubicación, processor, motivo)."""
    lines = [line.rstrip() for line in output.splitlines() if line.strip()]
    if not lines:
        return {}
    header_index: int | None = None
    header_columns: list[tuple[int, str]] = []
    for index, line in enumerate(lines):
        matches = list(re.finditer(r"\S+", line))
        names = [match.group(0).upper() for match in matches]
        if "NAME" in names and "PROCESSOR" in names:
            header_index = index
            header_columns = [(match.start(), match.group(0).upper()) for match in matches]
            break
    if header_index is None or not header_columns:
        return {}
    starts = [position for position, _ in header_columns]
    name_pos = next((position for position, name in header_columns if name == "NAME"), 0)
    proc_pos = next((position for position, name in header_columns if name == "PROCESSOR"), None)
    if proc_pos is None:
        return {}

    def _column(line: str, start: int) -> str:
        column_index = starts.index(start)
        end = starts[column_index + 1] if column_index + 1 < len(starts) else len(line)
        return line[start:end].strip()

    parsed: dict[str, tuple[ComputeLocation, str, str]] = {}
    for line in lines[header_index + 1 :]:
        if len(line) <= name_pos:
            continue
        name = _column(line, name_pos)
        if not name:
            continue
        processor = _column(line, proc_pos)
        if not processor:
            continue
        location, reason = parse_processor_field(processor)
        parsed[name] = (location, processor, reason)
    return parsed


def query_ollama_ps_fallback(
    timeout: float = 1.5,
    *,
    which: Callable[[str], str | None] = shutil.which,
    run: Callable[..., Any] = subprocess.run,
) -> tuple[dict[str, tuple[ComputeLocation, str, str]], str]:
    """Respaldo controlado: invoca `ollama ps` sin ventana y parsea PROCESSOR."""
    ollama_path = which("ollama")
    if not ollama_path:
        return {}, "Fallback 'ollama ps' no disponible: ollama no está en PATH."
    result = _run_command([ollama_path, "ps"], timeout, run=run)
    if result.error:
        return {}, _short(f"Fallback 'ollama ps' falló: {result.error}")
    mapping = parse_ollama_ps_output(result.stdout)
    if not mapping:
        return {}, "Fallback 'ollama ps' no produjo una tabla interpretable."
    return mapping, ""


async def fetch_ollama_models(
    base_url: str,
    timeout: float = 1.5,
    *,
    client: httpx.AsyncClient | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    ps_fallback: Callable[[], tuple[dict[str, tuple[ComputeLocation, str, str]], str]] | None | object = _UNSET,
    ps_fallback_timeout: float = 1.5,
    which: Callable[[str], str | None] = shutil.which,
    run: Callable[..., Any] = subprocess.run,
) -> OllamaProbe:
    """Consulta GET /api/ps con timeout corto; nunca descarga ni modifica modelos."""
    base = (base_url or "").strip().rstrip("/")
    if not base:
        return OllamaProbe(DataState.ERROR, reason="No hay base_url configurada para Ollama.")

    async def _get_response() -> httpx.Response:
        if client is not None:
            return await client.get("/api/ps", timeout=timeout)
        client_kwargs: dict[str, Any] = {"base_url": base, "timeout": timeout}
        if transport is not None:
            client_kwargs["transport"] = transport
        async with httpx.AsyncClient(**client_kwargs) as owned_client:
            return await owned_client.get("/api/ps")

    try:
        response = await _get_response()
    except httpx.TimeoutException:
        return OllamaProbe(
            DataState.ERROR,
            reason=_short(f"Tiempo de espera agotado ({timeout:.1f}s) consultando {base}/api/ps."),
        )
    except httpx.RequestError as exc:
        detail = str(exc) or exc.__class__.__name__
        return OllamaProbe(
            DataState.UNAVAILABLE,
            reason=_short(f"No se pudo conectar con Ollama en {base}: {detail}"),
        )
    except Exception as exc:  # noqa: BLE001
        return OllamaProbe(
            DataState.ERROR,
            reason=_short(f"Fallo consultando Ollama en {base}/api/ps: {exc}"),
        )

    if response.status_code >= 400:
        return OllamaProbe(
            DataState.ERROR,
            reason=f"Ollama respondió HTTP {response.status_code} en /api/ps.",
        )
    try:
        payload = response.json()
    except ValueError as exc:
        return OllamaProbe(
            DataState.ERROR,
            reason=_short(f"Respuesta inválida de Ollama /api/ps: JSON no válido ({exc})."),
        )
    try:
        models, notes = parse_ollama_ps_payload(payload)
    except ValueError as exc:
        return OllamaProbe(
            DataState.ERROR,
            reason=_short(f"Respuesta inválida de Ollama /api/ps: {exc}."),
        )

    notes_list = list(notes)
    if any(model.location == ComputeLocation.UNKNOWN for model in models):
        if ps_fallback is _UNSET:
            fallback_map, fallback_note = await asyncio.to_thread(
                query_ollama_ps_fallback,
                ps_fallback_timeout,
                which=which,
                run=run,
            )
        elif callable(ps_fallback):
            fallback_map, fallback_note = ps_fallback()
        else:
            fallback_map, fallback_note = {}, ""
        if fallback_map:
            updated: list[ActiveModelInfo] = []
            for model in models:
                if model.location == ComputeLocation.UNKNOWN and model.name in fallback_map:
                    location, processor, reason = fallback_map[model.name]
                    if location != ComputeLocation.UNKNOWN:
                        updated.append(
                            replace(
                                model,
                                location=location,
                                processor=processor,
                                reason=_short(reason),
                            )
                        )
                        continue
                updated.append(model)
            models = tuple(updated)
        if fallback_note and any(model.location == ComputeLocation.UNKNOWN for model in models):
            notes_list.append(fallback_note)

    return OllamaProbe(DataState.AVAILABLE, models=models, notes=tuple(notes_list))


SnapshotCallback = Callable[[HardwareSnapshot], Awaitable[None] | None]
AlertCallback = Callable[[HardwareAlert], Awaitable[None] | None]
GpuProbeFn = Callable[[], GpuProbeResult]
RamProbeFn = Callable[[], RamInfo]
OllamaFetchFn = Callable[[], Awaitable[OllamaProbe]]


async def _maybe_await(value: Any) -> None:
    if inspect.isawaitable(value):
        await value


class HardwareProfiler:
    """Monitorea GPU, RAM y modelos de Ollama con frecuencia adaptativa y solo lectura."""

    def __init__(
        self,
        ollama_base_url: str = "http://127.0.0.1:11434",
        *,
        active_interval: float = 5.0,
        idle_interval: float = 30.0,
        gpu_refresh_interval: float = 90.0,
        report_interval: float = 60.0,
        ollama_timeout: float = 1.5,
        command_timeout: float = 5.0,
        alert_cooldown: float = 300.0,
        error_backoff: float = 2.0,
        max_interval: float = 120.0,
        error_backoff_threshold: int = 3,
        on_snapshot: SnapshotCallback | None = None,
        on_alert: AlertCallback | None = None,
        gpu_probe: GpuProbeFn | None = None,
        ram_probe: RamProbeFn | None = None,
        ollama_fetch: OllamaFetchFn | None = None,
        ollama_client: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] | None = None,
        monotonic: Callable[[], float] | None = None,
        which: Callable[[str], str | None] = shutil.which,
        run: Callable[..., Any] = subprocess.run,
    ) -> None:
        self.ollama_base_url = ollama_base_url
        self.active_interval = float(active_interval)
        self.idle_interval = float(idle_interval)
        self.gpu_refresh_interval = float(gpu_refresh_interval)
        self.report_interval = float(report_interval)
        self.ollama_timeout = float(ollama_timeout)
        self.command_timeout = float(command_timeout)
        self.alert_cooldown = float(alert_cooldown)
        self.error_backoff = float(error_backoff)
        self.max_interval = float(max_interval)
        self.error_backoff_threshold = int(error_backoff_threshold)
        self._on_snapshot = on_snapshot
        self._on_alert = on_alert
        self._gpu_probe = gpu_probe or (
            lambda: probe_gpus(self.command_timeout, which=which, run=run)
        )
        self._ram_probe = ram_probe or read_ram_info
        self._ollama_client = ollama_client
        self._owns_ollama_client = False
        if ollama_fetch is None:
            async def _default_ollama_fetch() -> OllamaProbe:
                client = await self._ensure_ollama_client()
                return await fetch_ollama_models(
                    self.ollama_base_url,
                    self.ollama_timeout,
                    client=client,
                    ps_fallback_timeout=self.command_timeout,
                    which=which,
                    run=run,
                )

            ollama_fetch = _default_ollama_fetch
        self._ollama_fetch = ollama_fetch
        self._now = now or (lambda: datetime.now(UTC))
        self._monotonic = monotonic or time.monotonic

        self.last_snapshot: HardwareSnapshot | None = None
        self.consecutive_errors = 0
        self.current_interval = self.idle_interval
        self._last_published_signature: tuple[Any, ...] | None = None
        self._last_published_at: float | None = None
        self._last_alert_signature: tuple[tuple[str, str], ...] | None = None
        self._last_alert_at: float | None = None
        self._gpu_cache: GpuProbeResult | None = None
        self._gpu_cache_at: float | None = None

    async def _ensure_ollama_client(self) -> httpx.AsyncClient | None:
        """Crea una sola vez el cliente HTTP; evita cargar TLS/CA en cada muestra."""
        if self._ollama_client is not None:
            return self._ollama_client
        base = self.ollama_base_url.strip().rstrip("/")
        if not base:
            return None
        kwargs: dict[str, Any] = {
            "base_url": base,
            "timeout": self.ollama_timeout,
            "trust_env": False,
        }
        if base.lower().startswith("http://"):
            # Sin TLS (Ollama local): no cargar el almacén de certificados en cada arranque.
            kwargs["verify"] = False
            self._ollama_client = httpx.AsyncClient(**kwargs)
        else:
            kwargs["verify"] = await asyncio.to_thread(ssl.create_default_context)
            self._ollama_client = httpx.AsyncClient(**kwargs)
        self._owns_ollama_client = True
        return self._ollama_client

    async def aclose(self) -> None:
        """Cierra el cliente HTTP propio; un cliente inyectado pertenece a quien lo creó."""
        client = self._ollama_client
        if client is not None and self._owns_ollama_client:
            self._ollama_client = None
            self._owns_ollama_client = False
            try:
                await client.aclose()
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudo cerrar el cliente HTTP del perfilador: %s", exc)

    async def _probe_gpu_cached(self, now: float, *, force_refresh: bool = False) -> GpuProbeResult:
        """Reutiliza la última lectura de GPU durante gpu_refresh_interval."""
        if (
            not force_refresh
            and self.gpu_refresh_interval > 0
            and self._gpu_cache is not None
            and self._gpu_cache_at is not None
            and now - self._gpu_cache_at < self.gpu_refresh_interval
        ):
            return self._gpu_cache
        try:
            gpu = await asyncio.to_thread(self._gpu_probe)
        except Exception as exc:  # noqa: BLE001
            gpu = GpuProbeResult(
                "cpu",
                DataState.ERROR,
                reasons=(_short(f"Fallo interno leyendo GPU: {exc}"),),
            )
        self._gpu_cache = gpu
        self._gpu_cache_at = self._monotonic()
        return gpu

    def compute_poll_interval(self, active_models: bool) -> float:
        """Intervalo base según actividad y backoff exponencial tras errores repetidos."""
        base = self.active_interval if active_models else self.idle_interval
        if self.consecutive_errors < self.error_backoff_threshold:
            return base
        exponent = self.consecutive_errors - self.error_backoff_threshold + 1
        return min(self.max_interval, base * (self.error_backoff ** exponent))

    def _timestamp(self) -> str:
        value = self._now()
        if isinstance(value, datetime):
            if value.tzinfo is None:
                value = value.replace(tzinfo=UTC)
            return value.isoformat(timespec="seconds")
        return str(value)

    @staticmethod
    def _build_snapshot(
        timestamp: str,
        gpu: GpuProbeResult,
        ram: RamInfo,
        ollama: OllamaProbe,
    ) -> HardwareSnapshot:
        reasons: list[str] = list(gpu.reasons)
        if ram.reason:
            reasons.append(ram.reason)
        if ollama.reason:
            reasons.append(ollama.reason)
        reasons.extend(ollama.notes)
        reasons.extend(
            f"{model.name}: {model.reason}"
            for model in ollama.models
            if model.reason and model.location == ComputeLocation.UNKNOWN
        )
        return HardwareSnapshot(
            timestamp=timestamp,
            provider=gpu.provider,
            gpu_state=gpu.state,
            gpus=gpu.gpus,
            ram=ram,
            ollama_state=ollama.state,
            active_models=ollama.models,
            supports=gpu.supports,
            reasons=_dedupe(reasons),
        )

    def _update_error_counter(self, snapshot: HardwareSnapshot) -> None:
        gpu_problem = snapshot.provider in ("nvidia", "rocm") and snapshot.gpu_state in (
            DataState.ERROR,
            DataState.UNAVAILABLE,
        )
        ollama_problem = snapshot.ollama_state in (DataState.ERROR, DataState.UNAVAILABLE)
        if gpu_problem or ollama_problem:
            self.consecutive_errors += 1
        else:
            self.consecutive_errors = 0

    def _evaluate_alert(self, snapshot: HardwareSnapshot, now: float) -> HardwareAlert | None:
        offloaded = [
            model
            for model in snapshot.active_models
            if model.location in (ComputeLocation.CPU, ComputeLocation.MIXED)
        ]
        signature = tuple(sorted((model.name, model.location.value) for model in offloaded))
        if not signature:
            self._last_alert_signature = None
            self._last_alert_at = None
            return None
        if (
            self._last_alert_signature == signature
            and self._last_alert_at is not None
            and now - self._last_alert_at < self.alert_cooldown
        ):
            return None

        mixed = [model.name for model in offloaded if model.location == ComputeLocation.MIXED]
        cpu = [model.name for model in offloaded if model.location == ComputeLocation.CPU]
        parts: list[str] = []
        if mixed:
            parts.append("repartidos entre GPU y RAM del sistema: " + ", ".join(mixed))
        if cpu:
            parts.append("en CPU/RAM del sistema: " + ", ".join(cpu))
        message = (
            "Alerta de rendimiento: Ollama está ejecutando modelos "
            + "; ".join(parts)
            + ". Esto ralentiza drásticamente las respuestas; usa un modelo más pequeño "
            "o reduce el contexto."
        )
        alert = HardwareAlert(
            code="ollama_offload",
            severity="warning",
            message=message,
            models=tuple(sorted({model.name for model in offloaded})),
            timestamp=snapshot.timestamp,
        )
        self._last_alert_signature = signature
        self._last_alert_at = now
        return alert

    async def poll_once(self) -> HardwareSnapshot:
        """Toma una muestra fuera del event loop, publica si cambió y evalúa alertas."""
        try:
            ram = await asyncio.to_thread(self._ram_probe)
        except Exception as exc:  # noqa: BLE001
            ram = RamInfo(DataState.ERROR, reason=_short(f"Fallo interno leyendo RAM: {exc}"))
        try:
            ollama = await self._ollama_fetch()
        except Exception as exc:  # noqa: BLE001
            ollama = OllamaProbe(
                DataState.ERROR,
                reason=_short(f"Fallo interno consultando Ollama: {exc}"),
            )

        previous_models = (
            tuple(sorted(model.name for model in self.last_snapshot.active_models))
            if self.last_snapshot is not None
            else None
        )
        current_models = tuple(sorted(model.name for model in ollama.models))
        models_changed = previous_models is not None and previous_models != current_models
        gpu = await self._probe_gpu_cached(
            self._monotonic(),
            force_refresh=models_changed,
        )
        snapshot = self._build_snapshot(self._timestamp(), gpu, ram, ollama)
        self.last_snapshot = snapshot
        now = self._monotonic()
        self._update_error_counter(snapshot)
        self.current_interval = self.compute_poll_interval(bool(snapshot.active_models))

        signature = snapshot.relevant_signature()
        elapsed = None if self._last_published_at is None else now - self._last_published_at
        should_publish = (
            self._last_published_signature is None
            or signature != self._last_published_signature
            or elapsed is None
            or elapsed >= self.report_interval
        )
        if should_publish:
            self._last_published_signature = signature
            self._last_published_at = now
            if self._on_snapshot is not None:
                try:
                    await _maybe_await(self._on_snapshot(snapshot))
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Fallo publicando snapshot de hardware: %s", exc)

        alert = self._evaluate_alert(snapshot, now)
        if alert is not None and self._on_alert is not None:
            try:
                await _maybe_await(self._on_alert(alert))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Fallo emitiendo alerta de hardware: %s", exc)
        return snapshot

    async def monitor_loop(self) -> None:
        """Bucle principal; se detiene limpiamente cuando la tarea es cancelada."""
        logger.info(
            "Monitor de hardware iniciado (activo=%.1fs, reposo=%.1fs, GPU=%.1fs).",
            self.active_interval,
            self.idle_interval,
            self.gpu_refresh_interval,
        )
        try:
            while True:
                try:
                    await self.poll_once()
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    self.consecutive_errors += 1
                    active = bool(self.last_snapshot and self.last_snapshot.active_models)
                    self.current_interval = self.compute_poll_interval(active)
                    logger.warning("Error inesperado en HardwareProfiler: %s", exc)
                await asyncio.sleep(self.current_interval)
        except asyncio.CancelledError:
            logger.info("Monitor de hardware detenido.")
            raise
        finally:
            await self.aclose()



