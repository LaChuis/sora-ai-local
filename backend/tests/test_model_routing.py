from __future__ import annotations

import asyncio
import sys
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from brain.model_providers import ModelProviderClient, ProviderError
from brain.model_runtime import ModelRuntime


class _StubProviderClient(ModelProviderClient):
    def __init__(self) -> None:
        self._cooldowns: dict[str, float] = {}
        self.calls: list[str] = []

    async def chat(
        self,
        provider: str,
        model: str,
        messages: Any,
        *,
        base_url: str = "",
        tools: Any = None,
        json_mode: bool = False,
    ) -> dict[str, Any]:
        self.calls.append(provider)
        if provider == "openai":
            raise ProviderError(provider, "authentication_or_access")
        return {"message": {"role": "assistant", "content": "respaldo activo", "tool_calls": []}}


class TestModelRouting(unittest.IsolatedAsyncioTestCase):
    async def test_local_model_switch_waits_for_unload_and_active_lease(self) -> None:
        runtime = ModelRuntime(
            "http://127.0.0.1:11434",
            ("qwen3:4b", "qwen3:14b"),
            switch_timeout=1,
            poll_interval=0.01,
        )
        running: list[str] = []
        events: list[str] = []
        first_entered = asyncio.Event()
        release_first = asyncio.Event()
        second_entered = asyncio.Event()

        async def get_running() -> list[dict[str, object]]:
            return [{"name": name} for name in running]

        async def unload(model: str) -> None:
            events.append("unload:" + model)
            running.remove(model)
            events.append("unloaded:" + model)

        runtime._running = get_running  # type: ignore[method-assign]
        runtime._unload = unload  # type: ignore[method-assign]

        async def use_fast() -> None:
            async with runtime.lease("qwen3:4b"):
                running.append("qwen3:4b")
                first_entered.set()
                await release_first.wait()

        async def use_reasoning() -> None:
            async with runtime.lease("qwen3:14b"):
                self.assertEqual(running, [])
                self.assertEqual(events, ["unload:qwen3:4b", "unloaded:qwen3:4b"])
                second_entered.set()
                running.append("qwen3:14b")

        try:
            first_task = asyncio.create_task(use_fast())
            await first_entered.wait()
            second_task = asyncio.create_task(use_reasoning())
            await asyncio.sleep(0)
            self.assertFalse(second_entered.is_set())
            release_first.set()
            await asyncio.gather(first_task, second_task)
            self.assertTrue(second_entered.is_set())
        finally:
            await runtime.close()
        self.assertTrue(runtime._closed)

    async def test_configured_backup_is_kept_after_non_retryable_primary_failure(self) -> None:
        client = _StubProviderClient()
        primary = {"provider": "openai", "model": "reasoner"}
        backup = {"provider": "openrouter", "model": "backup"}
        messages = [{"role": "user", "content": "plan"}]

        first, first_provider = await client.chat_with_fallback(primary, backup, messages)
        second, second_provider = await client.chat_with_fallback(primary, backup, messages)

        self.assertEqual(first_provider, "openrouter")
        self.assertEqual(second_provider, "openrouter")
        self.assertEqual(first["message"]["content"], "respaldo activo")
        self.assertEqual(second["message"]["content"], "respaldo activo")
        self.assertEqual(client.calls, ["openai", "openrouter", "openrouter"])

    async def test_vision_leases_its_model_and_gaming_uses_coordinator(self) -> None:
        from brain.vram_manager import unload_all_models
        from tools.vision_mss import capturar_y_analizar_pantalla

        class LeaseRecorder:
            def __init__(self) -> None:
                self.models: list[str] = []

            @asynccontextmanager
            async def lease(self, model: str):
                self.models.append(model)
                yield

        class Screenshot:
            size = (2, 2)
            bgra = bytes((0, 0, 0, 255)) * 4

        class Capture:
            monitors = [{}, {}]

            def __enter__(self):
                return self

            def __exit__(self, *args: object) -> None:
                return None

            def grab(self, monitor: object) -> Screenshot:
                return Screenshot()

        class Response:
            status_code = 200

            def raise_for_status(self) -> None:
                return None

            def json(self) -> dict[str, Any]:
                return {"message": {"content": "análisis correcto"}}

        class HttpClient:
            def __init__(self, *args: object, **kwargs: object) -> None:
                return None

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            async def post(self, url: str, json: dict[str, Any]) -> Response:
                self.payload = json
                return Response()

        lease = LeaseRecorder()
        with patch("tools.vision_mss.mss.mss", return_value=Capture()), patch(
            "tools.vision_mss.httpx.AsyncClient", HttpClient
        ):
            result = await capturar_y_analizar_pantalla(
                "describe", "http://ollama.test", "qwen2.5vl:7b", runtime=lease
            )
        self.assertEqual(result, "análisis correcto")
        self.assertEqual(lease.models, ["qwen2.5vl:7b"])

        class GamingRuntime:
            async def unload_all(self) -> list[str]:
                return ["qwen3:4b"]

        unloaded = await unload_all_models("http://ollama.test", GamingRuntime())
        self.assertEqual(unloaded, ["qwen3:4b"])


if __name__ == "__main__":
    unittest.main()
