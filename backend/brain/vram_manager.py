"""Gestor inteligente de VRAM/RAM y ciclo de vida de modelos en Ollama (KAN-2)."""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

if TYPE_CHECKING:
    from config import OllamaVramConfig

logger = logging.getLogger(__name__)

_DEFAULT_GPU_OVERHEAD_BYTES = 1073741824  # 1 GiB


def build_ollama_env(
    cfg: OllamaVramConfig | None = None,
    base_env: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Construye variables de entorno de Ollama optimizadas para VRAM (sin OLLAMA_MAX_VRAM)."""
    env = dict(os.environ if base_env is None else base_env)
    env.pop("OLLAMA_MAX_VRAM", None)

    flash_attention = True if cfg is None else bool(cfg.flash_attention)
    kv_cache_type = "q8_0" if cfg is None else (str(cfg.kv_cache_type).strip() or "q8_0")
    max_loaded = 1 if cfg is None else max(1, int(cfg.max_loaded_models))
    num_parallel = 1 if cfg is None else max(1, int(cfg.num_parallel))
    gpu_overhead = _DEFAULT_GPU_OVERHEAD_BYTES if cfg is None else max(0, int(cfg.gpu_overhead_bytes))

    env["OLLAMA_FLASH_ATTENTION"] = "1" if flash_attention else "0"
    env["OLLAMA_KV_CACHE_TYPE"] = kv_cache_type
    env["OLLAMA_MAX_LOADED_MODELS"] = str(max_loaded)
    env["OLLAMA_NUM_PARALLEL"] = str(num_parallel)
    env["OLLAMA_GPU_OVERHEAD"] = str(gpu_overhead)
    return env


def apply_ollama_env(cfg: OllamaVramConfig | None = None) -> dict[str, str]:
    """Aplica las variables de VRAM de Ollama al entorno del proceso actual."""
    updated = build_ollama_env(cfg, os.environ)
    os.environ.pop("OLLAMA_MAX_VRAM", None)
    for key in (
        "OLLAMA_FLASH_ATTENTION",
        "OLLAMA_KV_CACHE_TYPE",
        "OLLAMA_MAX_LOADED_MODELS",
        "OLLAMA_NUM_PARALLEL",
        "OLLAMA_GPU_OVERHEAD",
    ):
        os.environ[key] = updated[key]
    return updated


def _normalize_model_name(name: str) -> str:
    clean = str(name or "").strip().lower()
    if clean.endswith(":latest"):
        clean = clean[: -len(":latest")]
    return clean


def calculate_vram_usage_percent(snapshot: Any) -> float | None:
    """Devuelve el porcentaje máximo de VRAM usada entre las GPUs disponibles, o None."""
    if snapshot is None:
        return None
    gpus = getattr(snapshot, "gpus", ()) or ()
    ratios: list[float] = []
    for gpu in gpus:
        state_val = getattr(getattr(gpu, "state", None), "value", getattr(gpu, "state", None))
        if state_val != "available":
            continue
        total_mb = getattr(gpu, "total_mb", None)
        if not total_mb or total_mb <= 0:
            continue
        used_mb = getattr(gpu, "used_mb", None)
        if used_mb is None:
            free_mb = getattr(gpu, "free_mb", None)
            if free_mb is None:
                continue
            used_mb = max(0, total_mb - free_mb)
        ratios.append(min(100.0, max(0.0, (float(used_mb) / float(total_mb)) * 100.0)))
    return round(max(ratios), 1) if ratios else None


def compute_adaptive_num_ctx(
    snapshot: Any,
    *,
    base_num_ctx: int = 4096,
    model_name: str = "",
    min_num_ctx: int = 1024,
) -> int:
    """Ajusta num_ctx a la VRAM real disponible para evitar derrames silenciosos a RAM."""
    base = max(512, int(base_num_ctx))
    floor_ctx = min(base, max(512, int(min_num_ctx)))
    if snapshot is None:
        return base

    if getattr(snapshot, "cpu_only", False):
        return max(floor_ctx, min(base, 2048))

    free_mb = getattr(snapshot, "free_vram_mb_summary", None)
    if free_mb is None:
        return base

    target = _normalize_model_name(model_name)
    active_models = getattr(snapshot, "active_models", ()) or ()
    model_loaded = any(
        _normalize_model_name(getattr(m, "name", "")) == target
        for m in active_models
        if target
    )

    if model_loaded:
        # El modelo ya reside en VRAM: la VRAM libre solo debe cubrir el KV cache.
        if free_mb >= 1200:
            chosen = base
        elif free_mb >= 600:
            chosen = min(base, 2048)
        else:
            chosen = min(base, 1024)
    else:
        # El modelo aún no está cargado: se necesita espacio para pesos + KV cache.
        if free_mb >= 5500:
            chosen = base
        elif free_mb >= 3500:
            chosen = min(base, 4096)
        elif free_mb >= 2000:
            chosen = min(base, 2048)
        else:
            chosen = min(base, 1024)

    if getattr(snapshot, "has_offloaded_models", False):
        chosen = min(chosen, 1024 if free_mb < 800 else 2048)

    return max(floor_ctx, chosen)


async def unload_model(client: httpx.AsyncClient, model: str) -> bool:
    """Descarga un modelo específico de VRAM enviando keep_alive: 0."""
    try:
        resp = await client.post(
            "/api/chat",
            json={"model": model, "keep_alive": 0, "messages": []},
        )
        if resp.status_code == 200:
            logger.info("VRAM liberada para modelo '%s' (keep_alive: 0).", model)
            return True
    except httpx.HTTPError as exc:
        logger.debug("No se pudo descargar modelo '%s': %s", model, exc)
    return False


async def unload_models(base_url: str, models: Sequence[str]) -> list[str]:
    """Descarga una lista explícita de modelos de Ollama sin reiniciar el servicio."""
    targets = [m for m in models if m]
    if not targets:
        return []
    unloaded: list[str] = []
    async with httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(10.0)) as client:
        for name in targets:
            if await unload_model(client, name):
                unloaded.append(name)
    return unloaded


async def unload_all_models(base_url: str) -> list[str]:
    """Consulta /api/ps y libera toda la VRAM ocupada por Ollama (ideal para Modo Gaming)."""
    unloaded: list[str] = []
    async with httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(10.0)) as client:
        try:
            resp = await client.get("/api/ps")
            resp.raise_for_status()
            models = resp.json().get("models", [])
        except httpx.HTTPError as exc:
            logger.warning("No se pudo consultar /api/ps en Ollama: %s", exc)
            return unloaded

        for entry in models:
            name = entry.get("name") or entry.get("model")
            if name and await unload_model(client, name):
                unloaded.append(name)
    return unloaded


class VramLifecycleManager:
    """Vigila el uso de VRAM (>92%), libera modelos ociosos y adapta num_ctx."""

    def __init__(
        self,
        ollama_base_url: str,
        *,
        primary_model: str = "",
        base_num_ctx: int = 4096,
        vram_threshold_percent: float = 92.0,
        eviction_cooldown_seconds: float = 45.0,
        adaptive_num_ctx: bool = True,
        clock: Callable[[], float] = time.monotonic,
        unload_fn: Callable[[str, Sequence[str]], Awaitable[list[str]]] | None = None,
    ) -> None:
        self.ollama_base_url = ollama_base_url.rstrip("/")
        self.primary_model = primary_model
        self.base_num_ctx = max(512, int(base_num_ctx))
        self.vram_threshold_percent = float(vram_threshold_percent)
        self.eviction_cooldown_seconds = max(0.0, float(eviction_cooldown_seconds))
        self.adaptive_num_ctx = bool(adaptive_num_ctx)
        self._clock = clock
        self._unload_fn = unload_fn or unload_models
        self._current_num_ctx = self.base_num_ctx
        self._busy_counts: dict[str, int] = {}
        self._last_eviction_at: float | None = None

    @property
    def current_num_ctx(self) -> int:
        return self._current_num_ctx

    def mark_busy(self, model_name: str) -> None:
        key = _normalize_model_name(model_name)
        if key:
            self._busy_counts[key] = self._busy_counts.get(key, 0) + 1

    def mark_idle(self, model_name: str) -> None:
        key = _normalize_model_name(model_name)
        if not key:
            return
        count = self._busy_counts.get(key, 0)
        if count <= 1:
            self._busy_counts.pop(key, None)
        else:
            self._busy_counts[key] = count - 1

    def is_model_busy(self, model_name: str) -> bool:
        return self._busy_counts.get(_normalize_model_name(model_name), 0) > 0

    def update_from_snapshot(self, snapshot: Any) -> int:
        """Recalcula num_ctx según la VRAM libre actual del snapshot."""
        if not self.adaptive_num_ctx:
            self._current_num_ctx = self.base_num_ctx
            return self._current_num_ctx
        new_ctx = compute_adaptive_num_ctx(
            snapshot,
            base_num_ctx=self.base_num_ctx,
            model_name=self.primary_model,
        )
        if new_ctx != self._current_num_ctx:
            logger.info("num_ctx adaptado automáticamente: %d -> %d", self._current_num_ctx, new_ctx)
        self._current_num_ctx = new_ctx
        return new_ctx

    async def maybe_evict_idle_models(self, snapshot: Any) -> list[str]:
        """Si la VRAM supera el umbral (92%), descarga modelos ociosos sin reiniciar Ollama."""
        usage_pct = calculate_vram_usage_percent(snapshot)
        if usage_pct is None or usage_pct < self.vram_threshold_percent:
            return []

        now = self._clock()
        if (
            self._last_eviction_at is not None
            and (now - self._last_eviction_at) < self.eviction_cooldown_seconds
        ):
            return []

        active_models = getattr(snapshot, "active_models", ()) or ()
        idle_names = [
            getattr(m, "name", "")
            for m in active_models
            if getattr(m, "name", "") and not self.is_model_busy(getattr(m, "name", ""))
        ]
        if not idle_names:
            return []

        primary_norm = _normalize_model_name(self.primary_model)
        # Descargar primero modelos auxiliares ociosos; si no hay auxiliares, descargar el principal ocioso.
        ordered = sorted(idle_names, key=lambda n: _normalize_model_name(n) == primary_norm)
        self._last_eviction_at = now
        unloaded = await self._unload_fn(self.ollama_base_url, ordered)
        if unloaded:
            logger.warning(
                "VRAM al %.1f%% (>= %.1f%%): modelos ociosos liberados sin reiniciar Ollama: %s",
                usage_pct,
                self.vram_threshold_percent,
                ", ".join(unloaded),
            )
        return unloaded
