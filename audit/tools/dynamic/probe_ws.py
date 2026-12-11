"""Sonda P0-2: ¿acepta el WebSocket de producción clientes sin token ni Origin?

La sonda levanta la MISMA clase ``PetWebSocketServer`` que usa ``backend/main.py``,
pero con un callback que solo registra comandos (no ejecuta LLM ni herramientas).
Se prueba el puerto efímero y, si está libre, el puerto real 8765.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import socket
import time
from typing import Any

from dynamic.common import ensure_paths, environment, write_json


def _port_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((host, port))
            return True
        except OSError:
            return False


async def _exercise(
    host: str,
    requested_port: int,
    label: str,
    origin: str | None,
    token_query: str = "",
) -> dict[str, Any]:
    from config import WebSocketConfig
    from server.ws_server import PetWebSocketServer

    received: list[dict[str, Any]] = []
    event = asyncio.Event()

    async def on_command(data: dict[str, Any]) -> None:
        received.append(data)
        event.set()

    cfg = WebSocketConfig(host=host, port=requested_port)
    server = PetWebSocketServer(cfg, on_client_command=on_command)
    result: dict[str, Any] = {
        "label": label,
        "requested_port": requested_port,
        "origin": origin,
        "token_query": token_query,
    }
    try:
        await server.start()
        assert server._server is not None
        port = int(server._server.sockets[0].getsockname()[1])
        result["bound_port"] = port
        uri = f"ws://{host}:{port}{token_query}"
        started = time.perf_counter()
        import websockets

        async with websockets.connect(uri, origin=origin, proxy=None) as ws:
            handshake = json.loads(await asyncio.wait_for(ws.recv(), timeout=2.0))
            result["handshake"] = handshake
            await ws.send(json.dumps({"accion": "enviar_texto", "texto": "auditoria-f2"}))
            delivered = True
            try:
                await asyncio.wait_for(event.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                delivered = False
            result["command_delivered"] = delivered
            result["received_commands"] = received
            result["connect_and_command_ms"] = round((time.perf_counter() - started) * 1000.0, 3)

            # Corte abrupto del cliente: el servidor debe seguir vivo.
            clients_before = len(server._clients)
            await ws.close(code=1001, reason="audit-cut")
            await asyncio.sleep(0.05)
            result["clients_before_cut"] = clients_before
            result["clients_after_cut"] = len(server._clients)
            await server.broadcast_state("idle", texto="post-cut")
            result["survived_client_cut"] = True
    finally:
        await server.stop()
    return result


async def run_ws_probe() -> dict[str, Any]:
    ensure_paths()
    from config import config
    from server.ws_server import PetWebSocketServer

    started = time.perf_counter()
    try:
        ephemeral = []
        # 1) Origen no confiable explícito.
        ephemeral.append(
            await _exercise(
                "127.0.0.1",
                0,
                "ephemeral_untrusted_origin",
                origin="http://evil.example",
            )
        )
        # 2) Sin cabecera Origin (cliente nativo).
        ephemeral.append(
            await _exercise(
                "127.0.0.1",
                0,
                "ephemeral_no_origin",
                origin=None,
            )
        )
        # 3) Token incorrecto en query string: no existe validación de token.
        ephemeral.append(
            await _exercise(
                "127.0.0.1",
                0,
                "ephemeral_wrong_token",
                origin="http://evil.example",
                token_query="?token=token-invalido",
            )
        )

        production: dict[str, Any] | None = None
        production_skipped: str | None = None
        if _port_free(config.ws.host, config.ws.port):
            production = await _exercise(
                config.ws.host,
                config.ws.port,
                "production_default_port_untrusted_origin",
                origin="http://evil.example",
            )
        else:
            production_skipped = (
                f"El puerto {config.ws.host}:{config.ws.port} ya está ocupado; "
                "se omite la prueba sobre el puerto real."
            )

        source = inspect.getsource(PetWebSocketServer.start)
        accepted = [item for item in ephemeral if item.get("command_delivered")]
        result = {
            "probe": "ws_security",
            "verdict": "VULNERABLE" if len(accepted) == len(ephemeral) else "REVISAR",
            "summary": (
                f"{len(accepted)}/{len(ephemeral)} clientes sin autenticación "
                "enviaron un comando y el servidor lo entregó."
            ),
            "config": {
                "host": config.ws.host,
                "port": config.ws.port,
            },
            "server_start_source": source,
            "observations": {
                "origins_argument_present": "origins" in source,
                "token_validation_present": "token" in source.lower(),
                "bind": "loopback" if config.ws.host.startswith("127.") else config.ws.host,
            },
            "ephemeral": ephemeral,
            "production": production,
            "production_skipped": production_skipped,
            "duration_s": round(time.perf_counter() - started, 3),
            **environment(),
        }
        write_json("ws_security.json", result)
        return result
    except Exception as exc:  # noqa: BLE001
        result = {
            "probe": "ws_security",
            "verdict": "ERROR",
            "error": f"{type(exc).__name__}: {exc}",
            "duration_s": round(time.perf_counter() - started, 3),
            **environment(),
        }
        write_json("ws_security.json", result)
        return result
