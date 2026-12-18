"""Pruebas del registro de integraciones: filtrado, despacho, confirmación, circuit breaker y eventos."""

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

from integrations.base import IntegrationEvent, ToolPolicy, ToolSpec
from integrations.events import EventBus
from integrations.inbound import InboundChannel, InboundError
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from memory.memory_store import MemoryStore
from tools.confirmation_manager import ConfirmationManager
from tools.fast_router import try_fast_intent, try_fast_intent_async
from tools.local_tools import LocalTools


def _schema(name: str) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": "Herramienta falsa de prueba",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    }


class FakeIntegration:
    id = "fake"
    nombre = "Integración Falsa"
    dominios = ("fake_domain",)
    requiere_internet = False

    def __init__(self, *, configured: bool = True, fail: bool = False) -> None:
        self.configured = configured
        self.fail = fail
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.started = False
        self.stopped = False
        self.disconnected = False
        self.emit = None
        self.delay = 0.0

    def configurado(self) -> bool:
        return self.configured

    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(name="fake_leer", schema=_schema("fake_leer"), policy=ToolPolicy.READ),
            ToolSpec(name="fake_escribir", schema=_schema("fake_escribir"), policy=ToolPolicy.WRITE),
            ToolSpec(
                name="fake_escribir_sin_confirmar",
                schema=_schema("fake_escribir_sin_confirmar"),
                policy=ToolPolicy.WRITE,
                confirmar=False,
            ),
            ToolSpec(name="fake_lento", schema=_schema("fake_lento"), policy=ToolPolicy.READ, timeout=0.05),
        ]

    async def start(self, emit) -> None:
        self.emit = emit
        self.started = True

    async def stop(self) -> None:
        self.stopped = True

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        self.calls.append((tool, args))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("fallo simulado")
        return f"resultado:{tool}"

    def estado(self) -> dict[str, Any]:
        return {"conectado": True}

    async def test(self) -> dict[str, Any]:
        return {"ok": True, "mensaje": "Conexión falsa correcta."}

    async def on_disconnect(self) -> None:
        self.disconnected = True


class FakeFastIntegration(FakeIntegration):
    def fast_intent(self, text: str):
        if "falso rapido" in text.lower():
            return ("fake_escribir_sin_confirmar", {}, "alegre")
        return None


class FakeHintsIntegration(FakeIntegration):
    id = "fake_hints"
    nombre = "Falsa con pistas"
    dominios = ("fake_hints_domain",)

    def tool_hints(self):
        return ("luces", "focos")


def _make_registry(tmp: Path, **kwargs: Any) -> IntegrationRegistry:
    return IntegrationRegistry(
        config_path=tmp / "integrations.json",
        secrets=SecretStore(tmp / "secrets.json"),
        **kwargs,
    )


class TestIntegrationRegistry(unittest.TestCase):
    def test_schema_filtering_domains_and_enabled_flag(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            registry.register(FakeIntegration())
            mem = MemoryStore(base / "mem")
            tools = LocalTools(memory=mem, workspace_dir=base / "ws", integrations=registry)

            all_names = {s["function"]["name"] for s in tools.get_schemas(None)}
            self.assertIn("fake_leer", all_names)
            self.assertIn("abrir_aplicacion", all_names)

            filtered = {s["function"]["name"] for s in tools.get_schemas(["fake_domain"])}
            self.assertIn("fake_leer", filtered)
            self.assertNotIn("abrir_aplicacion", filtered)
            self.assertIn("fake_domain", tools.known_domains())

            registry.update_config("fake", habilitado=False)
            disabled_names = {s["function"]["name"] for s in tools.get_schemas(None)}
            self.assertNotIn("fake_leer", disabled_names)
            self.assertEqual(registry.estado()[0]["habilitado"], False)

            registry.update_config("fake", habilitado=True)
            enabled_names = {s["function"]["name"] for s in tools.get_schemas(None)}
            self.assertIn("fake_leer", enabled_names)

    def test_unconfigured_integration_is_hidden(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            registry = _make_registry(Path(tmp))
            registry.register(FakeIntegration(configured=False))
            self.assertEqual(registry.schemas(), [])
            self.assertEqual(registry.dominios(), set())
            estado = registry.estado()
            self.assertEqual(len(estado), 1)
            self.assertFalse(estado[0]["configurado"])

    def test_estado_test_integration_and_hints(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            registry = _make_registry(Path(tmp))
            registry.register(FakeIntegration())
            registry.register(FakeHintsIntegration())
            estado = {e["id"]: e for e in registry.estado()}
            self.assertTrue(estado["fake"]["configurado"])
            self.assertTrue(estado["fake"]["conectado"])
            self.assertFalse(estado["fake"]["auth_disponible"])
            self.assertIn("luces", registry.tool_hints())
            self.assertIn("focos", registry.tool_hints())

            res = asyncio.run(registry.test_integration("fake"))
            self.assertTrue(res["ok"])
            self.assertIn("falsa", res["mensaje"].lower())
            self.assertIsNone(asyncio.run(registry.test_integration("desconocida")))
            with self.assertRaises(KeyError):
                registry.update_config("desconocida", habilitado=True)

    def test_inbound_channel(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            registry = _make_registry(Path(tmp))
            with self.assertRaises(InboundError):
                asyncio.run(registry.submit_inbound("hola"))

            async def handler(texto: str, origen: str, hablar: bool) -> str:
                return f"eco:{texto}:{origen}:{hablar}"

            registry.inbound.set_handler(handler)
            reply = asyncio.run(registry.submit_inbound("hola", origen="alexa", hablar=False))
            self.assertEqual(reply, "eco:hola:alexa:False")
            with self.assertRaises(InboundError):
                asyncio.run(registry.submit_inbound("   "))

            channel = InboundChannel()
            self.assertFalse(channel.is_ready())


class TestIntegrationRegistryAsync(unittest.IsolatedAsyncioTestCase):
    async def test_dispatch_through_local_tools_and_unknown_tool(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            fake = FakeIntegration()
            registry.register(fake)
            tools = LocalTools(memory=MemoryStore(base / "mem"), workspace_dir=base / "ws", integrations=registry)

            result = await tools.execute_async("fake_leer", {"a": 1})
            self.assertEqual(result, "resultado:fake_leer")
            self.assertEqual(fake.calls[0][0], "fake_leer")

            self.assertIsNone(await registry.try_execute("no_existe", {}))
            unknown = await tools.execute_async("no_existe", {})
            self.assertIn("Herramienta desconocida", unknown)

    async def test_timeout_returns_friendly_message(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            fake = FakeIntegration()
            fake.delay = 0.5
            registry.register(fake)
            tools = LocalTools(memory=MemoryStore(base / "mem"), workspace_dir=base / "ws", integrations=registry)

            result = await tools.execute_async("fake_lento", {})
            self.assertIn("no respondió a tiempo", result.lower())

    async def test_circuit_breaker_opens_after_failures(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base, failure_threshold=2, cooldown_seconds=60.0)
            fake = FakeIntegration(fail=True)
            registry.register(fake)

            r1 = await registry.try_execute("fake_leer", {})
            r2 = await registry.try_execute("fake_leer", {})
            self.assertIn("error en la integración", r1.lower())
            self.assertIn("error en la integración", r2.lower())
            calls_before = len(fake.calls)

            r3 = await registry.try_execute("fake_leer", {})
            self.assertIn("temporalmente pausada", r3.lower())
            self.assertEqual(len(fake.calls), calls_before)

    async def test_write_policy_requires_confirmation(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            prompts: list[dict[str, Any]] = []
            cm = ConfirmationManager(default_timeout=5.0)

            async def deny(payload: dict[str, Any]) -> None:
                prompts.append(payload)
                await asyncio.sleep(0.01)
                cm.try_resolve_from_text("no")

            cm.on_prompt = deny
            registry = _make_registry(base, confirmations=cm)
            fake = FakeIntegration()
            registry.register(fake)

            self.assertEqual(await registry.try_execute("fake_leer", {}), "resultado:fake_leer")
            self.assertEqual(prompts, [])

            denied = await registry.try_execute("fake_escribir", {"x": 1})
            self.assertIn("cancelada por seguridad", denied.lower())
            self.assertEqual(len(prompts), 1)
            self.assertEqual(len(fake.calls), 1)

            async def approve(payload: dict[str, Any]) -> None:
                prompts.append(payload)
                await asyncio.sleep(0.01)
                cm.try_resolve_from_text("sí")

            cm.on_prompt = approve
            approved = await registry.try_execute("fake_escribir", {"x": 2})
            self.assertEqual(approved, "resultado:fake_escribir")
            self.assertEqual(len(prompts), 2)

            no_prompt = await registry.try_execute("fake_escribir_sin_confirmar", {})
            self.assertEqual(no_prompt, "resultado:fake_escribir_sin_confirmar")
            self.assertEqual(len(prompts), 2)

    async def test_write_policy_blocks_without_confirmation_manager(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            registry = _make_registry(Path(tmp))
            registry.register(FakeIntegration())
            res = await registry.try_execute("fake_escribir", {})
            self.assertIn("falta de confirmación humana", res.lower())

    async def test_start_stop_and_event_bus(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            received: list[IntegrationEvent] = []

            async def handler(event: IntegrationEvent) -> None:
                received.append(event)

            bus = EventBus()
            bus.set_handler(handler)
            registry = _make_registry(base, event_bus=bus)
            fake = FakeIntegration()
            registry.register(fake)

            await registry.start_all()
            self.assertTrue(fake.started)
            self.assertIsNotNone(fake.emit)
            assert fake.emit is not None
            await fake.emit(IntegrationEvent(origen="fake", tipo="cambio", datos={"n": 1}))
            self.assertEqual(len(received), 1)
            self.assertEqual(received[0].tipo, "cambio")
            self.assertEqual(len(bus.history), 1)

            await registry.stop_all()
            self.assertTrue(fake.stopped)

    async def test_disabled_integration_not_started(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            fake = FakeIntegration()
            registry.register(fake)
            registry.update_config("fake", habilitado=False)
            await registry.start_all()
            self.assertFalse(fake.started)

    async def test_fast_intent_async_goes_through_registry(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            registry.register(FakeFastIntegration())
            tools = LocalTools(memory=MemoryStore(base / "mem"), workspace_dir=base / "ws", integrations=registry)

            self.assertIsNone(try_fast_intent("falso rapido", tools))
            reply = await try_fast_intent_async("falso rapido", tools)
            self.assertEqual(reply, "[alegre] resultado:fake_escribir_sin_confirmar")

    async def test_delete_credentials_calls_disconnect(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = _make_registry(base)
            fake = FakeIntegration()
            registry.register(fake)
            if registry.secrets.available():
                registry.secrets.set("fake:token", "abc")
                registry.secrets.set("otra:token", "xyz")
            removed = await registry.delete_credentials("fake")
            self.assertIsNotNone(removed)
            self.assertTrue(fake.disconnected)
            if registry.secrets.available():
                self.assertEqual(removed, 1)
                self.assertEqual(registry.secrets.get("otra:token"), "xyz")
            self.assertIsNone(await registry.delete_credentials("desconocida"))


if __name__ == "__main__":
    unittest.main()
