"""Sonda de carga: 2 clientes WebSocket + 20 mensajes/s de nivel durante 10 s."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import psutil

from dynamic.common import ensure_paths, environment, summarize_latencies, write_json


async def run_load_probe(duration: float = 10.0, rate_hz: float = 20.0, clients: int = 2) -> dict[str, Any]:
    ensure_paths()
    import websockets
    from config import WebSocketConfig
    from server.ws_server import PetWebSocketServer

    started = time.perf_counter()
    result: dict[str, Any] = {
        "probe": "load",
        "parameters": {"duration_s": duration, "rate_hz": rate_hz, "clients": clients},
        "cases": {},
    }
    commands: list[dict[str, Any]] = []
    server = PetWebSocketServer(
        WebSocketConfig(host="127.0.0.1", port=0),
        on_client_command=None,
    )
    try:
        await server.start()
        assert server._server is not None
        port = int(server._server.sockets[0].getsockname()[1])
        uri = f"ws://127.0.0.1:{port}"
        result["bound_port"] = port

        stop = asyncio.Event()
        connected = asyncio.Event()
        counters = [0 for _ in range(clients)]
        connected_count = 0

        async def on_command(data: dict[str, Any]) -> None:
            commands.append(data)

        server._on_client_command = on_command

        async def client(index: int) -> None:
            nonlocal connected_count
            async with websockets.connect(uri, proxy=None, max_queue=64) as ws:
                # Mensaje inicial de estado.
                await asyncio.wait_for(ws.recv(), timeout=2.0)
                counters[index] += 1
                connected_count += 1
                if connected_count == clients:
                    connected.set()

                async def receiver() -> None:
                    while not stop.is_set():
                        try:
                            await asyncio.wait_for(ws.recv(), timeout=0.5)
                            counters[index] += 1
                        except asyncio.TimeoutError:
                            continue

                async def sender() -> None:
                    seq = 0
                    while not stop.is_set():
                        await ws.send(
                            json.dumps(
                                {"accion": "nivel", "nivel": (seq % 100) / 100.0},
                                ensure_ascii=False,
                            )
                        )
                        seq += 1
                        await asyncio.sleep(1.0 / rate_hz)

                await asyncio.gather(receiver(), sender(), return_exceptions=True)

        client_tasks = [asyncio.create_task(client(i)) for i in range(clients)]
        await asyncio.wait_for(connected.wait(), timeout=5.0)

        proc = psutil.Process()
        proc.cpu_percent(None)
        psutil.cpu_percent(None)
        await asyncio.sleep(0.2)

        latencies: list[float] = []
        intervals: list[float] = []
        broadcasts = 0
        loop_start = time.perf_counter()
        deadline = loop_start + duration
        next_tick = loop_start
        while time.perf_counter() < deadline:
            tick = time.perf_counter()
            call_start = time.perf_counter()
            await server.broadcast_extra(nivel=0.5, nivel_usuario=0.3, tts_active=False)
            latencies.append((time.perf_counter() - call_start) * 1000.0)
            broadcasts += 1
            next_tick += 1.0 / rate_hz
            sleep_s = next_tick - time.perf_counter()
            if sleep_s > 0:
                await asyncio.sleep(sleep_s)
            intervals.append((time.perf_counter() - tick) * 1000.0)

        wall_s = time.perf_counter() - loop_start
        stop.set()
        done, pending = await asyncio.wait(client_tasks, timeout=5.0)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

        process_cpu = proc.cpu_percent(None)
        system_cpu = psutil.cpu_percent(None)
        expected = broadcasts
        received = [max(0, count - 1) for count in counters]
        drops = [max(0, expected - count) for count in received]
        latency_summary = summarize_latencies(latencies)
        interval_summary = summarize_latencies(intervals)
        backpressure = bool(
            (latency_summary["p95_ms"] or 0) > 50.0
            or max(drops or [0]) > max(3, int(expected * 0.05))
        )
        result["cases"]["steady_state"] = {
            "broadcasts_sent": broadcasts,
            "broadcasts_per_second": round(broadcasts / wall_s, 3) if wall_s else None,
            "client_messages_received": received,
            "client_message_drops": drops,
            "client_commands_received": len(commands),
            "expected_client_commands": int(wall_s * rate_hz * clients),
            "broadcast_latency": latency_summary,
            "producer_interval": interval_summary,
            "process_cpu_percent": round(process_cpu, 3),
            "system_cpu_percent": round(system_cpu, 3),
            "backpressure_detected": backpressure,
        }
        result.update(
            {
                "verdict": "BACKPRESSURE" if backpressure else "OK",
                "summary": (
                    f"{clients} clientes, {broadcasts} broadcasts en {wall_s:.1f}s; "
                    f"p95={latency_summary['p95_ms']}ms, drops={drops}, "
                    f"CPU proceso={process_cpu:.1f}%."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("load.json", result)
        return result
    except Exception as exc:  # noqa: BLE001
        result.update(
            {
                "verdict": "ERROR",
                "error": f"{type(exc).__name__}: {exc}",
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("load.json", result)
        return result
    finally:
        await server.stop()
