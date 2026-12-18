"""Pruebas de controles externos: IR/RF Broadlink, puente serial, presencia BLE y dominio external_control."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from integrations.config_store import IntegrationConfigStore
from integrations.external import BlePresenceIntegration, BroadlinkIrIntegration, SerialBridgeIntegration
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from memory.memory_store import MemoryStore
from tools.local_tools import LocalTools


class FakeBroadlinkDevice:
    def __init__(self, ip: str) -> None:
        self.host = (ip, 80)
        self.model = "RM4 mini"
        self.devtype = 0x5F36
        self.learning = False
        self.learn_payload: bytes | None = b"\x11\x22\x33"
        self.sent: list[bytes] = []
        self.auth_calls = 0

    def auth(self) -> bool:
        self.auth_calls += 1
        return True

    def enter_learning(self) -> None:
        self.learning = True

    def check_data(self) -> bytes:
        if not self.learning or self.learn_payload is None:
            raise RuntimeError("sin datos de aprendizaje")
        payload = self.learn_payload
        self.learn_payload = None
        self.learning = False
        return payload

    def send_data(self, data: bytes) -> None:
        self.sent.append(bytes(data))


class FakeBroadlinkModule:
    def __init__(self, devices: list[FakeBroadlinkDevice]) -> None:
        self.devices = devices
        self.hello_calls: list[str] = []

    def discover(self, timeout: int = 10) -> list[FakeBroadlinkDevice]:
        return list(self.devices)

    def hello(self, ip: str, timeout: int = 10) -> FakeBroadlinkDevice:
        self.hello_calls.append(ip)
        for device in self.devices:
            if device.host[0] == ip:
                return device
        raise RuntimeError("sin respuesta del Broadlink")


class _FakePort:
    def __init__(self, device: str) -> None:
        self.device = device


class _FakeListPorts:
    def __init__(self, ports: list[str]) -> None:
        self._ports = ports

    def comports(self) -> list[_FakePort]:
        return [_FakePort(port) for port in self._ports]


class _FakeTools:
    def __init__(self, ports: list[str]) -> None:
        self.list_ports = _FakeListPorts(ports)


class FakeSerialConn:
    def __init__(self, port: str, baudrate: int, timeout: float, log: list[Any]) -> None:
        self.port = port
        self.baudrate = baudrate
        self.timeout = timeout
        self.log = log
        self.response = b'{"ok": true}\n'
        self.closed = False

    def write(self, data: bytes) -> int:
        self.log.append((self.port, self.baudrate, data.decode("utf-8")))
        return len(data)

    def flush(self) -> None:
        return None

    def readline(self) -> bytes:
        return self.response

    def close(self) -> None:
        self.closed = True


class FakeSerialModule:
    def __init__(self, ports: list[str], log: list[Any]) -> None:
        self.ports = ports
        self.log = log
        self.connections: list[FakeSerialConn] = []
        self.tools = _FakeTools(ports)

    def Serial(self, port: str | None = None, baudrate: int = 115200, timeout: float = 1.0, **kwargs: Any) -> FakeSerialConn:
        conn = FakeSerialConn(str(port or ""), baudrate, timeout, self.log)
        self.connections.append(conn)
        return conn


class FakeScanner:
    def __init__(self, results: list[dict[str, Any]] | None = None) -> None:
        self.results = list(results or [])
        self.calls = 0

    async def __call__(self, timeout: float) -> list[dict[str, Any]]:
        self.calls += 1
        return list(self.results)


class TestBroadlinkIrIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_discovery_learn_send_and_list(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cfg = IntegrationConfigStore(base / "integrations.json")
            secrets = SecretStore(base / "secrets.json")
            device = FakeBroadlinkDevice("192.168.1.60")
            module = FakeBroadlinkModule([device])
            integ = BroadlinkIrIntegration(config=cfg, secrets=secrets, module=module, learn_timeout=0.2)
            self.assertFalse(integ.configurado())

            res = await integ.start_auth()
            self.assertTrue(res["ok"], res)
            self.assertIn("192.168.1.60", res["mensaje"])
            self.assertTrue(integ.configurado())
            estado = integ.estado()
            self.assertTrue(estado["conectado"])
            self.assertIn("192.168.1.60", estado["detalles"]["ayuda"])

            learn = await integ.execute("aprender_ir", {"dispositivo": "TV", "boton": "Power"})
            self.assertIn("aprendido", learn.lower())
            self.assertEqual(sorted(integ._load_controls().keys()), ["tv"])
            self.assertEqual(sorted(integ._load_controls()["tv"].keys()), ["power"])

            sent = await integ.execute("controlar_ir", {"dispositivo": "tv", "boton": "power"})
            self.assertEqual(sent, "Enviado tv/power.")
            self.assertEqual(device.sent, [b"\x11\x22\x33"])

            listed = await integ.execute("listar_controles_ir", {})
            self.assertIn("tv: power", listed)

            missing = await integ.execute("controlar_ir", {"dispositivo": "tv", "boton": "vol_mas"})
            self.assertIn("No tengo aprendido", missing)
            self.assertIn("power", missing)

            test_res = await integ.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("192.168.1.60", test_res["mensaje"])

    async def test_manual_ip_failed_learning_and_no_devices(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cfg = IntegrationConfigStore(base / "integrations.json")
            secrets = SecretStore(base / "secrets.json")
            device = FakeBroadlinkDevice("10.0.0.5")
            device.learn_payload = None
            module = FakeBroadlinkModule([device])
            cfg.set("broadlink", ajustes={"ip": "10.0.0.5"})
            integ = BroadlinkIrIntegration(config=cfg, secrets=secrets, module=module, learn_timeout=0.05)
            res = await integ.start_auth()
            self.assertTrue(res["ok"], res)
            self.assertIn("10.0.0.5", module.hello_calls)

            learn = await integ.execute("aprender_ir", {"dispositivo": "tv", "boton": "power"})
            self.assertIn("No se recibió", learn)

            empty_module = FakeBroadlinkModule([])
            cfg2 = IntegrationConfigStore(base / "integrations2.json")
            integ2 = BroadlinkIrIntegration(
                config=cfg2,
                secrets=SecretStore(base / "secrets3.json"),
                module=empty_module,
            )
            self.assertFalse(integ2.configurado())
            res2 = await integ2.start_auth()
            self.assertFalse(res2["ok"])
            self.assertIn("No se encontró", res2["error"])


class TestSerialBridgeIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_detect_send_allowlist_and_test(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            log: list[Any] = []
            module = FakeSerialModule(["COM3"], log)
            cfg = IntegrationConfigStore(base / "integrations.json")
            cfg.set("serial", ajustes={"comandos": "led_on, led_off", "baudios": "9600"})
            secrets = SecretStore(base / "secrets.json")
            integ = SerialBridgeIntegration(config=cfg, secrets=secrets, serial_module=module)
            self.assertFalse(integ.configurado())

            res = await integ.start_auth()
            self.assertTrue(res["ok"], res)
            self.assertIn("COM3", res["mensaje"])
            self.assertTrue(integ.configurado())

            out = await integ.execute("enviar_comando_serial", {"comando": "LED_ON", "valor": 1})
            self.assertIn("Respuesta", out)
            self.assertEqual(log[-1], ("COM3", 9600, '{"cmd": "led_on", "arg": 1}\n'))

            denied = await integ.execute("enviar_comando_serial", {"comando": "reset"})
            self.assertIn("no está en la lista permitida", denied.lower())

            test_res = await integ.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("COM3", test_res["mensaje"])
            self.assertTrue(module.connections[-1].closed)

            estado = integ.estado()
            self.assertTrue(estado["conectado"])
            self.assertIn("COM3", estado["detalles"]["valores"]["puerto"])

    async def test_multiple_ports_requires_choice(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            module = FakeSerialModule(["COM3", "COM4"], [])
            cfg = IntegrationConfigStore(base / "integrations.json")
            cfg.set("serial", ajustes={"comandos": "ping"})
            integ = SerialBridgeIntegration(config=cfg, secrets=SecretStore(base / "secrets.json"), serial_module=module)
            res = await integ.start_auth()
            self.assertFalse(res["ok"])
            self.assertIn("COM3", res["error"])
            self.assertIn("COM4", res["error"])

            cfg.set("serial", ajustes={"puerto": "COM4"})
            res2 = await integ.start_auth()
            self.assertTrue(res2["ok"], res2)
            self.assertIn("COM4", res2["mensaje"])

    async def test_serial_tool_requires_confirmation_in_registry(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = IntegrationRegistry(
                config_path=base / "integrations.json",
                secrets=SecretStore(base / "secrets.json"),
            )
            module = FakeSerialModule(["COM7"], [])
            integ = SerialBridgeIntegration(config=registry.config, secrets=registry.secrets, serial_module=module)
            registry.register(integ)
            registry.update_config("serial", ajustes={"puerto": "COM7", "comandos": "pinguino"})
            spec = registry.tool_spec("enviar_comando_serial")
            self.assertIsNotNone(spec)
            assert spec is not None
            self.assertTrue(spec[1].requires_confirmation())


class TestBlePresenceIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_presence_baseline_enter_exit_and_state(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cfg = IntegrationConfigStore(base / "integrations.json")
            cfg.set("ble", ajustes={"dispositivos": "AA:BB:CC:DD:EE:FF, MiBanda"})
            secrets = SecretStore(base / "secrets.json")
            scanner = FakeScanner([{"address": "aa:bb:cc:dd:ee:ff", "name": "Phone"}])
            integ = BlePresenceIntegration(config=cfg, secrets=secrets, scanner=scanner, poll_seconds=0.0)
            self.assertTrue(integ.configurado())

            events: list[Any] = []

            async def collector(event: Any) -> None:
                events.append(event)

            integ._emit = collector
            await integ._poll_presence()
            self.assertEqual(events, [])

            scanner.results = []
            await integ._poll_presence()
            self.assertEqual(len(events), 1)
            self.assertEqual(events[0].origen, "ble")
            self.assertEqual(events[0].tipo, "presencia")
            self.assertEqual(events[0].datos, {"dispositivo": "AA:BB:CC:DD:EE:FF", "presente": False})

            scanner.results = [{"address": "xx:xx", "name": "MiBanda"}]
            await integ._poll_presence()
            self.assertEqual(len(events), 2)
            self.assertEqual(events[-1].datos, {"dispositivo": "MiBanda", "presente": True})

            state = await integ.execute("estado_presencia", {})
            self.assertIn("AA:BB:CC:DD:EE:FF: ausente", state)
            self.assertIn("MiBanda: presente", state)

            test_res = await integ.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("1 de 2", test_res["mensaje"])

            await integ.start(collector)
            await integ.stop()


class TestExternalDomain(unittest.IsolatedAsyncioTestCase):
    async def test_external_control_domain_tools(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            registry = IntegrationRegistry(
                config_path=base / "integrations.json",
                secrets=SecretStore(base / "secrets.json"),
            )
            ir = BroadlinkIrIntegration(
                config=registry.config,
                secrets=registry.secrets,
                module=FakeBroadlinkModule([FakeBroadlinkDevice("192.168.1.70")]),
            )
            serial = SerialBridgeIntegration(
                config=registry.config,
                secrets=registry.secrets,
                serial_module=FakeSerialModule(["COM5"], []),
            )
            ble = BlePresenceIntegration(
                config=registry.config,
                secrets=registry.secrets,
                scanner=FakeScanner([]),
                poll_seconds=0.0,
            )
            registry.register(ir)
            registry.register(serial)
            registry.register(ble)

            self.assertTrue((await ir.start_auth())["ok"])
            registry.update_config("serial", ajustes={"puerto": "COM5", "comandos": "ping"})
            registry.update_config("ble", ajustes={"dispositivos": "MiBanda"})

            tools = LocalTools(
                memory=MemoryStore(base / "mem"),
                workspace_dir=base / "ws",
                integrations=registry,
            )
            names = {s["function"]["name"] for s in tools.get_schemas(["external_control"])}
            self.assertEqual(
                names,
                {
                    "controlar_ir",
                    "aprender_ir",
                    "listar_controles_ir",
                    "enviar_comando_serial",
                    "estado_presencia",
                },
            )
            self.assertNotIn("abrir_aplicacion", names)
            self.assertIn("external_control", tools.known_domains())


if __name__ == "__main__":
    unittest.main()
