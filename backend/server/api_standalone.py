"""Servidor HTTP ligero para el selector y asistente de creación de Soras (arranque rápido sin cargar TTS)."""

from __future__ import annotations

import asyncio
import multiprocessing
import os
import sys
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import uvicorn

from config import BASE_DIR, config
from brain.model_runtime import get_model_runtime
from core.feature_flags import FeatureFlagRegistry
from core.win_hardening import attach_self_to_kill_on_close_job
from memory.sora_store import SoraStore, resolve_user_data_dir
from server.http_api import create_sora_api_app


class _LazyTTSProxy:
    """Retrasa la importación pesada de audio.tts hasta que realmente se pruebe una voz."""

    def __init__(self, tts_cfg: Any, loop: asyncio.AbstractEventLoop) -> None:
        self._cfg = tts_cfg
        self._loop = loop
        self._engine: Any = None

    def _get(self) -> Any:
        if self._engine is None:
            from audio.tts import PiperTTSEngine

            self._engine = PiperTTSEngine(self._cfg, loop=self._loop)
        return self._engine

    def __getattr__(self, name: str) -> Any:
        return getattr(self._get(), name)


async def main() -> None:
    flags = FeatureFlagRegistry()
    try:
        store = SoraStore(resolve_user_data_dir(BASE_DIR / "memory"))
    except Exception as exc:
        flags.disable("sora_sqlite_store", str(exc))
        raise

    tts = _LazyTTSProxy(config.tts, loop=asyncio.get_running_loop())
    model_runtime = get_model_runtime(
        config.ollama.base_url,
        (config.ollama.model, config.ollama.router_model, config.ollama.heavy_model, config.ollama.vision_model),
    )

    app = create_sora_api_app(
        store,
        tts,
        ollama_base_url=config.ollama.base_url,
        ollama_model=config.ollama.model,
        num_ctx=config.ollama.num_ctx,
        feature_flags=flags,
        model_runtime=model_runtime,
    )
    port = int(os.environ.get("SORA_API_PORT", "8766"))
    cfg = uvicorn.Config(
        app,
        host=config.ws.host,
        port=port,
        log_level="warning",
        use_colors=False,
        access_log=False,
    )
    server = uvicorn.Server(cfg)

    async def _signal_ready() -> None:
        while not server.started:
            await asyncio.sleep(0.05)
        print(f"SORA_API_READY:{port}", flush=True)

    asyncio.create_task(_signal_ready())
    try:
        await server.serve()
    finally:
        await model_runtime.close()


if __name__ == "__main__":
    multiprocessing.freeze_support()
    try:
        attach_self_to_kill_on_close_job()
    except Exception:
        pass
    asyncio.run(main())
