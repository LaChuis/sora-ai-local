"""Pruebas de la integración Tuya/Steren: firma cloud, sincronización, control local con respaldo cloud y políticas."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from integrations.config_store import IntegrationConfigStore
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from integrations.tuya import TuyaIntegration
from integrations.tuya.cloud import TuyaCloudClient, build_path, tuya_sign
from integrations.tuya.local import TuyaLocalError
from tools.confirmation_manager import ConfirmationManager


def _independent_sign(
    *,
    client_secret: str,
    client_id: str,
    t: int | str,
    method: str,
    path_with_query: str,
    body_text: str = "",
    access_token: str = "",
) -> str:
    content_hash = hashlib.sha256(body_text.encode("utf-8")).hexdigest()
    string_to_sign = f"{method}\n{content_hash}\n\n{path_with_query}"
    return hmac.new(
        client_secret.encode("utf-8"),
        (client_id + access_token + str(t) + string_to_sign).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest().upper()


class FakeCloud:
    def __init__(self, devices: list[dict[str, Any]] | None = None, details: dict[str, dict[str, Any]] | None = None) -> None:
        self.devices = devices or []
        self.details = details or {}
        self.statuses: dict[str, list[dict[str, Any]]] = {}
        self.sent: list[tuple[str, list[dict[str, Any]]]] = []
        self.closed = False

    async def fetch_devices(self) -> list[dict[str, Any]]:
        return list(self.devices)

    async def fetch_device_detail(self, device_id: str) -> dict[str, Any]:
        return dict(self.details.get(device_id, {}))

    async def fetch_device_status(self, device_id: str) -> list[dict[str, Any]]:
        return list(self.statuses.get(device_id, []))

    async def send_commands(self, device_id: str, commands: list[dict[str, Any]]) -> None:
        self.sent.append((device_id, commands))

    async def aclose(self) -> None:
        self.closed = True


class FakeLocal:
    def __init__(self) -> None:
        self.available_flag = True
        self.scan_result: dict[str, dict[str, Any]] = {}
        self.status_by_ip: dict[str, dict[str, Any]] = {}
        self.set_calls: list[tuple[str, dict[str, Any]]] = []
        self.fail_status = False
        self.fail_set = False

    def available(self) -> bool:
        return self.available_flag

    async def scan(self, maxretry: int = 2) -> dict[str, dict[str, Any]]:
        return dict(self.scan_result)

    async def status(self, device: dict[str, Any]) -> dict[str, Any]:
        if self.fail_status:
            raise TuyaLocalError("sin respuesta local")
        return dict(self.status_by_ip.get(str(device.get("ip")), {}))

    async def set_dps(self, device: dict[str, Any], dps: dict[str, Any]) -> None:
        if self.fail_set:
            raise TuyaLocalError("fallo local simulado")
        self.set_calls.append((str(device.get("name")), dict(dps)))


def _cloud_devices() -> list[dict[str, Any]]:
    return [
        {
            "id": "d1",
            "name": "Foco Sala",
            "category": "dj",
            "online": True,
            "status": [
                {"code": "switch_led", "value": True},
                {"code": "bright_value_v2", "value": 800},
                {"code": "temp_value_v2", "value": 500},
                {"code": "colour_data_v2", "value": {}},
            ],
        },
        {
            "id": "d2",
            "name": "Enchufe TV",
            "category": "cz",
            "online": True,
            "status": [{"code": "switch_1", "value": False}],
        },
    ]


def _cloud_details() -> dict[str, dict[str, Any]]:
    return {
        "d1": {"local_key": "lk1", "ip": "192.168.1.10"},
        "d2": {"local_key": "lk2", "ip": "192.168.1.11"},
    }


class TestTuyaCloudSigning(unittest.TestCase):
    def test_sign_matches_independent_hmac(self) -> None:
        body = {"commands": [{"code": "switch_led", "value": True}]}
        body_text = json.dumps(body)
        expected = _independent_sign(
            client_secret="sec",
            client_id="cid",
            t=1700000000000,
            method="POST",
            path_with_query="/v1.0/iot-03/devices/d1/commands",
            body_text=body_text,
            access_token="tok",
        )
        sign = tuya_sign(
            client_secret="sec",
            client_id="cid",
            t=1700000000000,
            method="POST",
            path_with_query="/v1.0/iot-03/devices/d1/commands",
            body=body,
            access_token="tok",
        )
        self.assertEqual(sign, expected)
        self.assertEqual(len(sign), 64)
        self.assertEqual(sign, sign.upper())

        without_token = tuya_sign(
            client_secret="sec",
            client_id="cid",
            t=1700000000000,
            method="GET",
            path_with_query="/v1.0/token?grant_type=1",
        )
        expected_token = _independent_sign(
            client_secret="sec",
            client_id="cid",
            t=1700000000000,
            method="GET",
            path_with_query="/v1.0/token?grant_type=1",
        )
        self.assertEqual(without_token, expected_token)
        self.assertNotEqual(without_token, sign)

    def test_build_path_sorts_params(self) -> None:
        self.assertEqual(build_path("/x"), "/x")
        self.assertEqual(build_path("/v1.0/token", {"grant_type": 1}), "/v1.0/token?grant_type=1")
        self.assertEqual(build_path("/x", {"b": 2, "a": 1}), "/x?a=1&b=2")


class TestTuyaCloudClient(unittest.IsolatedAsyncioTestCase):
    async def test_token_devices_commands_and_signature_headers(self) -> None:
        seen: list[httpx.Request] = []
        token_calls = 0

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal token_calls
            seen.append(request)
            path = request.url.path
            raw_path = path + (f"?{request.url.query.decode()}" if request.url.query else "")
            headers = request.headers
            self.assertEqual(headers.get("client_id"), "cid")
            self.assertEqual(headers.get("sign_method"), "HMAC-SHA256")
            body_text = request.content.decode("utf-8") if request.content else ""
            access_token = headers.get("access_token", "")
            if path == "/v1.0/token":
                token_calls += 1
                self.assertEqual(access_token, "")
                expected = _independent_sign(
                    client_secret="sec",
                    client_id="cid",
                    t=headers["t"],
                    method=request.method,
                    path_with_query=raw_path,
                    body_text="",
                    access_token="",
                )
                self.assertEqual(headers.get("sign"), expected)
                return httpx.Response(
                    200,
                    json={
                        "success": True,
                        "result": {"access_token": "tok1", "expire_time": 7200, "uid": "u1"},
                        "t": 1700000000000,
                    },
                )
            expected = _independent_sign(
                client_secret="sec",
                client_id="cid",
                t=headers["t"],
                method=request.method,
                path_with_query=raw_path,
                body_text=body_text,
                access_token=access_token,
            )
            self.assertEqual(headers.get("sign"), expected)
            if path == "/v1.0/iot-03/devices" and request.method == "GET":
                self.assertEqual(access_token, "tok1")
                return httpx.Response(200, json={"success": True, "result": _cloud_devices()})
            if path == "/v1.0/devices/d1":
                return httpx.Response(200, json={"success": True, "result": {"local_key": "lk1", "ip": "192.168.1.10"}})
            if path == "/v1.0/iot-03/devices/d1/status":
                return httpx.Response(200, json={"success": True, "result": [{"code": "switch_led", "value": True}]})
            if path == "/v1.0/iot-03/devices/d1/commands" and request.method == "POST":
                self.assertEqual(json.loads(body_text), {"commands": [{"code": "switch_led", "value": False}]})
                return httpx.Response(200, json={"success": True, "result": True})
            return httpx.Response(404, json={"success": False, "msg": "not found"})

        client = TuyaCloudClient(
            lambda: "cid",
            lambda: "sec",
            lambda: "https://openapi.tuyaus.com",
            transport=httpx.MockTransport(handler),
        )
        devices = await client.fetch_devices()
        self.assertEqual(len(devices), 2)
        self.assertEqual(token_calls, 1)
        detail = await client.fetch_device_detail("d1")
        self.assertEqual(detail.get("local_key"), "lk1")
        status = await client.fetch_device_status("d1")
        self.assertEqual(status[0]["code"], "switch_led")
        await client.send_commands("d1", [{"code": "switch_led", "value": False}])
        self.assertGreaterEqual(len(seen), 5)
        await client.aclose()

    async def test_invalid_token_triggers_refresh_and_retry(self) -> None:
        token_calls = 0
        device_calls = 0

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal token_calls, device_calls
            path = request.url.path
            if path == "/v1.0/token":
                token_calls += 1
                return httpx.Response(
                    200,
                    json={
                        "success": True,
                        "result": {"access_token": f"tok{token_calls}", "expire_time": 7200},
                        "t": 1700000000000,
                    },
                )
            device_calls += 1
            if device_calls == 1:
                return httpx.Response(200, json={"success": False, "code": 1010, "msg": "token invalid"})
            self.assertEqual(request.headers.get("access_token"), "tok2")
            return httpx.Response(200, json={"success": True, "result": []})

        client = TuyaCloudClient(
            lambda: "cid",
            lambda: "sec",
            transport=httpx.MockTransport(handler),
        )
        result = await client.fetch_devices()
        self.assertEqual(result, [])
        self.assertEqual(token_calls, 2)
        self.assertEqual(device_calls, 2)
        await client.aclose()

    async def test_missing_credentials_raise_cloud_error(self) -> None:
        from integrations.tuya.cloud import TuyaCloudError

        client = TuyaCloudClient(
            lambda: "",
            lambda: "",
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"success": True})),
        )
        with self.assertRaises(TuyaCloudError):
            await client.fetch_devices()
        await client.aclose()


class TestTuyaIntegration(unittest.IsolatedAsyncioTestCase):
    def _build(
        self,
        tmp: Path,
        cloud: FakeCloud,
        local: FakeLocal,
        *,
        poll_seconds: float = 0.0,
        confirmations: ConfirmationManager | None = None,
    ) -> tuple[IntegrationRegistry, TuyaIntegration]:
        registry = IntegrationRegistry(
            config_path=tmp / "integrations.json",
            secrets=SecretStore(tmp / "secrets.json"),
            confirmations=confirmations,
        )
        integ = TuyaIntegration(
            config=registry.config,
            secrets=registry.secrets,
            cloud=cloud,
            local=local,
            poll_seconds=poll_seconds,
        )
        registry.register(integ)
        return registry, integ

    async def _seed_and_sync(self, tmp: Path, cloud: FakeCloud, local: FakeLocal) -> tuple[IntegrationRegistry, TuyaIntegration]:
        registry, integ = self._build(tmp, cloud, local)
        registry.update_config("tuya", ajustes={"client_id": "cid123", "client_secret": "sec-xyz"})
        sync = await integ.start_auth()
        self.assertTrue(sync["ok"], sync)
        local.status_by_ip = {
            "192.168.1.10": {"20": True, "22": 800, "23": 500},
            "192.168.1.11": {"1": False},
        }
        return registry, integ

    async def test_config_sanitizes_secret_and_estado(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cloud = FakeCloud(devices=_cloud_devices(), details=_cloud_details())
            local = FakeLocal()
            registry, integ = self._build(base, cloud, local)

            registry.update_config("tuya", ajustes={"client_id": "cid123", "client_secret": "sec-xyz"})
            estado = registry.estado()
            item = next(e for e in estado if e["id"] == "tuya")
            self.assertFalse(item["configurado"])
            self.assertFalse(item["conectado"])
            self.assertTrue(item["auth_disponible"])
            self.assertEqual(item["nombre"], "Steren / Tuya")
            campos = {c["clave"]: c for c in item["detalles"]["campos_config"]}
            self.assertIn("client_id", campos)
            self.assertIn("client_secret", campos)
            self.assertEqual(campos["client_secret"]["tipo"], "password")
            self.assertEqual(item["detalles"]["valores"]["client_id"], "cid123")

            ajustes = registry.config.get("tuya")["ajustes"]
            self.assertEqual(ajustes.get("client_id"), "cid123")
            self.assertNotIn("client_secret", ajustes)
            raw_config = (base / "integrations.json").read_text(encoding="utf-8")
            self.assertNotIn("sec-xyz", raw_config)
            self.assertEqual(registry.secrets.get("tuya:client_secret"), "sec-xyz")

            # Guardar de nuevo con secret vacío no borra el secreto almacenado
            registry.update_config("tuya", ajustes={"client_id": "cid123", "client_secret": ""})
            self.assertEqual(registry.secrets.get("tuya:client_secret"), "sec-xyz")

            # Ajustes (brillo/config) no se exponen en valores y no rompen sanitize
            self.assertEqual(integ._client_id(), "cid123")
            self.assertEqual(integ._client_secret(), "sec-xyz")

    async def test_sync_local_control_and_tools(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cloud = FakeCloud(devices=_cloud_devices(), details=_cloud_details())
            local = FakeLocal()
            registry, integ = await self._seed_and_sync(base, cloud, local)
            self.assertTrue(integ.configurado())
            self.assertTrue(registry.estado()[0]["configurado"])

            devices = integ._load_devices()
            self.assertEqual({d["id"]: d["kind"] for d in devices}, {"d1": "light", "d2": "plug"})
            self.assertEqual(devices[0]["local_key"], "lk1")
            self.assertEqual(devices[0]["ip"], "192.168.1.10")

            listed = await integ.execute("listar_dispositivos", {})
            self.assertIn("Foco Sala", listed)
            self.assertIn("Enchufe TV", listed)

            estado = await integ.execute("estado_luces", {})
            self.assertIn("Foco Sala", estado)
            self.assertIn("encendida", estado)
            self.assertIn("brillo 80%", estado)
            self.assertIn("temperatura 50%", estado)

            off = await integ.execute("controlar_luz", {"dispositivo": "Foco Sala", "accion": "apagar"})
            self.assertIn("apagada", off)
            self.assertEqual(local.set_calls[-1], ("Foco Sala", {"20": False}))
            self.assertEqual(cloud.sent, [])

            on = await integ.execute(
                "controlar_luz",
                {"dispositivo": "todas", "accion": "encender", "brillo": 70},
            )
            self.assertIn("brillo 70%", on)
            self.assertEqual(local.set_calls[-1], ("Foco Sala", {"20": True, "21": "white", "22": 700}))

            colour = await integ.execute(
                "controlar_luz",
                {"dispositivo": "Foco Sala", "accion": "color", "color": "#FF0000"},
            )
            self.assertIn("color", colour)
            self.assertEqual(
                local.set_calls[-1],
                ("Foco Sala", {"20": True, "21": "colour", "24": {"h": 0, "s": 1000, "v": 1000}}),
            )

            temp = await integ.execute(
                "controlar_luz",
                {"dispositivo": "Foco Sala", "accion": "temperatura", "temperatura": 30},
            )
            self.assertIn("temperatura 30%", temp)
            self.assertEqual(local.set_calls[-1], ("Foco Sala", {"20": True, "21": "white", "23": 300}))

            plug_on = await integ.execute(
                "controlar_enchufe", {"dispositivo": "Enchufe TV", "accion": "encender"}
            )
            self.assertIn("encendido", plug_on)
            self.assertEqual(local.set_calls[-1], ("Enchufe TV", {"1": True}))

            local.status_by_ip["192.168.1.11"] = {"1": True}
            plug_toggle = await integ.execute(
                "controlar_enchufe", {"dispositivo": "Enchufe TV", "accion": "alternar"}
            )
            self.assertIn("apagado", plug_toggle)
            self.assertEqual(local.set_calls[-1], ("Enchufe TV", {"1": False}))

            test_res = await integ.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("local", test_res["mensaje"])

    async def test_cloud_fallback_when_local_fails(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cloud = FakeCloud(devices=_cloud_devices(), details=_cloud_details())
            local = FakeLocal()
            _, integ = await self._seed_and_sync(base, cloud, local)
            local.fail_set = True

            res = await integ.execute("controlar_luz", {"dispositivo": "Foco Sala", "accion": "apagar"})
            self.assertIn("apagada", res)
            self.assertEqual(cloud.sent, [("d1", [{"code": "switch_led", "value": False}])])

            local.fail_status = True
            cloud.statuses["d1"] = [
                {"code": "switch_led", "value": True},
                {"code": "bright_value_v2", "value": 500},
            ]
            est = await integ.execute("estado_luces", {"dispositivo": "Foco Sala"})
            self.assertIn("encendida", est)
            self.assertIn("brillo 50%", est)

            test_res = await integ.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("cloud", test_res["mensaje"])

    async def test_plug_requires_confirmation_and_light_does_not(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cloud = FakeCloud(devices=_cloud_devices(), details=_cloud_details())
            local = FakeLocal()
            prompts: list[dict[str, Any]] = []
            cm = ConfirmationManager(default_timeout=5.0)

            async def deny(payload: dict[str, Any]) -> None:
                prompts.append(payload)
                await asyncio.sleep(0.01)
                cm.try_resolve_from_text("no")

            cm.on_prompt = deny
            registry, integ = self._build(base, cloud, local, confirmations=cm)
            registry.update_config("tuya", ajustes={"client_id": "cid123", "client_secret": "sec-xyz"})
            sync = await integ.start_auth()
            self.assertTrue(sync["ok"])
            local.status_by_ip = {"192.168.1.10": {"20": True}, "192.168.1.11": {"1": False}}

            spec_light = registry.tool_spec("controlar_luz")
            spec_plug = registry.tool_spec("controlar_enchufe")
            assert spec_light is not None and spec_plug is not None
            self.assertFalse(spec_light[1].requires_confirmation())
            self.assertTrue(spec_plug[1].requires_confirmation())

            denied = await registry.try_execute(
                "controlar_enchufe", {"dispositivo": "Enchufe TV", "accion": "encender"}
            )
            self.assertIn("cancelada por seguridad", denied.lower())
            self.assertEqual(len(prompts), 1)
            self.assertEqual(local.set_calls, [])

            async def approve(payload: dict[str, Any]) -> None:
                prompts.append(payload)
                await asyncio.sleep(0.01)
                cm.try_resolve_from_text("sí")

            cm.on_prompt = approve
            approved = await registry.try_execute(
                "controlar_enchufe", {"dispositivo": "Enchufe TV", "accion": "encender"}
            )
            self.assertIn("encendido", approved)
            self.assertEqual(len(prompts), 2)
            self.assertEqual(local.set_calls[-1], ("Enchufe TV", {"1": True}))

            light = await registry.try_execute(
                "controlar_luz", {"dispositivo": "Foco Sala", "accion": "encender"}
            )
            self.assertIn("encendida", light)
            self.assertEqual(len(prompts), 2)

    async def test_fast_intents_and_monitor_events(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            cloud = FakeCloud(devices=_cloud_devices(), details=_cloud_details())
            local = FakeLocal()
            _, integ = await self._seed_and_sync(base, cloud, local)

            self.assertEqual(
                integ.fast_intent("apaga las luces"),
                ("controlar_luz", {"dispositivo": "todas", "accion": "apagar"}, "asentir"),
            )
            self.assertEqual(
                integ.fast_intent("enciende el foco sala"),
                ("controlar_luz", {"dispositivo": "Foco Sala", "accion": "encender"}, "asentir"),
            )
            self.assertEqual(
                integ.fast_intent("apaga el enchufe tv"),
                ("controlar_enchufe", {"dispositivo": "Enchufe TV", "accion": "apagar"}, "asentir"),
            )
            self.assertIsNone(integ.fast_intent("cuéntame un chiste"))

            events: list[Any] = []

            async def collector(event: Any) -> None:
                events.append(event)

            integ._emit = collector
            local.status_by_ip = {"192.168.1.10": {"20": True, "22": 800}, "192.168.1.11": {"1": False}}
            await integ._poll_states()
            self.assertEqual(events, [])
            local.status_by_ip = {"192.168.1.10": {"20": False, "22": 800}, "192.168.1.11": {"1": False}}
            await integ._poll_states()
            self.assertEqual(len(events), 1)
            self.assertEqual(events[0].origen, "tuya")
            self.assertEqual(events[0].tipo, "device_state_changed")
            self.assertEqual(events[0].datos["nombre"], "Foco Sala")
            self.assertFalse(events[0].datos["power"])
            await integ._poll_states()
            self.assertEqual(len(events), 1)

            await integ.start(collector)
            await integ.stop()
            self.assertTrue(cloud.closed)

    async def test_ambiguous_names_invalid_input_and_delete_credentials(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            devices = _cloud_devices() + [
                {
                    "id": "d3",
                    "name": "Foco Recámara",
                    "category": "dj",
                    "online": True,
                    "status": [{"code": "switch_led", "value": False}],
                }
            ]
            details = _cloud_details() | {"d3": {"local_key": "lk3", "ip": "192.168.1.12"}}
            cloud = FakeCloud(devices=devices, details=details)
            local = FakeLocal()
            registry, integ = await self._seed_and_sync(base, cloud, local)

            ambiguous = await integ.execute("controlar_luz", {"dispositivo": "foco", "accion": "apagar"})
            self.assertIn("varios dispositivos", ambiguous.lower())

            bad_bright = await integ.execute(
                "controlar_luz", {"dispositivo": "Foco Sala", "accion": "brillo", "brillo": 250}
            )
            self.assertIn("brillo entre 1 y 100", bad_bright)

            bad_color = await integ.execute(
                "controlar_luz", {"dispositivo": "Foco Sala", "accion": "color", "color": "inventado"}
            )
            self.assertIn("color válido", bad_color)

            missing = await integ.execute("estado_luces", {"dispositivo": "No Existe"})
            self.assertIn("no encontré", missing.lower())

            removed = await registry.delete_credentials("tuya")
            self.assertIsNotNone(removed)
            self.assertGreaterEqual(removed, 2)
            self.assertFalse(integ.configurado())
            self.assertFalse(registry.estado()[0]["configurado"])


if __name__ == "__main__":
    unittest.main()
