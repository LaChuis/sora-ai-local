"""Pruebas HTTP de la API de integraciones: token local, origen web, flag y CRUD."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

from starlette.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from audio.tts import PiperTTSEngine
from config import config
from integrations.alexa import AlexaIntegration
from integrations.base import ToolPolicy, ToolSpec
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from memory.sora_store import SoraStore
from server.http_api import create_sora_api_app


def _schema(name: str) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": "Herramienta falsa",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    }


class FakeIntegration:
    id = "fake"
    nombre = "Integración Falsa"
    dominios = ("fake_domain",)
    requiere_internet = False

    def __init__(self) -> None:
        self.disconnected = False

    def configurado(self) -> bool:
        return True

    def tools(self) -> list[ToolSpec]:
        return [ToolSpec(name="fake_leer", schema=_schema("fake_leer"), policy=ToolPolicy.READ)]

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        return "ok"

    def estado(self) -> dict[str, Any]:
        return {"conectado": True}

    async def test(self) -> dict[str, Any]:
        return {"ok": True, "mensaje": "Conexión falsa correcta."}

    async def start_auth(self) -> dict[str, Any]:
        return {"ok": True, "url": "https://example.test/authorize", "mensaje": "Abre el navegador."}

    async def handle_auth_callback(self, params: dict[str, Any]) -> dict[str, Any]:
        if params.get("state") == "ok":
            return {"ok": True, "mensaje": "Vinculado."}
        return {"ok": False, "error": "state inválido"}

    async def on_disconnect(self) -> None:
        self.disconnected = True


class TestIntegrationsHttp(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self.tmp.name)
        self.store = SoraStore(self.base)
        self.tts = PiperTTSEngine(config.tts)
        self.token = "test-token-0123456789abcdef0123456789abcdef"
        self.flags = self.base / "flags.json"
        self.flags.write_text(json.dumps({"sections": {"integraciones": True}}), encoding="utf-8")
        self.registry = IntegrationRegistry(
            config_path=self.base / "integrations.json",
            secrets=SecretStore(self.base / "secrets.json"),
        )
        self.fake = FakeIntegration()
        self.registry.register(self.fake)
        self.app = create_sora_api_app(
            self.store,
            self.tts,
            system_flags_path=self.flags,
            integration_registry=self.registry,
            local_api_token=self.token,
        )
        self.client = TestClient(self.app)
        self.headers = {"X-Sora-Token": self.token}

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_token_and_origin_guard(self) -> None:
        self.assertEqual(self.client.get("/integrations").status_code, 401)
        bad = self.client.get("/integrations", headers={"X-Sora-Token": "token-incorrecto"})
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(bad.json().get("code"), "UNAUTHORIZED")

        web = self.client.get(
            "/integrations",
            headers={**self.headers, "Origin": "http://evil.example"},
        )
        self.assertEqual(web.status_code, 403)
        self.assertEqual(web.json().get("code"), "FORBIDDEN_ORIGIN")

        ok = self.client.get("/integrations", headers=self.headers)
        self.assertEqual(ok.status_code, 200)
        data = ok.json()
        self.assertTrue(data["ok"])
        ids = [i["id"] for i in data["integraciones"]]
        self.assertIn("fake", ids)
        item = next(i for i in data["integraciones"] if i["id"] == "fake")
        self.assertTrue(item["habilitado"])
        self.assertTrue(item["configurado"])
        self.assertTrue(item["auth_disponible"])

    def test_config_toggle_and_validation(self) -> None:
        res = self.client.put(
            "/integrations/fake/config",
            headers=self.headers,
            json={"habilitado": False},
        )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()["integracion"]["habilitado"])

        listing = self.client.get("/integrations", headers=self.headers).json()["integraciones"]
        self.assertFalse(next(i for i in listing if i["id"] == "fake")["habilitado"])
        saved = json.loads((self.base / "integrations.json").read_text(encoding="utf-8"))
        self.assertFalse(saved["integraciones"]["fake"]["habilitado"])

        missing = self.client.put("/integrations/otra/config", headers=self.headers, json={"habilitado": True})
        self.assertEqual(missing.status_code, 404)
        invalid = self.client.put("/integrations/fake/config", headers=self.headers, json={"habilitado": "si"})
        self.assertEqual(invalid.status_code, 400)
        no_token = self.client.put("/integrations/fake/config", json={"habilitado": True})
        self.assertEqual(no_token.status_code, 401)

    def test_test_auth_callback_and_credentials(self) -> None:
        res = self.client.post("/integrations/fake/test", headers=self.headers)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["ok"])
        self.assertIn("falsa", res.json()["resultado"]["mensaje"].lower())

        missing = self.client.post("/integrations/otra/test", headers=self.headers)
        self.assertEqual(missing.status_code, 404)

        auth = self.client.post("/integrations/fake/auth/start", headers=self.headers)
        self.assertEqual(auth.status_code, 200)
        self.assertEqual(auth.json().get("url"), "https://example.test/authorize")

        callback = self.client.get("/integrations/fake/auth/callback?code=abc&state=ok")
        self.assertEqual(callback.status_code, 200)
        self.assertTrue(callback.json()["ok"])
        bad_callback = self.client.get("/integrations/fake/auth/callback?code=abc&state=malo")
        self.assertEqual(bad_callback.status_code, 400)

        if self.registry.secrets.available():
            self.registry.secrets.set("fake:token", "secret-value")
            self.registry.secrets.set("otra:token", "keep")
        deleted = self.client.delete("/integrations/fake/credentials", headers=self.headers)
        self.assertEqual(deleted.status_code, 200)
        self.assertTrue(deleted.json()["ok"])
        self.assertTrue(self.fake.disconnected)
        if self.registry.secrets.available():
            self.assertEqual(deleted.json()["secretos_eliminados"], 1)
            self.assertEqual(self.registry.secrets.get("otra:token"), "keep")
        unauth = self.client.delete("/integrations/fake/credentials")
        self.assertEqual(unauth.status_code, 401)

    def test_commands_use_inbound_channel(self) -> None:
        calls: list[tuple[str, str, bool]] = []

        async def handler(texto: str, origen: str, hablar: bool) -> str:
            calls.append((texto, origen, hablar))
            return f"respuesta a {texto}"

        self.registry.inbound.set_handler(handler)
        res = self.client.post(
            "/integrations/commands",
            headers=self.headers,
            json={"texto": "hola sora", "origen": "movil", "hablar": False},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["respuesta"], "respuesta a hola sora")
        self.assertEqual(calls, [("hola sora", "movil", False)])

        empty = self.client.post("/integrations/commands", headers=self.headers, json={"texto": "  "})
        self.assertEqual(empty.status_code, 400)
        no_token = self.client.post("/integrations/commands", json={"texto": "hola"})
        self.assertEqual(no_token.status_code, 401)

    def test_feature_flag_disabled_blocks_routes(self) -> None:
        self.flags.write_text(json.dumps({"sections": {"integraciones": False}}), encoding="utf-8")
        try:
            res = self.client.get("/integrations", headers=self.headers)
            self.assertEqual(res.status_code, 403)
            self.assertEqual(res.json().get("code"), "FEATURE_DISABLED")
        finally:
            self.flags.write_text(json.dumps({"sections": {"integraciones": True}}), encoding="utf-8")

    def test_remote_page_and_local_origin(self) -> None:
        self.assertEqual(self.client.get("/integrations/remote").status_code, 401)
        self.assertEqual(self.client.get("/integrations/remote?token=malo").status_code, 401)
        page = self.client.get(f"/integrations/remote?token={self.token}")
        self.assertEqual(page.status_code, 200)
        self.assertIn("Sora Remoto", page.text)
        self.assertIn(self.token, page.text)
        self.assertIn("/integrations/commands", page.text)

        async def handler(texto: str, origen: str, hablar: bool) -> str:
            return f"remoto:{texto}:{origen}"

        self.registry.inbound.set_handler(handler)
        res = self.client.post(
            "/integrations/commands",
            headers={**self.headers, "Origin": "http://127.0.0.1:8766"},
            json={"texto": "hola", "origen": "remoto", "hablar": False},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["respuesta"], "remoto:hola:remoto")

    def test_alexa_utterance_endpoint(self) -> None:
        alexa_flags = self.base / "flags_alexa.json"
        alexa_flags.write_text(
            json.dumps({"sections": {"integraciones": True}, "integrations": {"alexa": True}}),
            encoding="utf-8",
        )
        registry2 = IntegrationRegistry(
            config_path=self.base / "integrations_alexa.json",
            secrets=SecretStore(self.base / "secrets_alexa.json"),
        )
        alexa = AlexaIntegration(config=registry2.config, secrets=registry2.secrets)

        async def submit(texto: str, origen: str, hablar: bool) -> str:
            return f"alexa:{texto}:{hablar}"

        alexa.set_submitter(submit)
        registry2.register(alexa)
        app2 = create_sora_api_app(
            self.store,
            self.tts,
            system_flags_path=alexa_flags,
            integration_registry=registry2,
            local_api_token=self.token,
        )
        client2 = TestClient(app2)
        payload = {
            "version": "1.0",
            "session": {"sessionId": "s1"},
            "request": {
                "type": "IntentRequest",
                "intent": {
                    "name": "SoraPreguntaIntent",
                    "slots": {"pregunta": {"name": "pregunta", "value": "apaga las luces"}},
                },
            },
        }
        no_token = client2.post("/integrations/alexa/utterance", json=payload)
        self.assertEqual(no_token.status_code, 401)
        ok = client2.post(f"/integrations/alexa/utterance?token={self.token}", json=payload)
        self.assertEqual(ok.status_code, 200)
        data = ok.json()
        self.assertEqual(data["response"]["outputSpeech"]["text"], "alexa:apaga las luces:False")
        self.assertFalse(data["response"]["shouldEndSession"])

        listing = client2.get("/integrations", headers=self.headers)
        ids = [i["id"] for i in listing.json()["integraciones"]]
        self.assertIn("alexa", ids)

        alexa_flags.write_text(
            json.dumps({"sections": {"integraciones": True}, "integrations": {"alexa": False}}),
            encoding="utf-8",
        )
        disabled = client2.post(f"/integrations/alexa/utterance?token={self.token}", json=payload)
        self.assertEqual(disabled.status_code, 403)
        self.assertEqual(disabled.json().get("code"), "FEATURE_DISABLED")

    def test_spotify_flag_defaults_off_and_can_be_toggled(self) -> None:
        flags_file = self.base / "flags_spotify.json"
        from server.feature_flags import get_system_flags, is_flag_enabled, update_system_flags

        defaults = get_system_flags(flags_file)
        self.assertIn("integrations", defaults)
        self.assertFalse(defaults["integrations"]["spotify"])
        self.assertFalse(defaults["integrations"]["alexa"])
        self.assertFalse(is_flag_enabled("integrations", "spotify", flags_file))
        self.assertFalse(is_flag_enabled("integrations", "alexa", flags_file))

        updated = update_system_flags({"integrations": {"spotify": True}}, flags_file)
        self.assertTrue(updated["integrations"]["spotify"])
        self.assertTrue(is_flag_enabled("integrations", "spotify", flags_file))

        res = self.client.put(
            "/system/flags",
            json={"integrations": {"spotify": False}},
        )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()["flags"]["integrations"]["spotify"])


if __name__ == "__main__":
    unittest.main()
