"""Serialize local Ollama model switches and confirm unloads before the next load."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from collections.abc import AsyncIterator, Iterable

import httpx

logger = logging.getLogger(__name__)


class ModelSwitchError(RuntimeError):
    """A previous local model could not be unloaded safely."""


def _model_key(value: str) -> str:
    return str(value or "").strip().lower().removesuffix(":latest")


class ModelRuntime:
    """One lock and one Ollama client per base URL for Sora-managed models."""

    def __init__(
        self,
        base_url: str,
        managed_models: Iterable[str] = (),
        *,
        switch_timeout: float = 12.0,
        poll_interval: float = 0.2,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.switch_timeout = max(1.0, float(switch_timeout))
        self.poll_interval = max(0.05, float(poll_interval))
        self._managed = {_model_key(x) for x in managed_models if str(x).strip()}
        self._client = httpx.AsyncClient(base_url=self.base_url, timeout=httpx.Timeout(5.0))
        self._lock = asyncio.Lock()
        self._current: str | None = None
        self._owner_task: asyncio.Task[object] | None = None
        self._lease_depth = 0
        self._closed = False

    def register(self, *models: str) -> None:
        self._managed.update(_model_key(x) for x in models if str(x).strip())

    async def _running(self) -> list[dict[str, object]]:
        try:
            response = await self._client.get("/api/ps")
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise ModelSwitchError(f"No se pudo confirmar el estado de modelos de Ollama: {type(exc).__name__}") from exc
        rows = payload.get("models", []) if isinstance(payload, dict) else []
        return [row for row in rows if isinstance(row, dict)]

    @staticmethod
    def _name(row: dict[str, object]) -> str:
        return str(row.get("name") or row.get("model") or "")

    async def _unload(self, model: str) -> None:
        try:
            response = await self._client.post(
                "/api/chat",
                json={"model": model, "keep_alive": 0, "messages": []},
            )
            response.raise_for_status()
        except httpx.HTTPError as exc:
            raise ModelSwitchError(f"No se pudo solicitar la descarga de '{model}': {type(exc).__name__}") from exc

    async def _switch_to(self, target: str) -> None:
        target_key = _model_key(target)
        running = await self._running()
        old = [
            self._name(row)
            for row in running
            if _model_key(self._name(row)) in self._managed and _model_key(self._name(row)) != target_key
        ]
        if not old and (self._current is None or _model_key(self._current) == target_key):
            self._current = target
            return
        for model in old:
            await self._unload(model)
        if old:
            deadline = asyncio.get_running_loop().time() + self.switch_timeout
            while True:
                still_running = [
                    self._name(row)
                    for row in await self._running()
                    if _model_key(self._name(row)) in self._managed and _model_key(self._name(row)) != target_key
                ]
                if not still_running:
                    break
                if asyncio.get_running_loop().time() >= deadline:
                    raise ModelSwitchError(
                        "Ollama no confirmó la descarga de: " + ", ".join(still_running)
                    )
                await asyncio.sleep(self.poll_interval)
        self._current = target
        if old:
            logger.info("Modelo local descargado antes del cambio a '%s'.", target)

    @asynccontextmanager
    async def lease(self, model: str) -> AsyncIterator[None]:
        """Hold the switch lock across a complete inference, including tool steps."""
        if self._closed:
            raise ModelSwitchError("El coordinador de modelos está cerrado.")
        self.register(model)
        task = asyncio.current_task()
        if task is not None and self._owner_task is task:
            previous = self._current
            self._lease_depth += 1
            try:
                await self._switch_to(model)
                yield
            finally:
                try:
                    if previous and _model_key(previous) != _model_key(model):
                        await self._switch_to(previous)
                finally:
                    self._lease_depth -= 1
            return
        async with self._lock:
            self._owner_task = task
            self._lease_depth = 1
            try:
                await self._switch_to(model)
                yield
            finally:
                self._lease_depth = 0
                self._owner_task = None

    async def unload_all(self) -> list[str]:
        """Unload Sora-managed models while preventing a concurrent inference."""
        if self._closed:
            return []
        async with self._lock:
            rows = await self._running()
            models = [self._name(row) for row in rows if self._name(row)]
            for model in models:
                await self._unload(model)
            if models:
                deadline = asyncio.get_running_loop().time() + self.switch_timeout
                while True:
                    running = [
                        self._name(row)
                        for row in await self._running()
                        if self._name(row)
                    ]
                    if not running:
                        break
                    if asyncio.get_running_loop().time() >= deadline:
                        raise ModelSwitchError("Ollama no confirmó la descarga de: " + ", ".join(running))
                    await asyncio.sleep(self.poll_interval)
            self._current = None
            return models

    async def close(self) -> None:
        if not self._closed:
            self._closed = True
            await self._client.aclose()


_RUNTIMES: dict[str, ModelRuntime] = {}


def get_model_runtime(base_url: str, managed_models: Iterable[str] = ()) -> ModelRuntime:
    key = base_url.rstrip("/")
    runtime = _RUNTIMES.get(key)
    if runtime is None or runtime._closed:
        runtime = ModelRuntime(key, managed_models)
        _RUNTIMES[key] = runtime
    else:
        runtime.register(*managed_models)
    return runtime
