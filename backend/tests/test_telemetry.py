"""Tests de la instrumentación de métricas por turno (Fase 0)."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from brain.ollama_client import OllamaClient
from config import OllamaConfig
from core import telemetry


class TestTelemetry(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_path = telemetry._METRICS_PATH
        self._orig_enabled = telemetry._ENABLED
        telemetry._METRICS_PATH = Path(self._tmp.name) / "turns.jsonl"
        telemetry._ENABLED = True

    def tearDown(self) -> None:
        telemetry._METRICS_PATH = self._orig_path
        telemetry._ENABLED = self._orig_enabled
        self._tmp.cleanup()

    def test_no_active_turn_returns_none(self) -> None:
        telemetry._current.set(None)
        self.assertIsNone(telemetry.current())

    def test_finish_writes_one_jsonl_record(self) -> None:
        recorder = telemetry.start_turn(source="texto")
        self.assertIsNotNone(telemetry.current())
        recorder.mark_first_token()
        recorder.add_usage(120, 30)
        recorder.add_tool("abrir_aplicacion", 12.5)
        recorder.steps = 1
        recorder.route = "NIVEL_1_RAPIDO"
        recorder.emotion = "alegre"

        record = telemetry.finish_turn(recorder, "Hola")

        self.assertIsNone(telemetry.current())
        self.assertTrue(telemetry._METRICS_PATH.exists())
        lines = telemetry._METRICS_PATH.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)
        persisted = json.loads(lines[0])
        self.assertEqual(persisted["source"], "texto")
        self.assertEqual(persisted["route"], "NIVEL_1_RAPIDO")
        self.assertEqual(persisted["tokens_prompt"], 120)
        self.assertEqual(persisted["tokens_completion"], 30)
        self.assertEqual(persisted["tools"], ["abrir_aplicacion"])
        self.assertEqual(persisted["reply_chars"], 4)
        self.assertEqual(persisted["request_id"], record["request_id"])

    def test_disabled_does_not_write_but_returns_record(self) -> None:
        telemetry._ENABLED = False
        recorder = telemetry.start_turn()
        record = telemetry.finish_turn(recorder, "x")
        self.assertEqual(record["source"], "voz")
        self.assertFalse(telemetry._METRICS_PATH.exists())

    def test_chat_instrumentation_records_tokens_steps_and_tools(self) -> None:
        class FakeOllama(OllamaClient):
            def __init__(self) -> None:
                super().__init__(
                    cfg=OllamaConfig(),
                    tools=[{"type": "function", "function": {"name": "leer_archivo"}}],
                    tool_executor=lambda name, args: "contenido",
                )
                self.calls = 0

            async def _post_chat(self, messages, use_tools, model, tool_domains=None, extra_options=None):  # type: ignore[override]
                self.calls += 1
                if self.calls == 1:
                    return {
                        "message": {
                            "tool_calls": [
                                {
                                    "function": {
                                        "name": "leer_archivo",
                                        "arguments": '{"ruta": "x.txt"}',
                                    }
                                }
                            ]
                        },
                        "prompt_eval_count": 100,
                        "eval_count": 10,
                    }
                return {
                    "message": {"content": "Listo"},
                    "prompt_eval_count": 120,
                    "eval_count": 15,
                }

        async def run() -> dict:
            client = FakeOllama()
            telemetry.start_turn(source="texto")
            try:
                reply = await client.chat("lee x.txt", force_tools=True)
            finally:
                await client.close()
            recorder = telemetry.current()
            assert recorder is not None
            self.assertEqual(reply, "Listo")
            return telemetry.finish_turn(recorder, reply)

        record = asyncio.run(run())
        self.assertEqual(record["steps"], 2)
        self.assertEqual(record["tokens_prompt"], 220)
        self.assertEqual(record["tokens_completion"], 25)
        self.assertEqual(record["tools"], ["leer_archivo"])
        self.assertEqual(record["tool_calls_total"], 1)
        self.assertEqual(record["tool_calls_invalid"], 0)


if __name__ == "__main__":
    unittest.main()
