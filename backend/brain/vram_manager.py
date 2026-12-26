"""Gestor inteligente de VRAM/RAM para modelos locales en Ollama."""

from __future__ import annotations

import logging

import httpx

from brain.model_runtime import ModelRuntime, ModelSwitchError

logger = logging.getLogger(__name__)


async def unload_model(client: httpx.AsyncClient, model: str) -> None:
    """Descarga un modelo específico de VRAM enviando keep_alive: 0."""
    try:
        resp = await client.post(
            "/api/chat",
            json={"model": model, "keep_alive": 0, "messages": []},
        )
        if resp.status_code == 200:
            logger.info("VRAM liberada para modelo '%s' (keep_alive: 0).", model)
    except httpx.HTTPError as exc:
        logger.debug("No se pudo descargar modelo '%s': %s", model, exc)


async def unload_all_models(base_url: str, runtime: ModelRuntime | None = None) -> list[str]:
    """Consulta /api/ps y libera toda la VRAM ocupada por Ollama (ideal para Modo Gaming)."""
    if runtime is not None:
        try:
            return await runtime.unload_all()
        except ModelSwitchError as exc:
            logger.warning("No se confirmó la descarga secuencial para modo Gaming: %s", exc)
            return []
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
            if name:
                await unload_model(client, name)
                unloaded.append(name)
    return unloaded

