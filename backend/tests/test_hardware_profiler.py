"""Pruebas KAN-1: perfilado de VRAM/RAM, Ollama, alertas y ciclo de vida."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import threading
import unittest
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from tools.hardware_profiler import (
    ActiveModelInfo,
    ComputeLocation,
    DataState,
    GpuInfo,
    GpuProbeResult,
    HardwareProfiler,
    OllamaProbe,
    RamInfo,
    classify_model_location,
    detect_supported_providers,
    fetch_ollama_models,
    parse_nvidia_smi_output,
    parse_ollama_ps_output,
    parse_processor_field,
    parse_rocm_smi_json,
    probe_gpus,
    query_ollama_ps_fallback,
    read_ram_info,
)

RTX_2060_LINE = "0, NVIDIA GeForce RTX 2060, 6144, 2048, 4096, 35"
RTX_3050_LINE = "0, NVIDIA GeForce RTX 3050, 4096, 1024, 3072, 12"
RTX_4060_LINE = "0, NVIDIA GeForce RTX 4060, 8192, 3000, 5192, 25"


class _FakeCompleted:
    def __init__(self, stdout: str = "", stderr: str = "", returncode: int = 0) -> None:
        self.stdout = stdout
        self.stderr = stderr
        self.returncode = returncode


def _which_only(*names: str):
    allowed = {name.lower() for name in names}

    def _which(name: str) -> str | None:
        normalized = name.lower()
        if normalized in allowed:
            return f"C:/fake/{normalized}.exe"
        return None

    return _which


def _gpu_probe_available(
    name: str = "NVIDIA GeForce RTX 2060",
    total_mb: int = 6144,
    used_mb: int = 2048,
    free_mb: int = 4096,
) -> GpuProbeResult:
    return GpuProbeResult(
        provider="nvidia",
        state=DataState.AVAILABLE,
        gpus=(
            GpuInfo(
                index=0,
                name=name,
                provider="nvidia",
                state=DataState.AVAILABLE,
                total_mb=total_mb,
                used_mb=used_mb,
                free_mb=free_mb,
                utilization_percent=20.0,
            ),
        ),
        supports=("vulkan",),
    )


def _ram_available() -> RamInfo:
    return RamInfo(
        state=DataState.AVAILABLE,
        total_mb=16000,
        used_mb=8000,
        available_mb=8000,
        percent=50.0,
    )


class TestNvidiaAndHardwareDetection(unittest.TestCase):
    def test_fixtures_4gb_6gb_8gb_rtx2060(self) -> None:
        cases = [
            (RTX_3050_LINE, "NVIDIA GeForce RTX 3050", 4096, 1024, 3072),
            (RTX_2060_LINE, "NVIDIA GeForce RTX 2060", 6144, 2048, 4096),
            (RTX_4060_LINE, "NVIDIA GeForce RTX 4060", 8192, 3000, 5192),
        ]
        for line, expected_name, total, used, free in cases:
            with self.subTest(gpu=expected_name):
                gpus = parse_nvidia_smi_output(line)
                self.assertEqual(len(gpus), 1)
                gpu = gpus[0]
                self.assertEqual(gpu.state, DataState.AVAILABLE)
                self.assertEqual(gpu.name, expected_name)
                self.assertEqual((gpu.total_mb, gpu.used_mb, gpu.free_mb), (total, used, free))
                self.assertEqual(gpu.budget_mb, free)
                self.assertEqual(gpu.reason, "")

                snapshot_profiler = HardwareProfiler(
                    gpu_probe=lambda line=line: probe_gpus(
                        which=_which_only("nvidia-smi"),
                        run=lambda args, **kwargs: _FakeCompleted(stdout=line),
                    ),
                    ram_probe=_ram_available,
                    ollama_fetch=self._empty_ollama_fetch,
                )
                snapshot = asyncio.run(snapshot_profiler.poll_once())
                self.assertEqual(snapshot.provider, "nvidia")
                self.assertEqual(snapshot.gpu_state, DataState.AVAILABLE)
                self.assertFalse(snapshot.cpu_only)
                self.assertEqual(snapshot.gpus[0].budget_mb, free)
                self.assertEqual(snapshot.free_vram_mb_summary, free)
                self.assertEqual(snapshot.ram.available_mb, 8000)

    async def _empty_ollama_fetch(self) -> OllamaProbe:
        return OllamaProbe(DataState.AVAILABLE, models=())

    def test_budget_uses_driver_free_memory_as_budget(self) -> None:
        # El driver puede reservar memoria: libre != total - usada. El presupuesto es libre.
        line = "0, NVIDIA GeForce RTX 2060, 6144, 1000, 5000, 10"
        gpu = parse_nvidia_smi_output(line)[0]
        self.assertEqual(gpu.total_mb, 6144)
        self.assertEqual(gpu.used_mb, 1000)
        self.assertEqual(gpu.free_mb, 5000)
        self.assertEqual(gpu.budget_mb, 5000)

    def test_incomplete_data_is_error_not_zero(self) -> None:
        line = "0, NVIDIA GeForce RTX 2060, 6144, [N/A], [N/A], 10"
        gpu = parse_nvidia_smi_output(line)[0]
        self.assertEqual(gpu.state, DataState.ERROR)
        self.assertEqual(gpu.total_mb, 6144)
        self.assertIsNone(gpu.used_mb)
        self.assertIsNone(gpu.free_mb)
        self.assertIsNone(gpu.budget_mb)
        self.assertIn("incompleto", gpu.reason)

    def test_missing_free_derived_from_total_and_used_with_reason(self) -> None:
        line = "0, NVIDIA GeForce RTX 4090, 24576, 4096, [N/A], 5"
        gpu = parse_nvidia_smi_output(line)[0]
        self.assertEqual(gpu.state, DataState.AVAILABLE)
        self.assertEqual(gpu.free_mb, 20480)
        self.assertIn("calculada", gpu.reason)

    def test_multi_gpu_preserves_partial_errors(self) -> None:
        output = "\n".join(
            [
                RTX_2060_LINE,
                "1, NVIDIA GeForce RTX 3060, [N/A], [N/A], [N/A], 0",
                RTX_4060_LINE.replace("0,", "2,", 1),
            ]
        )
        result = probe_gpus(
            which=_which_only("nvidia-smi"),
            run=lambda args, **kwargs: _FakeCompleted(stdout=output),
        )
        self.assertEqual(result.provider, "nvidia")
        self.assertEqual(result.state, DataState.AVAILABLE)
        self.assertEqual(len(result.gpus), 3)
        self.assertEqual(result.gpus[0].state, DataState.AVAILABLE)
        self.assertEqual(result.gpus[1].state, DataState.ERROR)
        self.assertIsNone(result.gpus[1].free_mb)
        self.assertIsNone(result.gpus[1].budget_mb)
        self.assertEqual(result.gpus[2].state, DataState.AVAILABLE)
        self.assertTrue(any("incompleto" in reason for reason in result.reasons))

        profiler = HardwareProfiler(
            gpu_probe=lambda: result,
            ram_probe=_ram_available,
            ollama_fetch=self._empty_ollama_fetch,
        )
        snapshot = asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshot.gpus), 3)
        self.assertEqual(snapshot.gpus[1].state, DataState.ERROR)
        # Solo se suman como resumen las GPU disponibles; el dispositivo con error sigue visible.
        self.assertEqual(snapshot.free_vram_mb_summary, 4096 + 5192)
        data = snapshot.to_dict()
        self.assertEqual(len(data["gpus"]), 3)
        self.assertEqual(data["gpus"][1]["state"], "error")
        self.assertIsNone(data["gpus"][1]["budget_mb"])

    def test_no_dedicated_gpu_cpu_only_with_vulkan_detection(self) -> None:
        result = probe_gpus(which=_which_only("vulkaninfo"))
        self.assertEqual(result.provider, "cpu")
        self.assertEqual(result.state, DataState.UNSUPPORTED)
        self.assertEqual(result.gpus, ())
        self.assertEqual(result.supports, ("vulkan",))
        self.assertIn("CPU-only", result.reasons[0])
        self.assertIn("vulkan", result.reasons[0])

        async def _cpu_model() -> OllamaProbe:
            return OllamaProbe(
                DataState.AVAILABLE,
                models=(ActiveModelInfo("tiny:1b", 1_000_000, 0, ComputeLocation.CPU, "size_vram=0"),),
            )

        profiler = HardwareProfiler(
            gpu_probe=lambda: probe_gpus(which=_which_only("vulkaninfo")),
            ram_probe=_ram_available,
            ollama_fetch=_cpu_model,
        )
        snapshot = asyncio.run(profiler.poll_once())
        self.assertTrue(snapshot.cpu_only)
        self.assertEqual(snapshot.provider, "cpu")
        self.assertEqual(snapshot.gpu_state, DataState.UNSUPPORTED)
        self.assertEqual(snapshot.ram.available_mb, 8000)
        self.assertEqual(snapshot.active_models[0].location, ComputeLocation.CPU)

    def test_detects_rocm_and_vulkan_tools_without_assuming(self) -> None:
        self.assertEqual(detect_supported_providers(which=lambda name: None), ())
        supports = detect_supported_providers(which=_which_only("rocm-smi", "vulkaninfo"))
        self.assertEqual(supports, ("rocm", "vulkan"))

    def test_rocm_provider_parse_and_probe(self) -> None:
        payload = {
            "card0": {
                "VRAM Total Memory (B)": str(8 * 1024 * 1024 * 1024),
                "VRAM Total Used Memory (B)": str(2 * 1024 * 1024 * 1024),
            }
        }
        gpus = parse_rocm_smi_json(payload)
        self.assertEqual(len(gpus), 1)
        self.assertEqual(gpus[0].provider, "rocm")
        self.assertEqual(gpus[0].state, DataState.AVAILABLE)
        self.assertEqual((gpus[0].total_mb, gpus[0].used_mb, gpus[0].free_mb), (8192, 2048, 6144))

        def _run(args, **kwargs):
            self.assertIn("rocm-smi", args[0])
            return _FakeCompleted(stdout=json.dumps(payload))

        result = probe_gpus(which=_which_only("rocm-smi"), run=_run)
        self.assertEqual(result.provider, "rocm")
        self.assertEqual(result.state, DataState.AVAILABLE)
        self.assertEqual(result.gpus[0].free_mb, 6144)

    def test_missing_command_timeout_and_permission_are_recoverable(self) -> None:
        which_nvidia = _which_only("nvidia-smi")

        def _raise_fnf(args, **kwargs):
            raise FileNotFoundError("nvidia-smi")

        result = probe_gpus(which=which_nvidia, run=_raise_fnf)
        self.assertEqual(result.provider, "nvidia")
        self.assertEqual(result.state, DataState.ERROR)
        self.assertIn("no encontrado", result.reasons[0])

        def _raise_timeout(args, **kwargs):
            raise subprocess.TimeoutExpired(cmd=args, timeout=1)

        result = probe_gpus(which=which_nvidia, run=_raise_timeout)
        self.assertEqual(result.state, DataState.ERROR)
        self.assertIn("tiempo de espera", result.reasons[0])

        def _raise_permission(args, **kwargs):
            raise PermissionError("denegado")

        result = probe_gpus(which=which_nvidia, run=_raise_permission)
        self.assertEqual(result.state, DataState.ERROR)
        self.assertIn("permiso denegado", result.reasons[0])

    def test_external_commands_use_no_window_and_no_shell(self) -> None:
        captured: list[dict] = []

        def _run(args, **kwargs):
            captured.append({"args": list(args), "kwargs": dict(kwargs)})
            if any("rocm-smi" in str(part).lower() for part in args):
                return _FakeCompleted(stdout=json.dumps({"card0": {}}))
            return _FakeCompleted(stdout=RTX_2060_LINE)

        probe_gpus(which=_which_only("nvidia-smi", "rocm-smi"), run=_run)
        query_ollama_ps_fallback(
            which=_which_only("ollama"),
            run=lambda args, **kwargs: (
                captured.append({"args": list(args), "kwargs": dict(kwargs)})
                or _FakeCompleted(stdout="NAME ID SIZE PROCESSOR UNTIL\nqwen3:4b a 1GB 100% GPU now\n")
            ),
        )
        self.assertGreaterEqual(len(captured), 2)
        for call in captured:
            self.assertIs(call["kwargs"].get("shell"), False)
            self.assertTrue(call["kwargs"].get("capture_output"))
            self.assertTrue(call["kwargs"].get("text"))
            self.assertIsNotNone(call["kwargs"].get("timeout"))
            if os.name == "nt":
                self.assertEqual(call["kwargs"].get("creationflags"), subprocess.CREATE_NO_WINDOW)
        self.assertIn("nvidia-smi", " ".join(captured[0]["args"]).lower())
        self.assertEqual(captured[0]["args"][1], "--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu")
        self.assertEqual(captured[0]["args"][2], "--format=csv,noheader,nounits")
        self.assertTrue(any("ollama" in call["args"][0].lower() for call in captured))

    def test_read_ram_info_partial_error_is_not_zero(self) -> None:
        ram = read_ram_info(mem_reader=lambda: SimpleNamespace(total=None, used=None, available=None, percent=None))
        self.assertEqual(ram.state, DataState.ERROR)
        self.assertIsNone(ram.available_mb)
        self.assertIsNotNone(ram.reason)

        def _boom():
            raise RuntimeError("sin acceso")

        ram = read_ram_info(mem_reader=_boom)
        self.assertEqual(ram.state, DataState.ERROR)
        self.assertIn("sin acceso", ram.reason)


def _formatted_ps_table(rows: list[list[str]]) -> str:
    headers = ["NAME", "ID", "SIZE", "PROCESSOR", "CONTEXT", "RUNNER", "UNTIL"]
    all_rows = [headers, *rows]
    widths = [max(len(row[index]) for row in all_rows) + 2 for index in range(len(headers))]

    def _format(row: list[str]) -> str:
        return "".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip()

    return "\n".join(_format(row) for row in all_rows)


class TestOllamaProfiling(unittest.TestCase):
    def _fetch(self, handler, **kwargs):
        transport = httpx.MockTransport(handler)
        return asyncio.run(
            fetch_ollama_models(
                "http://127.0.0.1:19999",
                0.5,
                transport=transport,
                ps_fallback=None,
                **kwargs,
            )
        )

    def test_ps_payload_classifies_gpu_cpu_mixed_unknown(self) -> None:
        requests: list[httpx.Request] = []

        def _handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "models": [
                        {"name": "gpu:1b", "size": 4_000_000_000, "size_vram": 4_000_000_000},
                        {"name": "mixto:8b", "size": 8_000_000_000, "size_vram": 4_000_000_000},
                        {"name": "cpu:1b", "size": 1_000_000_000, "size_vram": 0},
                        {"name": "raro:1b", "size": 2_000_000_000},
                    ]
                },
            )

        probe = self._fetch(_handler)
        self.assertEqual(probe.state, DataState.AVAILABLE)
        locations = {model.name: model.location for model in probe.models}
        self.assertEqual(locations["gpu:1b"], ComputeLocation.GPU)
        self.assertEqual(locations["mixto:8b"], ComputeLocation.MIXED)
        self.assertEqual(locations["cpu:1b"], ComputeLocation.CPU)
        self.assertEqual(locations["raro:1b"], ComputeLocation.UNKNOWN)
        unknown = next(model for model in probe.models if model.name == "raro:1b")
        self.assertIn("size_vram", unknown.reason)
        # Solo lectura: una única consulta GET a /api/ps, sin POST ni descarga.
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].method, "GET")
        self.assertEqual(requests[0].url.path, "/api/ps")
        self.assertEqual(requests[0].url.port, 19999)

    def test_processor_and_ollama_ps_table_parsing(self) -> None:
        self.assertEqual(parse_processor_field("100% GPU")[0], ComputeLocation.GPU)
        self.assertEqual(parse_processor_field("100% CPU")[0], ComputeLocation.CPU)
        self.assertEqual(parse_processor_field("48%/52% CPU/GPU")[0], ComputeLocation.MIXED)
        self.assertEqual(parse_processor_field("45% CPU / 55% GPU")[0], ComputeLocation.MIXED)
        self.assertEqual(parse_processor_field("0% GPU / 100% CPU")[0], ComputeLocation.CPU)
        self.assertEqual(parse_processor_field("NPU")[0], ComputeLocation.UNKNOWN)
        self.assertEqual(parse_processor_field("")[0], ComputeLocation.UNKNOWN)

        output = _formatted_ps_table(
            [
                ["qwen3:4b", "abc123", "2.6 GB", "100% GPU", "4096", "cuda", "4 minutes"],
                ["llama3:8b", "def456", "4.7 GB", "48%/52% CPU/GPU", "4096", "cuda", "5 minutes"],
                ["tiny:1b", "ghi789", "0.8 GB", "100% CPU", "2048", "cpu", "2 minutes"],
            ]
        )
        parsed = parse_ollama_ps_output(output)
        self.assertEqual(parsed["qwen3:4b"][0], ComputeLocation.GPU)
        self.assertEqual(parsed["llama3:8b"][0], ComputeLocation.MIXED)
        self.assertEqual(parsed["tiny:1b"][0], ComputeLocation.CPU)
        self.assertEqual(parse_ollama_ps_output("sin encabezado"), {})

    def test_missing_size_vram_uses_controlled_ollama_ps_fallback(self) -> None:
        def _handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"models": [{"name": "llama3:8b", "size": 8_000_000_000}]},
            )

        def _fallback():
            return (
                {"llama3:8b": (ComputeLocation.MIXED, "48%/52% CPU/GPU", "ollama ps PROCESSOR='48%/52% CPU/GPU'")},
                "",
            )

        transport = httpx.MockTransport(_handler)
        probe = asyncio.run(
            fetch_ollama_models(
                "http://127.0.0.1:11434",
                0.5,
                transport=transport,
                ps_fallback=_fallback,
            )
        )
        model = probe.models[0]
        self.assertEqual(model.location, ComputeLocation.MIXED)
        self.assertEqual(model.processor, "48%/52% CPU/GPU")
        self.assertIn("ollama ps", model.reason)

        unknown_probe = self._fetch(_handler)
        self.assertEqual(unknown_probe.models[0].location, ComputeLocation.UNKNOWN)

    def test_invalid_json_and_structure_and_http_failure(self) -> None:
        invalid_json = self._fetch(lambda request: httpx.Response(200, text="no-json"))
        self.assertEqual(invalid_json.state, DataState.ERROR)
        self.assertIn("JSON no válido", invalid_json.reason)

        invalid_structure = self._fetch(lambda request: httpx.Response(200, json={"models": "nope"}))
        self.assertEqual(invalid_structure.state, DataState.ERROR)
        self.assertIn("models", invalid_structure.reason)

        not_object = self._fetch(lambda request: httpx.Response(200, json=["x"]))
        self.assertEqual(not_object.state, DataState.ERROR)
        self.assertIn("objeto JSON", not_object.reason)

        http_failure = self._fetch(lambda request: httpx.Response(503, text="busy"))
        self.assertEqual(http_failure.state, DataState.ERROR)
        self.assertIn("HTTP 503", http_failure.reason)

        def _connection_error(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("conexión rechazada", request=request)

        unavailable = self._fetch(_connection_error)
        self.assertEqual(unavailable.state, DataState.UNAVAILABLE)
        self.assertIn("No se pudo conectar", unavailable.reason)

        def _timeout(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("timeout", request=request)

        timed_out = self._fetch(_timeout)
        self.assertEqual(timed_out.state, DataState.ERROR)
        self.assertIn("Tiempo de espera", timed_out.reason)

    def test_empty_models_payload_is_available_and_idle(self) -> None:
        probe = self._fetch(lambda request: httpx.Response(200, json={"models": []}))
        self.assertEqual(probe.state, DataState.AVAILABLE)
        self.assertEqual(probe.models, ())

    def test_classify_model_location_edge_cases(self) -> None:
        self.assertEqual(classify_model_location(100, None)[0], ComputeLocation.UNKNOWN)
        self.assertEqual(classify_model_location(None, 0)[0], ComputeLocation.CPU)
        self.assertEqual(classify_model_location(None, 50)[0], ComputeLocation.UNKNOWN)
        self.assertEqual(classify_model_location(0, 50)[0], ComputeLocation.UNKNOWN)
        self.assertEqual(classify_model_location(100, 100)[0], ComputeLocation.GPU)
        self.assertEqual(classify_model_location(100, 50)[0], ComputeLocation.MIXED)


class TestHardwareProfilerBehaviour(unittest.TestCase):
    def test_alert_on_mixed_and_cpu_offload_change_and_cooldown(self) -> None:
        clock = {"mono": 100.0}
        snapshots: list = []
        alerts: list = []
        current = {
            "probe": OllamaProbe(
                DataState.AVAILABLE,
                models=(
                    ActiveModelInfo(
                        "llama3:8b",
                        8_000_000_000,
                        4_000_000_000,
                        ComputeLocation.MIXED,
                        "parte en RAM",
                    ),
                    ActiveModelInfo("tiny:1b", 1_000_000_000, 0, ComputeLocation.CPU, "size_vram=0"),
                ),
            )
        }

        async def _fetch() -> OllamaProbe:
            return current["probe"]

        async def _on_snapshot(snapshot) -> None:
            snapshots.append(snapshot)

        async def _on_alert(alert) -> None:
            alerts.append(alert)

        profiler = HardwareProfiler(
            active_interval=5.0,
            idle_interval=30.0,
            report_interval=60.0,
            alert_cooldown=300.0,
            gpu_probe=_gpu_probe_available,
            ram_probe=_ram_available,
            ollama_fetch=_fetch,
            on_snapshot=_on_snapshot,
            on_alert=_on_alert,
            now=lambda: datetime(2026, 12, 21, 12, 0, tzinfo=UTC),
            monotonic=lambda: clock["mono"],
        )

        first = asyncio.run(profiler.poll_once())
        self.assertEqual(first.active_models[0].location, ComputeLocation.MIXED)
        self.assertTrue(first.has_offloaded_models)
        self.assertEqual(len(snapshots), 1)
        self.assertEqual(len(alerts), 1)
        self.assertIn("RAM", alerts[0].message)
        self.assertIn("llama3:8b", alerts[0].message)
        self.assertIn("tiny:1b", alerts[0].message)
        self.assertEqual(alerts[0].timestamp, "2026-12-21T12:00:00+00:00")

        # Misma muestra dentro del enfriamiento: no repite alerta ni snapshot.
        clock["mono"] = 105.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshots), 1)
        self.assertEqual(len(alerts), 1)

        # Mismo estado tras el enfriamiento: la alerta se repite una vez.
        clock["mono"] = 405.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(alerts), 2)

        # Cambia a GPU completa: sin alerta y se reinicia el estado.
        current["probe"] = OllamaProbe(
            DataState.AVAILABLE,
            models=(ActiveModelInfo("llama3:8b", 8_000_000_000, 8_000_000_000, ComputeLocation.GPU),),
        )
        clock["mono"] = 406.0
        snapshot = asyncio.run(profiler.poll_once())
        self.assertFalse(snapshot.has_offloaded_models)
        self.assertEqual(len(alerts), 2)

        # Vuelve el offload: al cambiar el estado alerta de inmediato.
        current["probe"] = OllamaProbe(
            DataState.AVAILABLE,
            models=(ActiveModelInfo("llama3:8b", 8_000_000_000, 4_000_000_000, ComputeLocation.MIXED),),
        )
        clock["mono"] = 407.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(alerts), 3)

    def test_publishes_only_changes_or_report_interval(self) -> None:
        clock = {"mono": 0.0}
        snapshots: list = []
        state = {"free": 4096}

        def _gpu():
            return _gpu_probe_available(free_mb=state["free"])

        async def _on_snapshot(snapshot) -> None:
            snapshots.append(snapshot)

        async def _no_models() -> OllamaProbe:
            return OllamaProbe(DataState.AVAILABLE, models=())

        profiler = HardwareProfiler(
            report_interval=60.0,
            gpu_refresh_interval=0.0,
            gpu_probe=_gpu,
            ram_probe=_ram_available,
            ollama_fetch=_no_models,
            on_snapshot=_on_snapshot,
            monotonic=lambda: clock["mono"],
            now=lambda: datetime(2026, 12, 21, tzinfo=UTC),
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshots), 1)
        self.assertEqual(profiler.current_interval, 30.0)

        clock["mono"] = 30.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshots), 1)

        clock["mono"] = 60.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshots), 2)

        state["free"] = 3500
        clock["mono"] = 61.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(snapshots), 3)
        self.assertEqual(snapshots[-1].gpus[0].free_mb, 3500)

    def test_adaptive_interval_active_idle_and_error_backoff(self) -> None:
        clock = {"mono": 0.0}
        current = {"probe": OllamaProbe(DataState.AVAILABLE, models=())}

        async def _fetch() -> OllamaProbe:
            return current["probe"]

        profiler = HardwareProfiler(
            active_interval=5.0,
            idle_interval=30.0,
            max_interval=120.0,
            error_backoff=2.0,
            error_backoff_threshold=3,
            report_interval=10_000.0,
            gpu_probe=_gpu_probe_available,
            ram_probe=_ram_available,
            ollama_fetch=_fetch,
            monotonic=lambda: clock["mono"],
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual(profiler.current_interval, 30.0)
        self.assertEqual(profiler.consecutive_errors, 0)

        current["probe"] = OllamaProbe(
            DataState.AVAILABLE,
            models=(ActiveModelInfo("gpu:1b", 1_000_000, 1_000_000, ComputeLocation.GPU),),
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual(profiler.current_interval, 5.0)

        async def _failing_fetch() -> OllamaProbe:
            raise RuntimeError("ollama no responde")

        failing = HardwareProfiler(
            active_interval=5.0,
            idle_interval=30.0,
            max_interval=120.0,
            error_backoff=2.0,
            error_backoff_threshold=3,
            gpu_probe=_gpu_probe_available,
            ram_probe=_ram_available,
            ollama_fetch=_failing_fetch,
            monotonic=lambda: clock["mono"],
        )
        for expected_errors in (1, 2):
            asyncio.run(failing.poll_once())
            self.assertEqual(failing.current_interval, 30.0)
            self.assertEqual(failing.consecutive_errors, expected_errors)
        asyncio.run(failing.poll_once())
        self.assertEqual(failing.consecutive_errors, 3)
        self.assertEqual(failing.current_interval, 60.0)
        asyncio.run(failing.poll_once())
        self.assertEqual(failing.current_interval, 120.0)
        asyncio.run(failing.poll_once())
        self.assertEqual(failing.current_interval, 120.0)

        # Un ciclo correcto reinicia el backoff y vuelve al intervalo base.
        current["probe"] = OllamaProbe(DataState.AVAILABLE, models=())
        failing._ollama_fetch = _fetch
        asyncio.run(failing.poll_once())
        self.assertEqual(failing.consecutive_errors, 0)
        self.assertEqual(failing.current_interval, 30.0)

    def test_reads_run_outside_event_loop_thread(self) -> None:
        main_thread = threading.get_ident()
        probe_threads: list[int] = []

        def _gpu():
            probe_threads.append(threading.get_ident())
            return _gpu_probe_available()

        def _ram():
            probe_threads.append(threading.get_ident())
            return _ram_available()

        async def _fetch() -> OllamaProbe:
            probe_threads.append(threading.get_ident())
            return OllamaProbe(DataState.AVAILABLE, models=())

        profiler = HardwareProfiler(
            gpu_probe=_gpu,
            ram_probe=_ram,
            ollama_fetch=_fetch,
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual(len(probe_threads), 3)
        self.assertEqual(sum(1 for thread_id in probe_threads if thread_id != main_thread), 2)
        self.assertEqual(sum(1 for thread_id in probe_threads if thread_id == main_thread), 1)

    def test_monitor_loop_cancels_cleanly(self) -> None:
        snapshots: list = []

        async def _on_snapshot(snapshot) -> None:
            snapshots.append(snapshot)

        async def _no_models() -> OllamaProbe:
            return OllamaProbe(DataState.AVAILABLE, models=())

        profiler = HardwareProfiler(
            active_interval=0.01,
            idle_interval=0.01,
            report_interval=0.01,
            gpu_probe=_gpu_probe_available,
            ram_probe=_ram_available,
            ollama_fetch=_no_models,
            on_snapshot=_on_snapshot,
        )

        async def _run() -> bool:
            task = asyncio.create_task(profiler.monitor_loop())
            await asyncio.sleep(0.05)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            return task.cancelled()

        cancelled = asyncio.run(_run())
        self.assertTrue(cancelled)
        self.assertGreaterEqual(len(snapshots), 1)
        self.assertIsNotNone(profiler.last_snapshot)

    def test_gpu_probe_cache_keeps_active_polling_cheap(self) -> None:
        clock = {"mono": 0.0}
        gpu_calls = {"count": 0}
        ollama_calls = {"count": 0}

        def _gpu():
            gpu_calls["count"] += 1
            return _gpu_probe_available()

        async def _active_models() -> OllamaProbe:
            ollama_calls["count"] += 1
            return OllamaProbe(
                DataState.AVAILABLE,
                models=(ActiveModelInfo("gpu:1b", 1_000_000, 1_000_000, ComputeLocation.GPU),),
            )

        profiler = HardwareProfiler(
            active_interval=5.0,
            idle_interval=30.0,
            gpu_refresh_interval=60.0,
            report_interval=600.0,
            gpu_probe=_gpu,
            ram_probe=_ram_available,
            ollama_fetch=_active_models,
            monotonic=lambda: clock["mono"],
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual((gpu_calls["count"], ollama_calls["count"]), (1, 1))
        self.assertEqual(profiler.current_interval, 5.0)

        clock["mono"] = 5.0
        asyncio.run(profiler.poll_once())
        self.assertEqual((gpu_calls["count"], ollama_calls["count"]), (1, 2))

        clock["mono"] = 59.0
        asyncio.run(profiler.poll_once())
        self.assertEqual((gpu_calls["count"], ollama_calls["count"]), (1, 3))

        clock["mono"] = 60.0
        asyncio.run(profiler.poll_once())
        self.assertEqual((gpu_calls["count"], ollama_calls["count"]), (2, 4))

    def test_model_activity_change_refreshes_gpu_before_interval(self) -> None:
        clock = {"mono": 0.0}
        gpu_calls = {"count": 0}
        active = {"models": ()}

        def _gpu():
            gpu_calls["count"] += 1
            return _gpu_probe_available()

        async def _fetch() -> OllamaProbe:
            return OllamaProbe(DataState.AVAILABLE, models=active["models"])

        profiler = HardwareProfiler(
            active_interval=5.0,
            idle_interval=30.0,
            gpu_refresh_interval=90.0,
            gpu_probe=_gpu,
            ram_probe=_ram_available,
            ollama_fetch=_fetch,
            monotonic=lambda: clock["mono"],
        )
        asyncio.run(profiler.poll_once())
        self.assertEqual(gpu_calls["count"], 1)

        active["models"] = (
            ActiveModelInfo("llama3:8b", 8_000_000_000, 4_000_000_000, ComputeLocation.MIXED),
        )
        clock["mono"] = 5.0
        snapshot = asyncio.run(profiler.poll_once())
        self.assertEqual(gpu_calls["count"], 2)
        self.assertTrue(snapshot.has_offloaded_models)

        clock["mono"] = 10.0
        asyncio.run(profiler.poll_once())
        self.assertEqual(gpu_calls["count"], 2)

    def test_ollama_client_reused_across_polls_and_closed(self) -> None:
        requests: list[httpx.Request] = []
        created: list[dict] = []

        def _handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"models": []})

        real_client = httpx.AsyncClient

        def _factory(**kwargs):
            created.append(kwargs)
            return real_client(transport=httpx.MockTransport(_handler), **kwargs)

        async def _run():
            with patch("tools.hardware_profiler.httpx.AsyncClient", side_effect=_factory):
                profiler = HardwareProfiler(
                    ollama_base_url="http://127.0.0.1:11434",
                    active_interval=5.0,
                    idle_interval=30.0,
                    report_interval=600.0,
                    gpu_refresh_interval=0.0,
                    gpu_probe=_gpu_probe_available,
                    ram_probe=_ram_available,
                )
                await profiler.poll_once()
                first_client = profiler._ollama_client
                await profiler.poll_once()
                second_client = profiler._ollama_client
                await profiler.aclose()
                await profiler.aclose()
                return first_client, second_client

        first_client, second_client = asyncio.run(_run())
        self.assertIsNotNone(first_client)
        self.assertIs(first_client, second_client)
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0]["base_url"], "http://127.0.0.1:11434")
        self.assertFalse(created[0]["trust_env"])
        self.assertIs(created[0]["verify"], False)
        self.assertEqual(len(requests), 2)
        self.assertEqual([request.url.path for request in requests], ["/api/ps", "/api/ps"])
        self.assertTrue(first_client.is_closed)

    def test_injected_ollama_client_is_reused_and_not_closed(self) -> None:
        requests: list[httpx.Request] = []

        def _handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"models": []})

        async def _run():
            client = httpx.AsyncClient(
                base_url="http://ollama.test",
                transport=httpx.MockTransport(_handler),
            )
            profiler = HardwareProfiler(
                ollama_base_url="http://ollama.test",
                gpu_probe=_gpu_probe_available,
                ram_probe=_ram_available,
                ollama_client=client,
            )
            await profiler.poll_once()
            await profiler.poll_once()
            await profiler.aclose()
            still_open = not client.is_closed
            probe = await fetch_ollama_models(
                "http://ollama.test",
                0.5,
                client=client,
            )
            await client.aclose()
            return still_open, probe

        still_open, probe = asyncio.run(_run())
        self.assertTrue(still_open)
        self.assertEqual(probe.state, DataState.AVAILABLE)
        self.assertEqual(len(requests), 3)

    def test_existing_guardian_and_vram_manager_contracts_import(self) -> None:
        from brain.vram_manager import unload_all_models
        from tools.system_guardian import SystemGuardian

        self.assertTrue(callable(unload_all_models))

        async def _noop(*args, **kwargs) -> None:
            return None

        guardian = SystemGuardian(
            ollama_base_url="http://127.0.0.1:11434",
            on_gaming_change=_noop,
            on_ram_alert=_noop,
        )
        self.assertFalse(guardian.gaming_active)

