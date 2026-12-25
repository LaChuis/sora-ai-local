"""Pruebas unitarias para gestión de VRAM y ciclo de vida en Ollama (KAN-2)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from brain.ollama_client import OllamaClient  # noqa: E402
from brain.vram_manager import (  # noqa: E402
    VramLifecycleManager,
    build_ollama_env,
    calculate_vram_usage_percent,
    compute_adaptive_num_ctx,
)
from config import OllamaConfig, OllamaVramConfig  # noqa: E402
from tools.hardware_profiler import (  # noqa: E402
    ActiveModelInfo,
    ComputeLocation,
    DataState,
    GpuInfo,
    HardwareSnapshot,
    RamInfo,
)
from tools.vision_mss import capturar_y_analizar_pantalla  # noqa: E402


def _make_snapshot(
    *,
    total_mb: int | None = 6144,
    used_mb: int | None = 3072,
    free_mb: int | None = 3072,
    cpu_only: bool = False,
    active_models: tuple[ActiveModelInfo, ...] = (),
) -> HardwareSnapshot:
    if cpu_only or total_mb is None:
        gpus: tuple[GpuInfo, ...] = ()
        gpu_state = DataState.UNSUPPORTED
        gpu_provider = "cpu"
    else:
        gpus = (
            GpuInfo(
                index=0,
                name="NVIDIA GeForce RTX 2060",
                provider="nvidia",
                state=DataState.AVAILABLE,
                total_mb=total_mb,
                used_mb=used_mb,
                free_mb=free_mb,
                utilization_percent=40.0,
            ),
        )
        gpu_state = DataState.AVAILABLE
        gpu_provider = "nvidia"

    return HardwareSnapshot(
        timestamp="2026-12-25T14:00:00Z",
        provider=gpu_provider,
        gpu_state=gpu_state,
        gpus=gpus,
        ram=RamInfo(state=DataState.AVAILABLE, total_mb=16384, used_mb=8192, available_mb=8192, percent=50.0),
        ollama_state=DataState.AVAILABLE,
        active_models=active_models,
    )


class TestOllamaVramEnv(unittest.TestCase):
    def test_build_ollama_env_sets_defaults_and_removes_max_vram(self) -> None:
        base = {"PATH": "C:\\Windows", "OLLAMA_MAX_VRAM": "4294967296"}
        env = build_ollama_env(OllamaVramConfig(), base)
        self.assertEqual(env["OLLAMA_FLASH_ATTENTION"], "1")
        self.assertEqual(env["OLLAMA_KV_CACHE_TYPE"], "q8_0")
        self.assertEqual(env["OLLAMA_MAX_LOADED_MODELS"], "1")
        self.assertEqual(env["OLLAMA_NUM_PARALLEL"], "1")
        self.assertEqual(env["OLLAMA_GPU_OVERHEAD"], "1073741824")
        self.assertNotIn("OLLAMA_MAX_VRAM", env)


class TestAdaptiveNumCtx(unittest.TestCase):
    def test_reduces_num_ctx_when_free_vram_is_tight_before_load(self) -> None:
        snap = _make_snapshot(total_mb=6144, used_mb=4600, free_mb=1544)
        self.assertEqual(compute_adaptive_num_ctx(snap, base_num_ctx=4096, model_name="qwen3:4b"), 1024)

    def test_keeps_base_num_ctx_when_model_already_loaded_with_kv_headroom(self) -> None:
        model = ActiveModelInfo(
            name="qwen3:4b",
            size_bytes=2_700_000_000,
            size_vram_bytes=2_700_000_000,
            location=ComputeLocation.GPU,
        )
        snap = _make_snapshot(total_mb=6144, used_mb=3800, free_mb=2344, active_models=(model,))
        self.assertEqual(compute_adaptive_num_ctx(snap, base_num_ctx=4096, model_name="qwen3:4b"), 4096)

    def test_caps_num_ctx_when_offloading_detected(self) -> None:
        model = ActiveModelInfo(
            name="qwen3:4b",
            size_bytes=3_000_000_000,
            size_vram_bytes=2_000_000_000,
            location=ComputeLocation.MIXED,
        )
        snap = _make_snapshot(total_mb=6144, used_mb=5500, free_mb=644, active_models=(model,))
        self.assertEqual(compute_adaptive_num_ctx(snap, base_num_ctx=4096, model_name="qwen3:4b"), 1024)

    def test_cpu_only_caps_num_ctx_at_2048(self) -> None:
        snap = _make_snapshot(cpu_only=True)
        self.assertEqual(compute_adaptive_num_ctx(snap, base_num_ctx=4096, model_name="qwen3:4b"), 2048)


class TestVramLifecycleEviction(unittest.IsolatedAsyncioTestCase):
    async def test_evicts_idle_models_above_92_percent_and_respects_busy(self) -> None:
        now = 100.0
        unloaded_calls: list[list[str]] = []

        async def fake_unload(_base_url: str, models: list[str] | tuple[str, ...]) -> list[str]:
            unloaded_calls.append(list(models))
            return list(models)

        mgr = VramLifecycleManager(
            "http://127.0.0.1:11434",
            primary_model="qwen3:4b",
            base_num_ctx=4096,
            vram_threshold_percent=92.0,
            eviction_cooldown_seconds=45.0,
            clock=lambda: now,
            unload_fn=fake_unload,
        )
        chat_model = ActiveModelInfo(name="qwen3:4b", location=ComputeLocation.GPU)
        vision_model = ActiveModelInfo(name="qwen2.5-vl:7b", location=ComputeLocation.GPU)
        snap = _make_snapshot(
            total_mb=6144,
            used_mb=5750,  # 93.6%
            free_mb=394,
            active_models=(chat_model, vision_model),
        )
        self.assertEqual(calculate_vram_usage_percent(snap), 93.6)

        mgr.mark_busy("qwen3:4b")
        evicted = await mgr.maybe_evict_idle_models(snap)
        self.assertEqual(evicted, ["qwen2.5-vl:7b"])
        self.assertEqual(unloaded_calls, [["qwen2.5-vl:7b"]])

        # Cooldown evita descargas repetidas inmediatas
        now = 110.0
        self.assertEqual(await mgr.maybe_evict_idle_models(snap), [])

        # Bajo 92% no descarga nada
        now = 200.0
        mgr.mark_idle("qwen3:4b")
        ok_snap = _make_snapshot(total_mb=6144, used_mb=5000, free_mb=1144, active_models=(chat_model,))
        self.assertEqual(await mgr.maybe_evict_idle_models(ok_snap), [])


class TestKeepAliveZeroAndClientIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_vision_uses_keep_alive_zero(self) -> None:
        captured: dict[str, object] = {}

        class FakeResp:
            status_code = 200

            def raise_for_status(self) -> None:
                return None

            def json(self) -> dict[str, object]:
                return {"message": {"content": "Veo un escritorio."}}

        class FakeAsyncClient:
            def __init__(self, *args: object, **kwargs: object) -> None:
                pass

            async def __aenter__(self) -> FakeAsyncClient:
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            async def post(self, url: str, json: dict[str, object]) -> FakeResp:
                captured["url"] = url
                captured["json"] = json
                return FakeResp()

        from PIL import Image

        fake_img = Image.new("RGB", (64, 64), color="white")
        with (
            patch("tools.vision_mss.mss.mss", side_effect=RuntimeError("no display")),
            patch("PIL.ImageGrab.grab", return_value=fake_img),
            patch("tools.vision_mss.httpx.AsyncClient", FakeAsyncClient),
        ):
            res = await capturar_y_analizar_pantalla("qué hay", "http://127.0.0.1:11434", "qwen2.5-vl:7b")

        self.assertEqual(res, "Veo un escritorio.")
        self.assertEqual(captured["json"]["keep_alive"], 0)  # type: ignore[index]

    async def test_ollama_client_uses_dynamic_num_ctx_provider(self) -> None:
        client = OllamaClient(
            OllamaConfig(num_ctx=4096),
            num_ctx_provider=lambda: 2048,
        )
        fake_resp = MagicMock()
        fake_resp.raise_for_status = MagicMock()
        fake_resp.json = MagicMock(return_value={"message": {"content": "ok"}})
        client._client.post = AsyncMock(return_value=fake_resp)

        await client._post_chat([{"role": "user", "content": "hola"}], use_tools=False, model="qwen3:4b")
        sent_payload = client._client.post.call_args.kwargs["json"]
        self.assertEqual(sent_payload["options"]["num_ctx"], 2048)
        await client.close()


if __name__ == "__main__":
    unittest.main()
