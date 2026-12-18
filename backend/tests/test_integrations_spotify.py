"""Pruebas de la integración de Spotify (PKCE, Web API simulada, monitor) y teclas multimedia."""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from integrations.config_store import IntegrationConfigStore
from integrations.media_keys import MediaKeysIntegration
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from integrations.spotify import SpotifyIntegration
from integrations.spotify.client import SpotifyClient
from integrations.spotify.oauth import build_pkce_pair
from memory.memory_store import MemoryStore
from tools.local_tools import LocalTools


def _seed_tokens(secrets: SecretStore, *, access: str = "acc", refresh: str = "ref", expires_in: float = 3600.0) -> None:
    secrets.set("spotify:access_token", access)
    secrets.set("spotify:refresh_token", refresh)
    secrets.set("spotify:expires_at", str(time.time() + expires_in))


def _make_integration(
    tmp: Path,
    *,
    api_handler,
    oauth_handler=None,
    client_id: str | None = "client-id-test",
    opened: list[str] | None = None,
) -> tuple[IntegrationConfigStore, SecretStore, SpotifyIntegration]:
    config = IntegrationConfigStore(tmp / "integrations.json")
    if client_id is not None:
        config.set("spotify", ajustes={"client_id": client_id})
    secrets = SecretStore(tmp / "secrets.json")
    client = SpotifyClient(
        secrets,
        lambda: str(config.get("spotify")["ajustes"].get("client_id") or ""),
        api_transport=httpx.MockTransport(api_handler),
        oauth_transport=httpx.MockTransport(oauth_handler) if oauth_handler else None,
    )
    opened_list = opened if opened is not None else []
    integration = SpotifyIntegration(
        config=config,
        secrets=secrets,
        api_port=8766,
        browser_opener=opened_list.append,
        client=client,
        poll_seconds=0.05,
    )
    return config, secrets, integration


def _currently_playing(track_id: str, name: str, *, playing: bool = True) -> dict[str, Any]:
    return {
        "is_playing": playing,
        "progress_ms": 1000,
        "device": {"name": "PC Sora"},
        "item": {
            "id": track_id,
            "uri": f"spotify:track:{track_id}",
            "name": name,
            "artists": [{"name": "Artista A"}],
            "album": {"name": "Álbum Z"},
        },
    }


class TestSpotifyPkce(unittest.TestCase):
    def test_pkce_pair_format(self) -> None:
        verifier, challenge = build_pkce_pair()
        self.assertGreaterEqual(len(verifier), 43)
        self.assertGreaterEqual(len(challenge), 43)
        self.assertNotIn("=", verifier)
        self.assertNotIn("=", challenge)
        verifier2, challenge2 = build_pkce_pair()
        self.assertNotEqual(verifier, verifier2)
        self.assertNotEqual(challenge, challenge2)


class TestSpotifyIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_oauth_flow_and_state_validation(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            requests: list[httpx.Request] = []

            def oauth_handler(request: httpx.Request) -> httpx.Response:
                requests.append(request)
                self.assertEqual(request.url.host, "accounts.spotify.com")
                body = parse_qs(request.content.decode("utf-8"))
                self.assertEqual(body.get("grant_type"), ["authorization_code"])
                self.assertEqual(body.get("code"), ["codigo-123"])
                self.assertEqual(body.get("client_id"), ["client-id-test"])
                self.assertEqual(body.get("redirect_uri"), ["http://127.0.0.1:8766/integrations/spotify/auth/callback"])
                self.assertTrue(body.get("code_verifier"))
                return httpx.Response(
                    200,
                    json={"access_token": "acc", "refresh_token": "ref", "expires_in": 3600, "scope": "x"},
                )

            opened: list[str] = []
            _, secrets, integration = _make_integration(
                Path(tmp),
                api_handler=lambda request: httpx.Response(204),
                oauth_handler=oauth_handler,
                opened=opened,
            )
            self.assertFalse(integration.configurado())

            start = await integration.start_auth()
            self.assertTrue(start["ok"])
            self.assertTrue(start["abierto"])
            url = start["url"]
            self.assertIn("accounts.spotify.com/authorize", url)
            self.assertEqual(opened, [url])
            query = parse_qs(urlparse(url).query)
            self.assertEqual(query["client_id"], ["client-id-test"])
            self.assertEqual(query["code_challenge_method"], ["S256"])
            self.assertEqual(query["redirect_uri"], ["http://127.0.0.1:8766/integrations/spotify/auth/callback"])
            state = query["state"][0]

            bad = await integration.handle_auth_callback({"state": "otro", "code": "codigo-123"})
            self.assertFalse(bad["ok"])
            self.assertIn("estado oauth", bad["error"].lower())

            ok = await integration.handle_auth_callback({"state": state, "code": "codigo-123"})
            self.assertTrue(ok["ok"])
            self.assertEqual(len(requests), 1)
            self.assertTrue(integration.configurado())
            self.assertEqual(secrets.get("spotify:access_token"), "acc")
            self.assertEqual(secrets.get("spotify:refresh_token"), "ref")

            replay = await integration.handle_auth_callback({"state": state, "code": "codigo-123"})
            self.assertFalse(replay["ok"])

            estado = integration.estado()
            self.assertTrue(estado["conectado"])
            self.assertEqual(estado["detalles"]["redirect_uri"], "http://127.0.0.1:8766/integrations/spotify/auth/callback")
            self.assertEqual(estado["detalles"]["valores"]["client_id"], "client-id-test")
            self.assertEqual(estado["detalles"]["campos_config"][0]["clave"], "client_id")

    async def test_start_auth_requires_client_id(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            _, _, integration = _make_integration(
                Path(tmp),
                api_handler=lambda request: httpx.Response(204),
                client_id=None,
            )
            res = await integration.start_auth()
            self.assertFalse(res["ok"])
            self.assertIn("client id", res["error"].lower())
            self.assertIn("127.0.0.1:8766", res["error"])

    async def test_tools_against_mock_api(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            requests: list[httpx.Request] = []

            def api_handler(request: httpx.Request) -> httpx.Response:
                requests.append(request)
                self.assertEqual(request.headers.get("authorization"), "Bearer acc")
                path = request.url.path
                if request.method == "GET" and path == "/v1/me/player/currently-playing":
                    return httpx.Response(200, json=_currently_playing("t1", "Canción X"))
                if request.method == "GET" and path == "/v1/search":
                    self.assertEqual(request.url.params.get("q"), "canción x")
                    self.assertEqual(request.url.params.get("type"), "track")
                    return httpx.Response(
                        200,
                        json={
                            "tracks": {
                                "items": [
                                    {
                                        "uri": "spotify:track:abc",
                                        "name": "Canción X",
                                        "artists": [{"name": "Artista A"}],
                                        "album": {"name": "Álbum Z"},
                                    }
                                ]
                            }
                        },
                    )
                if request.method == "PUT" and path == "/v1/me/player/pause":
                    return httpx.Response(204)
                if request.method == "POST" and path == "/v1/me/player/next":
                    return httpx.Response(204)
                if request.method == "PUT" and path == "/v1/me/player/play":
                    return httpx.Response(204)
                return httpx.Response(500, json={"error": {"message": f"no mock para {request.method} {path}"}})

            _, secrets, integration = _make_integration(Path(tmp), api_handler=api_handler)
            _seed_tokens(secrets)

            playing = await integration.execute("que_suena", {})
            self.assertIn("Canción X", playing)
            self.assertIn("Artista A", playing)
            self.assertIn("PC Sora", playing)

            paused = await integration.execute("control_reproduccion", {"accion": "pause"})
            self.assertIn("pausada", paused.lower())

            nxt = await integration.execute("control_reproduccion", {"accion": "siguiente"})
            self.assertIn("siguiente", nxt.lower())

            played = await integration.execute("reproducir_en_spotify", {"consulta": "canción x"})
            self.assertIn("Reproduciendo", played)
            self.assertIn("Canción X", played)
            play_requests = [r for r in requests if r.method == "PUT" and r.url.path == "/v1/me/player/play"]
            self.assertTrue(play_requests)
            self.assertEqual(json.loads(play_requests[-1].content), {"uris": ["spotify:track:abc"]})

            test_res = await integration.test()
            self.assertTrue(test_res["ok"])
            self.assertIn("Conectado", test_res["mensaje"])

    async def test_play_transfers_to_available_device_on_404(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            calls: list[str] = []

            def api_handler(request: httpx.Request) -> httpx.Response:
                path = request.url.path
                calls.append(f"{request.method} {path}")
                if request.method == "GET" and path == "/v1/search":
                    return httpx.Response(200, json={"tracks": {"items": [{"uri": "spotify:track:zzz", "name": "Tema Z"}]}})
                if request.method == "PUT" and path == "/v1/me/player/play":
                    if request.url.params.get("device_id") == "dev1":
                        return httpx.Response(204)
                    return httpx.Response(
                        404,
                        json={"error": {"message": "Player command failed: No active device found", "reason": "NO_ACTIVE_DEVICE"}},
                    )
                if request.method == "GET" and path == "/v1/me/player/devices":
                    return httpx.Response(
                        200,
                        json={"devices": [{"id": "dev1", "is_active": False, "type": "Computer", "name": "PC"}]},
                    )
                if request.method == "PUT" and path == "/v1/me/player":
                    return httpx.Response(204)
                return httpx.Response(500, json={"error": {"message": "no mock"}})

            _, secrets, integration = _make_integration(Path(tmp), api_handler=api_handler)
            _seed_tokens(secrets)

            result = await integration.execute("reproducir_en_spotify", {"consulta": "tema z"})
            self.assertIn("Reproduciendo", result)
            self.assertIn("GET /v1/me/player/devices", calls)
            self.assertIn("PUT /v1/me/player", calls)
            self.assertEqual(calls[-1], "PUT /v1/me/player/play")

    async def test_premium_error_and_token_refresh(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            seen_auth: list[str] = []
            refresh_calls: list[str] = []

            def oauth_handler(request: httpx.Request) -> httpx.Response:
                refresh_calls.append(request.content.decode("utf-8"))
                return httpx.Response(200, json={"access_token": "nuevo", "expires_in": 3600})

            def api_handler(request: httpx.Request) -> httpx.Response:
                auth = request.headers.get("authorization", "")
                seen_auth.append(auth)
                path = request.url.path
                if request.method == "PUT" and path == "/v1/me/player/pause":
                    return httpx.Response(
                        403,
                        json={"error": {"message": "Player command failed: Premium required", "reason": "PREMIUM_REQUIRED"}},
                    )
                if request.method == "GET" and path == "/v1/me/player/currently-playing":
                    if auth == "Bearer nuevo":
                        return httpx.Response(200, json=_currently_playing("t9", "Tema Nuevo"))
                    return httpx.Response(401, json={"error": {"message": "The access token expired"}})
                return httpx.Response(500, json={"error": {"message": "no mock"}})

            _, secrets, integration = _make_integration(
                Path(tmp),
                api_handler=api_handler,
                oauth_handler=oauth_handler,
            )
            _seed_tokens(secrets, access="viejo", expires_in=3600)

            premium = await integration.execute("control_reproduccion", {"accion": "pause"})
            self.assertIn("Premium", premium)

            playing = await integration.execute("que_suena", {})
            self.assertIn("Tema Nuevo", playing)
            self.assertIn("grant_type=refresh_token", refresh_calls[0])
            self.assertEqual(secrets.get("spotify:access_token"), "nuevo")
            self.assertIn("Bearer viejo", seen_auth)
            self.assertIn("Bearer nuevo", seen_auth)

    async def test_expired_session_message_when_refresh_fails(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            def oauth_handler(request: httpx.Request) -> httpx.Response:
                return httpx.Response(400, json={"error": "invalid_grant"})

            _, secrets, integration = _make_integration(
                Path(tmp),
                api_handler=lambda request: httpx.Response(200, json={}),
                oauth_handler=oauth_handler,
            )
            _seed_tokens(secrets, access="viejo", expires_in=-10)
            res = await integration.execute("que_suena", {})
            self.assertIn("sesión de spotify expiró", res.lower())

    async def test_fast_intents(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            _, _, integration = _make_integration(
                Path(tmp),
                api_handler=lambda request: httpx.Response(204),
            )
            self.assertEqual(
                integration.fast_intent("pausa la música"),
                ("control_reproduccion", {"accion": "pause"}, "asentir"),
            )
            self.assertEqual(
                integration.fast_intent("Sora, siguiente canción"),
                ("control_reproduccion", {"accion": "siguiente"}, "asentir"),
            )
            self.assertEqual(
                integration.fast_intent("qué está sonando"),
                ("que_suena", {}, "explicando"),
            )
            self.assertIsNone(integration.fast_intent("cuéntame un chiste"))

    async def test_monitor_emits_only_on_changes(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            responses: list[httpx.Response] = [
                httpx.Response(200, json=_currently_playing("t1", "Tema Uno")),
                httpx.Response(200, json=_currently_playing("t1", "Tema Uno")),
                httpx.Response(200, json=_currently_playing("t2", "Tema Dos", playing=False)),
                httpx.Response(204),
            ]

            def api_handler(request: httpx.Request) -> httpx.Response:
                return responses.pop(0)

            _, secrets, integration = _make_integration(Path(tmp), api_handler=api_handler)
            _seed_tokens(secrets)
            events: list[Any] = []

            async def collector(event: Any) -> None:
                events.append(event)

            integration._emit = collector
            await integration._poll_now_playing()
            await integration._poll_now_playing()
            await integration._poll_now_playing()
            await integration._poll_now_playing()

            self.assertEqual([e.tipo for e in events], ["track_changed", "track_changed", "playback_stopped"])
            self.assertEqual(events[0].datos["track"], "Tema Uno")
            self.assertEqual(events[1].datos["track"], "Tema Dos")
            self.assertFalse(events[1].datos["is_playing"])
            self.assertEqual(events[1].origen, "spotify")

            await integration.start(collector)
            await integration.stop()

    async def test_registry_filters_and_dispatches_spotify_tools(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            paused_requests: list[str] = []

            def api_handler(request: httpx.Request) -> httpx.Response:
                paused_requests.append(f"{request.method} {request.url.path}")
                if request.method == "PUT" and request.url.path == "/v1/me/player/pause":
                    return httpx.Response(204)
                return httpx.Response(500, json={"error": {"message": "no mock"}})

            secrets = SecretStore(base / "secrets.json")
            _seed_tokens(secrets)
            config = IntegrationConfigStore(base / "integrations.json")
            config.set("spotify", ajustes={"client_id": "cid"})
            client = SpotifyClient(
                secrets,
                lambda: "cid",
                api_transport=httpx.MockTransport(api_handler),
            )
            spotify = SpotifyIntegration(config=config, secrets=secrets, client=client, browser_opener=lambda url: None)

            registry = IntegrationRegistry(config_path=base / "integrations.json", secrets=secrets)
            registry.register(spotify)
            registry.register(MediaKeysIntegration(key_sender=lambda code: None))

            tools = LocalTools(memory=MemoryStore(base / "mem"), workspace_dir=base / "ws", integrations=registry)
            music_names = {s["function"]["name"] for s in tools.get_schemas(["music"])}
            self.assertEqual(
                music_names,
                {"reproducir_en_spotify", "control_reproduccion", "que_suena", "control_multimedia"},
            )
            self.assertNotIn("abrir_aplicacion", music_names)
            self.assertIn("music", tools.known_domains())

            reply = await registry.try_fast_intent("pausa la música")
            self.assertEqual(reply, "[asentir] Reproducción pausada en Spotify.")
            self.assertEqual(paused_requests, ["PUT /v1/me/player/pause"])


class TestMediaKeysIntegration(unittest.IsolatedAsyncioTestCase):
    async def test_media_keys_execute_and_fast_intents(self) -> None:
        sent: list[int] = []
        media = MediaKeysIntegration(key_sender=sent.append)
        self.assertEqual(media.dominios, ("music",))
        self.assertFalse(media.requiere_internet)
        self.assertTrue(media.configurado())
        spec = media.tools()[0]
        self.assertEqual(spec.name, "control_multimedia")

        res = await media.execute("control_multimedia", {"accion": "reproducir_pausa"})
        self.assertIn("reproducir", res.lower())
        self.assertEqual(sent, [0xB3])

        await media.execute("control_multimedia", {"accion": "siguiente"})
        await media.execute("control_multimedia", {"accion": "subir_volumen"})
        await media.execute("control_multimedia", {"accion": "bajar_volumen"})
        await media.execute("control_multimedia", {"accion": "silenciar"})
        self.assertEqual(sent, [0xB3, 0xB0, 0xAF, 0xAE, 0xAD])

        unknown = await media.execute("control_multimedia", {"accion": "no_existe"})
        self.assertIn("no reconocida", unknown.lower())

        self.assertEqual(
            media.fast_intent("sube el volumen"),
            ("control_multimedia", {"accion": "subir_volumen"}, "asentir"),
        )
        self.assertEqual(
            media.fast_intent("pausa la música"),
            ("control_multimedia", {"accion": "reproducir_pausa"}, "asentir"),
        )
        self.assertIsNone(media.fast_intent("qué hora es"))
        self.assertIn("volumen", media.tool_hints())

    async def test_media_keys_via_registry_when_spotify_unavailable(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            sent: list[int] = []
            registry = IntegrationRegistry(
                config_path=base / "integrations.json",
                secrets=SecretStore(base / "secrets.json"),
            )
            registry.register(MediaKeysIntegration(key_sender=sent.append))
            tools = LocalTools(memory=MemoryStore(base / "mem"), workspace_dir=base / "ws", integrations=registry)
            self.assertEqual(
                await registry.try_fast_intent("pausa la música"),
                "[asentir] Reproducir/pausa enviado al reproductor activo.",
            )
            self.assertEqual(sent, [0xB3])
            result = await tools.execute_async("control_multimedia", {"accion": "siguiente"})
            self.assertIn("siguiente", result.lower())
            self.assertEqual(sent, [0xB3, 0xB0])


if __name__ == "__main__":
    unittest.main()
