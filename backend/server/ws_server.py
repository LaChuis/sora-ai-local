"""Servidor WebSocket asíncrono para estados en tiempo real y comandos desde Electron."""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import websockets
from websockets.asyncio.server import Server, ServerConnection

from config import WebSocketConfig

logger = logging.getLogger(__name__)

CommandCallback = Callable[[dict[str, Any]], Awaitable[None]]


class PetWebSocketServer:
    """Gestiona clientes Electron conectados y difunde cambios de estado."""

    def __init__(
        self,
        cfg: WebSocketConfig,
        on_client_command: CommandCallback | None = None,
    ) -> None:
        self.cfg = cfg
        self._on_client_command = on_client_command
        self._clients: set[ServerConnection] = set()
        self._server: Server | None = None
        self._current_state: str = "idle"

    async def _handler(self, websocket: ServerConnection) -> None:
        self._clients.add(websocket)
        logger.info("Frontend Electron conectado (%d cliente(s)).", len(self._clients))
        try:
            await websocket.send(json.dumps({"estado": self._current_state}))
            async for message in websocket:
                if self._on_client_command is not None:
                    try:
                        data = json.loads(message)
                        if isinstance(data, dict):
                            await self._on_client_command(data)
                    except json.JSONDecodeError:
                        logger.debug("Mensaje no JSON desde Electron: %s", message)
        except websockets.ConnectionClosed:
            pass
        finally:
            self._clients.discard(websocket)
            logger.info("Frontend Electron desconectado (%d cliente(s)).", len(self._clients))

    async def start(self) -> None:
        self._server = await websockets.serve(self._handler, self.cfg.host, self.cfg.port)
        logger.info("Servidor WebSocket escuchando en ws://%s:%d", self.cfg.host, self.cfg.port)

    async def broadcast_state(self, estado: str, **extra: Any) -> None:
        self._current_state = estado
        if not self._clients:
            return

        payload = json.dumps({"estado": estado, **extra}, ensure_ascii=False)
        stale: list[ServerConnection] = []
        for client in list(self._clients):
            try:
                await client.send(payload)
            except websockets.ConnectionClosed:
                stale.append(client)
        for client in stale:
            self._clients.discard(client)

    async def broadcast_extra(self, **extra: Any) -> None:
        """Envia un paquete informativo SIN alterar el estado del avatar.

        Se usa para datos que acompañan al estado (nivel de voz del usuario,
        metricas...). El campo "estado" va a null y el cliente Electron lo
        ignora, de modo que la postura actual no se pisa.
        """
        if not self._clients:
            return

        payload = json.dumps({"estado": None, **extra}, ensure_ascii=False)
        stale: list[ServerConnection] = []
        for client in list(self._clients):
            try:
                await client.send(payload)
            except websockets.ConnectionClosed:
                stale.append(client)
        for client in stale:
            self._clients.discard(client)

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
