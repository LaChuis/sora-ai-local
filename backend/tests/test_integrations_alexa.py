"""Pruebas del puente Alexa → Sora: protocolo de skill, presupuesto de latencia y política remota."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from brain.orchestrator import CognitiveOrchestrator
from brain.semantic_router import RoutingDecision
from integrations.alexa import AlexaIntegration
from integrations.alexa.skill import (
    BUSY_TEXT,
    FALLBACK_TEXT,
    REPROMPT_TEXT,
    TIMEOUT_TEXT,
    build_alexa_response,
    parse_alexa_request,
)
from integrations.base import ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.policy import REMOTE_DOMAINS, is_remote_turn, reset_remote_mode, set_remote_mode
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from memory.memory_store import MemoryStore
from tools.fast_router import try_fast_intent_async
from tools.local_tools import LocalTools


def _intent_payload(text: str, intent: str = "SoraPreguntaIntent") -> dict[str, Any]:
    return {
        "version": "1.0",
        "session": {"sessionId": "s1"},
        "request": {
            "type": "IntentRequest",
            "intent": {
                "name": intent,
                "slots": {"pregunta": {"name": "pregunta", "value": text}},
            },
        },
    }


class TestAlexaSkillProtocol(unittest.TestCase):
    def test_parse_launch_intent_and_session(self) -> None:
        parsed = parse_alexa_request({"request": {"type": "LaunchRequest"}, "session": {"sessionId": "s1"}})
        self.assertEqual(parsed.kind, "launch")
        self.assertEqual(parsed.session_id, "s1")

        parsed = parse_alexa_request(_intent_payload("apaga las luces"))
        self.assertEqual(parsed.kind, "intent")
        self.assertEqual(parsed.intent, "SoraPreguntaIntent")
        self.assertEqual(parsed.text, "apaga las luces")

        alt = {
            "request": {
                "type": "IntentRequest",
                "intents": [{"name": "SoraPreguntaIntent", "slots": {"texto": {"value": "qué hora es"}}}],
            }
        }
        self.assertEqual(parse_alexa_request(alt).text, "qué hora es")

        self.assertEqual(parse_alexa_request({"request": {"type": "SessionEndedRequest"}}).kind, "session_ended")
        self.assertEqual(parse_alexa_request("basura").kind, "other")
        self.assertEqual(parse_alexa_request({}).kind, "other")

    def test_build_response_format_and_truncation(self) -> None:
        resp = build_alexa_response("Hola   mundo", end_session=False)
        self.assertEqual(resp["version"], "1.0")
        self.assertEqual(resp["response"]["outputSpeech"], {"type": "PlainText", "text": "Hola mundo"})
        self.assertFalse(resp["response"]["shouldEndSession"])

        empty = build_alexa_response("", end_session=True)
        self.assertEqual(empty["response"], {"shouldEndSession": True})

        long_resp = build_alexa_response("x" * 2000, end_session=True)
        self.assertLessEqual(len(long_resp["response"]["outputSpeech"]["text"]), 800)


class TestAlexaIntegration(unittest.IsolatedAsyncioTestCase):
    def _make(self, submit=None, budget: float = 6.5) -> AlexaIntegration:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        integ = AlexaIntegration(
            config=IntegrationConfigStore(base / "integrations.json"),
            secrets=SecretStore(base / "secrets.json"),
            budget_seconds=budget,
        )
        if submit is not None:
            integ.set_submitter(submit)
        return integ

    async def test_handle_request_flow(self) -> None:
        calls: list[tuple[str, str, bool]] = []

        async def submit(texto: str, origen: str, hablar: bool) -> str:
            calls.append((texto, origen, hablar))
            return f"respuesta: {texto}"

        integ = self._make(submit)
        self.assertTrue(integ.configurado())

        launch = await integ.handle_request({"request": {"type": "LaunchRequest"}})
        self.assertIn("Sora", launch["response"]["outputSpeech"]["text"])
        self.assertFalse(launch["response"]["shouldEndSession"])

        answer = await integ.handle_request(_intent_payload("apaga las luces"))
        self.assertEqual(answer["response"]["outputSpeech"]["text"], "respuesta: apaga las luces")
        self.assertFalse(answer["response"]["shouldEndSession"])
        self.assertEqual(calls, [("apaga las luces", "alexa", False)])

        stop = await integ.handle_request(_intent_payload("adiós", intent="AMAZON.StopIntent"))
        self.assertTrue(stop["response"]["shouldEndSession"])
        help_resp = await integ.handle_request({"request": {"type": "IntentRequest", "intent": {"name": "AMAZON.HelpIntent"}}})
        self.assertIn("Sora", help_resp["response"]["outputSpeech"]["text"])
        fallback = await integ.handle_request(
            {"request": {"type": "IntentRequest", "intent": {"name": "AMAZON.FallbackIntent"}}}
        )
        self.assertEqual(fallback["response"]["outputSpeech"]["text"], FALLBACK_TEXT)
        empty_slot = await integ.handle_request(
            {"request": {"type": "IntentRequest", "intent": {"name": "SoraPreguntaIntent", "slots": {}}}}
        )
        self.assertEqual(empty_slot["response"]["outputSpeech"]["text"], REPROMPT_TEXT)
        ended = await integ.handle_request({"request": {"type": "SessionEndedRequest"}})
        self.assertTrue(ended["response"]["shouldEndSession"])
        self.assertNotIn("outputSpeech", ended["response"])
        test_res = await integ.test()
        self.assertTrue(test_res["ok"])

    async def test_timeout_continue_and_busy(self) -> None:
        release = asyncio.Event()

        async def slow_submit(texto: str, origen: str, hablar: bool) -> str:
            await release.wait()
            return f"tarde: {texto}"

        integ = self._make(slow_submit, budget=0.05)
        first = await integ.handle_request(_intent_payload("apaga las luces"))
        self.assertEqual(first["response"]["outputSpeech"]["text"], TIMEOUT_TEXT)

        busy = await integ.handle_request(_intent_payload("qué hora es"))
        self.assertEqual(busy["response"]["outputSpeech"]["text"], BUSY_TEXT)

        cont_busy = await integ.handle_request(_intent_payload("continúa"))
        self.assertEqual(cont_busy["response"]["outputSpeech"]["text"], BUSY_TEXT)

        release.set()
        await asyncio.sleep(0.05)
        cont = await integ.handle_request(_intent_payload("continúa"))
        self.assertEqual(cont["response"]["outputSpeech"]["text"], "tarde: apaga las luces")
        none_cont = await integ.handle_request(_intent_payload("continúa"))
        self.assertEqual(none_cont["response"]["outputSpeech"]["text"], FALLBACK_TEXT)
        await integ.stop()

    async def test_without_submitter_and_stop_cancels_pending(self) -> None:
        integ = self._make()
        self.assertFalse(integ.configurado())
        resp = await integ.handle_request(_intent_payload("hola"))
        self.assertIn("no está conectado", resp["response"]["outputSpeech"]["text"])
        self.assertFalse((await integ.test())["ok"])

        async def never() -> str:
            await asyncio.Event().wait()
            return ""

        async def submit(texto: str, origen: str, hablar: bool) -> str:
            return await never()

        integ2 = self._make(submit, budget=0.01)
        await integ2.handle_request(_intent_payload("hola"))
        self.assertIsNotNone(integ2._pending_task)
        await integ2.stop()
        self.assertIsNone(integ2._pending_task)


class _FakeDomainIntegration:
    def __init__(self, integ_id: str, nombre: str, domains: tuple[str, ...], tool_name: str) -> None:
        self.id = integ_id
        self.nombre = nombre
        self.dominios = domains
        self.requiere_internet = False
        self._tool = tool_name

    def configurado(self) -> bool:
        return True

    def tools(self) -> list[ToolSpec]:
        name = self._tool
        return [
            ToolSpec(
                name=name,
                schema={
                    "type": "function",
                    "function": {
                        "name": name,
                        "description": "herramienta falsa",
                        "parameters": {"type": "object", "properties": {}, "required": []},
                    },
                },
                policy=ToolPolicy.READ,
            )
        ]

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        return f"ok:{tool}"

    def estado(self) -> dict[str, Any]:
        return {"conectado": True}


class TestRemoteTurnPolicy(unittest.IsolatedAsyncioTestCase):
    def _setup(self, tmp: Path) -> tuple[LocalTools, IntegrationRegistry]:
        registry = IntegrationRegistry(
            config_path=tmp / "integrations.json",
            secrets=SecretStore(tmp / "secrets.json"),
        )
        registry.register(_FakeDomainIntegration("fake_music", "Falsa Música", ("music",), "fake_musica"))
        registry.register(_FakeDomainIntegration("fake_ext", "Falsa Externo", ("external_control",), "fake_externo"))
        tools = LocalTools(memory=MemoryStore(tmp / "mem"), workspace_dir=tmp / "ws", integrations=registry)
        return tools, registry

    async def test_remote_mode_filters_schemas_tools_and_domains(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            tools, _registry = self._setup(base)

            token = set_remote_mode(True)
            try:
                self.assertTrue(is_remote_turn())
                names = {s["function"]["name"] for s in tools.get_schemas(None)}
                self.assertIn("crear_recordatorio", names)
                self.assertIn("buscar_recuerdos", names)
                self.assertIn("fake_musica", names)
                self.assertNotIn("ejecutar_comando", names)
                self.assertNotIn("abrir_aplicacion", names)
                self.assertNotIn("escribir_archivo", names)
                self.assertNotIn("agendar_en_web", names)
                self.assertNotIn("capturar_y_analizar_pantalla", names)
                self.assertNotIn("ejecutar_plan_de_tareas", names)
                self.assertNotIn("fake_externo", names)

                domains = tools.known_domains()
                self.assertIn("music", domains)
                self.assertIn("memory", domains)
                self.assertIn("reminders", domains)
                self.assertNotIn("filesystem_code", domains)
                self.assertNotIn("os_control", domains)
                self.assertNotIn("external_control", domains)
                self.assertTrue(domains <= REMOTE_DOMAINS)

                blocked = await tools.execute_async("ejecutar_comando", {"comando": "echo hola"})
                self.assertIn("no está permitida en una petición remota", blocked)
                blocked_ext = await tools.execute_async("fake_externo", {})
                self.assertIn("no está permitida", blocked_ext)
                self.assertEqual(await tools.execute_async("fake_musica", {}), "ok:fake_musica")

                self.assertIsNone(await try_fast_intent_async("abre chrome", tools))
                hora = await try_fast_intent_async("qué hora es", tools)
                self.assertIsNotNone(hora)
                self.assertIn("Son las", hora)
                reminder = await try_fast_intent_async("recuérdame en 5 minutos revisar el correo", tools)
                self.assertIsNotNone(reminder)
                self.assertIn("revisar el correo", reminder.lower())
            finally:
                reset_remote_mode(token)

            self.assertFalse(is_remote_turn())
            self.assertIn("filesystem_code", tools.known_domains())

    async def test_orchestrator_downgrades_remote_turn_to_safe_domains(self) -> None:
        class FakeRouter:
            async def classify(self, text: str) -> RoutingDecision:
                return RoutingDecision(
                    complejidad_logica=9,
                    requiere_herramientas=["terminal_runner"],
                    ruta_seleccionada="NIVEL_3_ARQUITECTO",
                    respuesta_filler="filler",
                )

            async def close(self) -> None:
                return None

        class FakeBrain:
            def __init__(self) -> None:
                self.calls: list[dict[str, Any]] = []
                self._has_tools = True

            @property
            def _dummy(self) -> None:
                return None

            def needs_tools(self, text: str) -> bool:
                return True

            async def chat(
                self,
                user_text: str,
                force_tools: bool = False,
                model_override: str | None = None,
                max_steps: int = 8,
                tool_domains: list[str] | None = None,
            ) -> str:
                self.calls.append(
                    {
                        "user_text": user_text,
                        "force_tools": force_tools,
                        "tool_domains": list(tool_domains or []),
                    }
                )
                return "[alegre] listo"

            async def close(self) -> None:
                return None

        class FakeArchitect:
            def __init__(self) -> None:
                self.cfg = type("Cfg", (), {"mode": "local_ollama"})()
                self.calls = 0

            async def solve(self, text: str) -> str:
                self.calls += 1
                raise AssertionError("El arquitecto no debe ejecutarse en turnos remotos")

            async def escalate(self, user_text: str, previous: str) -> str:
                return previous

            async def close(self) -> None:
                return None

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            tools, _registry = self._setup(base)
            brain = FakeBrain()
            architect = FakeArchitect()
            orchestrator = CognitiveOrchestrator(
                router=FakeRouter(),  # type: ignore[arg-type]
                fast_brain=brain,  # type: ignore[arg-type]
                architect=architect,  # type: ignore[arg-type]
                tools=tools,
            )
            published: list[tuple[str, str | None]] = []
            spoken: list[str] = []

            async def publish_state(estado: str, texto: str | None) -> None:
                published.append((estado, texto))

            async def speak_text(text: str) -> None:
                spoken.append(text)

            token = set_remote_mode(True)
            try:
                reply = await orchestrator.handle_turn("apaga las luces", publish_state, speak_text)
            finally:
                reset_remote_mode(token)

            self.assertEqual(reply, "listo")
            self.assertEqual(architect.calls, 0)
            self.assertEqual(len(brain.calls), 1)
            requested = set(brain.calls[0]["tool_domains"])
            self.assertTrue(requested <= set(REMOTE_DOMAINS))
            self.assertNotIn("terminal_runner", requested)
            self.assertFalse(brain.calls[0]["force_tools"])
            self.assertEqual(spoken, ["listo"])
            self.assertTrue(published)


if __name__ == "__main__":
    unittest.main()
