"""Sondas de concurrencia: confirmaciones, SQLite bloqueado y solape de voz.

El caso de solape de voz reproduce el cableado de ``backend/main.py`` (``turn_lock``
en el turno y callback de recordatorio sin lock). Se marca explícitamente como
modelado porque ``turn_lock`` es una variable local de ``run_assistant``.
"""

from __future__ import annotations

import asyncio
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from dynamic.common import TMP_DIR, clean_dir, ensure_paths, environment, write_json


async def _confirmation_race() -> dict[str, Any]:
    from tools.confirmation_manager import ConfirmationManager

    async def trial(order: str) -> dict[str, Any]:
        prompted = asyncio.Event()
        prompted_payload: dict[str, Any] = {}

        async def on_prompt(payload: dict[str, Any]) -> None:
            prompted_payload.update(payload)
            prompted.set()

        manager = ConfirmationManager(on_prompt=on_prompt, default_timeout=5.0)
        task = asyncio.create_task(
            manager.request_confirmation("prueba", "resumen de auditoría")
        )
        await asyncio.wait_for(prompted.wait(), timeout=2.0)

        if order == "panel_first":
            panel = manager.resolve(True, prompted_payload.get("id"))
            text_handled, text_approved = manager.try_resolve_from_text("sí")
        else:
            text_handled, text_approved = manager.try_resolve_from_text("sí")
            panel = manager.resolve(True, prompted_payload.get("id"))

        approved, message = await asyncio.wait_for(task, timeout=2.0)
        return {
            "order": order,
            "panel_resolved": panel,
            "text_handled": text_handled,
            "text_approved": text_approved,
            "approved": approved,
            "message": message,
            "single_winner": int(panel) + int(text_handled) == 1,
        }

    return {
        "panel_first": await trial("panel_first"),
        "text_first": await trial("text_first"),
    }


def _sqlite_lock(mem: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    lock_conn = sqlite3.connect(str(mem.db_path))
    try:
        lock_conn.execute("BEGIN EXCLUSIVE")
        lock_conn.execute(
            "INSERT INTO recuerdos (categoria, contenido, creado_en) VALUES ('lock', 'lock', '2026-12-10')"
        )
        # No commit: la transacción exclusiva queda abierta.

        started = time.perf_counter()
        try:
            mem.add_memory("lock_test", "escritura durante lock")
            out["write_error"] = None
        except Exception as exc:  # noqa: BLE001
            out["write_error"] = f"{type(exc).__name__}: {exc}"
        out["write_ms"] = round((time.perf_counter() - started) * 1000.0, 3)

        started = time.perf_counter()
        try:
            mem.get_recent_memories(1)
            out["read_error"] = None
        except Exception as exc:  # noqa: BLE001
            out["read_error"] = f"{type(exc).__name__}: {exc}"
        out["read_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
    finally:
        lock_conn.rollback()
        lock_conn.close()

    started = time.perf_counter()
    try:
        message = mem.add_memory("lock_test", "después del lock")
        out["write_after_lock_error"] = None
        out["write_after_lock_message"] = message
    except Exception as exc:  # noqa: BLE001
        out["write_after_lock_error"] = f"{type(exc).__name__}: {exc}"
    out["write_after_lock_ms"] = round((time.perf_counter() - started) * 1000.0, 3)
    out["locked"] = bool(out["write_error"] or out["read_error"])
    return out


def _concurrent_writes(mem: Any, threads: int = 8, per_thread: int = 10) -> dict[str, Any]:
    def worker(index: int) -> tuple[int, list[str]]:
        errors: list[str] = []
        for i in range(per_thread):
            try:
                mem.add_memory("concurrent", f"hilo={index} item={i}")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{type(exc).__name__}: {exc}")
        return per_thread, errors

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=threads) as pool:
        results = list(pool.map(worker, range(threads)))
    duration = time.perf_counter() - started
    errors = [error for _, items in results for error in items]
    return {
        "threads": threads,
        "writes_per_thread": per_thread,
        "total_writes": threads * per_thread,
        "errors": errors[:20],
        "error_count": len(errors),
        "duration_ms": round(duration * 1000.0, 3),
        "writes_per_second": round((threads * per_thread) / duration, 3) if duration else None,
    }


async def _speech_overlap() -> dict[str, Any]:
    lock = asyncio.Lock()
    active = 0
    max_active = 0
    overlaps = 0
    events: list[dict[str, Any]] = []

    async def speak(label: str, hold_s: float) -> None:
        nonlocal active, max_active, overlaps
        if active > 0:
            overlaps += 1
        active += 1
        max_active = max(max_active, active)
        events.append({"event": "start", "label": label, "active": active})
        try:
            await asyncio.sleep(hold_s)
        finally:
            events.append({"event": "end", "label": label, "active": active})
            active -= 1

    async def turn() -> None:
        async with lock:
            await speak("turno", 0.8)

    async def reminder_without_lock() -> None:
        await asyncio.sleep(0.2)
        await speak("recordatorio_sin_lock", 0.2)

    await asyncio.gather(turn(), reminder_without_lock())

    # Variante corregida: el recordatorio también respeta el lock.
    active = 0
    max_active_fixed = 0
    overlaps_fixed = 0

    async def speak_fixed(label: str, hold_s: float) -> None:
        nonlocal active, max_active_fixed, overlaps_fixed
        if active > 0:
            overlaps_fixed += 1
        active += 1
        max_active_fixed = max(max_active_fixed, active)
        try:
            await asyncio.sleep(hold_s)
        finally:
            active -= 1

    async def turn_fixed() -> None:
        async with lock:
            await speak_fixed("turno", 0.8)

    async def reminder_fixed() -> None:
        await asyncio.sleep(0.2)
        async with lock:
            await speak_fixed("recordatorio_con_lock", 0.2)

    await asyncio.gather(turn_fixed(), reminder_fixed())
    return {
        "modeled": True,
        "source": "backend/main.py:300 (turn_lock) y backend/main.py:489-502 (on_reminder_due)",
        "without_lock": {
            "overlaps": overlaps,
            "max_concurrent_speakers": max_active,
            "events": events,
        },
        "with_lock": {
            "overlaps": overlaps_fixed,
            "max_concurrent_speakers": max_active_fixed,
        },
        "overlap_confirmed": overlaps > 0,
    }


async def run_concurrency_probe() -> dict[str, Any]:
    ensure_paths()
    from memory.memory_store import MemoryStore

    started = time.perf_counter()
    base = clean_dir(TMP_DIR / "concurrency")
    result: dict[str, Any] = {"probe": "concurrency", "tmp_dir": str(base), "cases": {}}
    try:
        memory = MemoryStore(base / "memory")
        memory.add_memory("seed", "registro inicial")

        result["cases"]["confirmation_race"] = await _confirmation_race()
        result["cases"]["sqlite_exclusive_lock"] = await asyncio.to_thread(_sqlite_lock, memory)
        result["cases"]["concurrent_writes"] = await asyncio.to_thread(_concurrent_writes, memory)
        result["cases"]["speech_overlap"] = await _speech_overlap()

        race = result["cases"]["confirmation_race"]
        sqlite_lock = result["cases"]["sqlite_exclusive_lock"]
        writes = result["cases"]["concurrent_writes"]
        overlap = result["cases"]["speech_overlap"]
        problems = [
            not race["panel_first"]["single_winner"],
            not race["text_first"]["single_winner"],
            sqlite_lock["locked"],
            writes["error_count"] > 0,
            overlap["overlap_confirmed"],
        ]
        result.update(
            {
                "verdict": "HALLAZGOS" if any(problems) else "OK",
                "summary": (
                    f"Confirmación con un solo ganador={race['panel_first']['single_winner'] and race['text_first']['single_winner']}; "
                    f"SQLite bloqueado={sqlite_lock['locked']} "
                    f"(write={sqlite_lock['write_ms']}ms, read={sqlite_lock['read_ms']}ms); "
                    f"escrituras concurrentes={writes['total_writes']} con {writes['error_count']} errores; "
                    f"solape de voz={overlap['overlap_confirmed']}."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("concurrency.json", result)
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
        write_json("concurrency.json", result)
        return result
