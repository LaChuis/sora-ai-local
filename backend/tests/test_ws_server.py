"""Pruebas WebSocket de extremo a extremo para PetWebSocketServer."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import websockets

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from config import WebSocketConfig
from server.ws_server import PetWebSocketServer

TOKEN = "token-de-prueba"


class TestPetWebSocketServer(unittest.IsolatedAsyncioTestCase):
    async def _start_server(
        self, tmp: str, on_cmd: Any = None
    ) -> tuple[PetWebSocketServer, str]:
        cfg = WebSocketConfig(
            host="127.0.0.1",
            port=0,
            token=TOKEN,
            token_file=Path(tmp) / "ws_token.txt",
        )
        srv = PetWebSocketServer(cfg, on_client_command=on_cmd)
        await srv.start()
        assert srv._server is not None
        port = srv._server.sockets[0].getsockname()[1]
        return srv, f"ws://127.0.0.1:{port}"

    async def test_handshake_broadcast_extra_and_client_commands(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            received_commands: list[dict[str, Any]] = []
            cmd_event = asyncio.Event()

            async def on_cmd(data: dict[str, Any]) -> None:
                received_commands.append(data)
                cmd_event.set()

            srv, uri = await self._start_server(tmp, on_cmd=on_cmd)
            try:
                async with websockets.connect(
                    f"{uri}?token={TOKEN}",
                    proxy=None,
                    additional_headers={"Origin": "file://"},
                ) as ws:
                    # 1. Handshake inicial
                    first = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                    self.assertEqual(first.get("estado"), "idle")

                    # 2. Broadcast de estado con payload extra
                    await srv.broadcast_state("hablando", texto="Hola mundo", nivel=0.5)
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                    self.assertEqual(msg["estado"], "hablando")
                    self.assertEqual(msg["texto"], "Hola mundo")
                    self.assertEqual(msg["nivel"], 0.5)

                    # 3. broadcast_extra mantiene estado=None sin pisar _current_state
                    await srv.broadcast_extra(nivel_usuario=0.33, nivel=0.0, tts_active=False)
                    extra = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                    self.assertIsNone(extra["estado"])
                    self.assertEqual(extra["nivel_usuario"], 0.33)
                    self.assertEqual(extra["nivel"], 0.0)
                    self.assertFalse(extra["tts_active"])
                    self.assertEqual(srv._current_state, "hablando")

                    # 4. Mensaje no-JSON no tumba el servidor; luego comando JSON válido sí llega
                    await ws.send("esto no es json")
                    await ws.send(
                        json.dumps(
                            {"accion": "confirmar_accion", "id": "req1", "aprobado": True}
                        )
                    )
                    await asyncio.wait_for(cmd_event.wait(), timeout=2.0)

                    self.assertEqual(len(received_commands), 1)
                    self.assertEqual(received_commands[0]["accion"], "confirmar_accion")
                    self.assertTrue(received_commands[0]["aprobado"])
            finally:
                await srv.stop()

    async def test_ws_requires_token_and_origin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            srv, uri = await self._start_server(tmp)
            try:
                # Sin token: rechazado en el handshake.
                with self.assertRaises(websockets.exceptions.InvalidStatus) as no_token:
                    async with websockets.connect(uri, proxy=None):
                        pass
                self.assertEqual(no_token.exception.response.status_code, 401)

                # Token incorrecto: rechazado.
                with self.assertRaises(websockets.exceptions.InvalidStatus) as bad_token:
                    async with websockets.connect(
                        f"{uri}?token=incorrecto", proxy=None
                    ):
                        pass
                self.assertEqual(bad_token.exception.response.status_code, 401)

                # Token correcto pero Origin ajeno: rechazado.
                with self.assertRaises(websockets.exceptions.InvalidStatus) as bad_origin:
                    async with websockets.connect(
                        f"{uri}?token={TOKEN}",
                        proxy=None,
                        additional_headers={"Origin": "http://evil.example"},
                    ):
                        pass
                self.assertEqual(bad_origin.exception.response.status_code, 403)

                # Authorization: Bearer también se acepta.
                async with websockets.connect(
                    uri,
                    proxy=None,
                    additional_headers={
                        "Origin": "file://",
                        "Authorization": f"Bearer {TOKEN}",
                    },
                ) as ws:
                    first = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
                    self.assertEqual(first.get("estado"), "idle")
            finally:
                await srv.stop()

    async def test_token_is_persisted_for_electron(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            token_file = Path(tmp) / "runtime" / "ws_token.txt"
            cfg = WebSocketConfig(
                host="127.0.0.1", port=0, token="", token_file=token_file
            )
            srv = PetWebSocketServer(cfg)
            try:
                self.assertTrue(token_file.exists())
                self.assertEqual(token_file.read_text(encoding="utf-8").strip(), srv.token)
                self.assertTrue(srv.token)
            finally:
                await srv.stop()


if __name__ == "__main__":
    unittest.main()
