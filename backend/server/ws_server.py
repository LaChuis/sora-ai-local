"""Servidor WebSocket asíncrono para estados en tiempo real y comandos desde Electron.

Seguridad (P0-2 / F2-01):
* exige un token efímero en el handshake (``?token=``, ``Authorization: Bearer``
  o ``X-Sora-Token``); el token se genera al arrancar y se publica en un archivo
  local legible solo por el usuario para que Electron lo consuma;
* valida el ``Origin`` contra una allowlist (``file://``, ``null``, localhost);
* limita el tamaño de los mensajes entrantes.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import secrets
from collections.abc import Awaitable, Callable
from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import websockets
from config import WebSocketConfig
from websockets.asyncio.server import Server, ServerConnection
from websockets.http11 import Request

logger = logging.getLogger(__name__)

CommandCallback = Callable[[dict[str, Any]], Awaitable[None]]

_TOKEN_ENV = "SORA_WS_TOKEN"


def load_or_create_token(token_file: Path, explicit: str = "") -> str:
    """Devuelve el token del servidor, generándolo y persistiéndolo si falta.

    El archivo se escribe con permisos de usuario (0600 en POSIX) y se reutiliza
    entre reinicios para que el cliente Electron no quede desincronizado.
    """
    if explicit.strip():
        token = explicit.strip()
    else:
        token = ""
        try:
            token = token_file.read_text(encoding="utf-8").strip()
        except OSError:
            token = ""
        if not token:
            token = secrets.token_urlsafe(32)

    try:
        token_file.parent.mkdir(parents=True, exist_ok=True)
        token_file.write_text(token + "\n", encoding="utf-8")
        if os.name != "nt":
            os.chmod(token_file, 0o600)
    except OSError as exc:  # pragma: no cover - depende del sistema de archivos
        logger.warning("No se pudo persistir el token WebSocket: %s", exc)
    return token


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
        self._token = load_or_create_token(cfg.token_file, cfg.token)

    @property
    def token(self) -> str:
        """Token vigente (útil para pruebas y para el cliente local)."""
        return self._token

    def _origin_allowed(self, origin: str | None) -> bool:
        if not origin:
            # Clientes que no son navegadores (script local, tests) no envían
            # Origin; el token sigue siendo la autenticación obligatoria.
            return True
        normalized = origin.strip().lower()
        return any(
            normalized == allowed or normalized.startswith(allowed + ":")
            for allowed in self.cfg.allowed_origins
        )

    @staticmethod
    def _extract_token(request: Request) -> str:
        query = parse_qs(urlsplit(request.path).query)
        candidates = [
            *(query.get("token") or []),
            request.headers.get("X-Sora-Token", ""),
        ]
        authorization = request.headers.get("Authorization", "")
        if authorization.lower().startswith("bearer "):
            candidates.append(authorization[7:].strip())
        return next((value for value in candidates if value), "")

    def _validate_handshake(self, connection: ServerConnection, request: Request) -> Any:
        if not self._origin_allowed(request.headers.get("Origin")):
            logger.warning("Handshake WS rechazado por Origin: %s", request.headers.get("Origin"))
            return connection.respond(HTTPStatus.FORBIDDEN, "Origin no permitido")

        provided = self._extract_token(request)
        if not provided or not hmac.compare_digest(provided, self._token):
            logger.warning("Handshake WS rechazado: token ausente o inválido.")
            return connection.respond(HTTPStatus.UNAUTHORIZED, "Token requerido")
        return None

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
        self._server = await websockets.serve(
            self._handler,
            self.cfg.host,
            self.cfg.port,
            process_request=self._validate_handshake,
            max_size=self.cfg.max_message_bytes,
        )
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
