"""Gestor persistente de recordatorios y sesiones Pomodoro en SQLite con monitor asíncrono."""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from collections.abc import Awaitable, Callable
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

DueCallback = Callable[[dict[str, Any]], Awaitable[None]]


class ReminderManager:
    """Administra recordatorios y temporizadores Pomodoro en SQLite independiente."""

    def __init__(self, memory_dir: Path) -> None:
        self.memory_dir = memory_dir
        self.memory_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.memory_dir / "recordatorios.db"
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        """Conexión con WAL y espera ante bloqueos (P1-6 / F2-08)."""
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        return conn

    def _init_db(self) -> None:
        with closing(self._connect()) as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS recordatorios (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tipo TEXT NOT NULL,
                    mensaje TEXT NOT NULL,
                    vence_en TEXT NOT NULL,
                    estado TEXT NOT NULL DEFAULT 'pendiente',
                    creado_en TEXT NOT NULL,
                    ciclo_descanso_min INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            conn.commit()

    def _row_to_dict(self, row: tuple[Any, ...]) -> dict[str, Any]:
        return {
            "id": int(row[0]),
            "tipo": str(row[1]),
            "mensaje": str(row[2]),
            "vence_en": str(row[3]),
            "estado": str(row[4]),
            "creado_en": str(row[5]),
            "ciclo_descanso_min": int(row[6] or 0),
        }

    def create_reminder(
        self,
        mensaje: str,
        minutos: float,
        tipo: str = "recordatorio",
        ciclo_descanso_min: int = 0,
    ) -> dict[str, Any]:
        """Crea y persiste un recordatorio o temporizador en SQLite."""
        clean_msg = mensaje.strip() or "Recordatorio programado"
        safe_minutes = max(0.05, float(minutos))
        now = datetime.now()
        due = now + timedelta(minutes=safe_minutes)
        now_str = now.isoformat(timespec="seconds")
        due_str = due.isoformat(timespec="seconds")

        with closing(self._connect()) as conn:
            cur = conn.execute(
                """
                INSERT INTO recordatorios (tipo, mensaje, vence_en, estado, creado_en, ciclo_descanso_min)
                VALUES (?, ?, ?, 'pendiente', ?, ?)
                """,
                (tipo, clean_msg, due_str, now_str, max(0, int(ciclo_descanso_min))),
            )
            rid = int(cur.lastrowid)
            conn.commit()

        return {
            "id": rid,
            "tipo": tipo,
            "mensaje": clean_msg,
            "vence_en": due_str,
            "estado": "pendiente",
            "creado_en": now_str,
            "ciclo_descanso_min": max(0, int(ciclo_descanso_min)),
            "minutos": safe_minutes,
        }

    def start_pomodoro(
        self,
        minutos_enfoque: int = 25,
        minutos_descanso: int = 5,
        etiqueta: str = "",
    ) -> dict[str, Any]:
        """Inicia una sesión Pomodoro persistente con descanso encadenado opcional."""
        focus_min = max(1, min(180, int(minutos_enfoque)))
        break_min = max(0, min(60, int(minutos_descanso)))
        label = etiqueta.strip()
        msg = (
            f"Sesión Pomodoro de enfoque ({label})"
            if label
            else f"Sesión Pomodoro de enfoque ({focus_min} min)"
        )
        return self.create_reminder(
            mensaje=msg,
            minutos=float(focus_min),
            tipo="pomodoro_enfoque",
            ciclo_descanso_min=break_min,
        )

    def list_pending(self) -> list[dict[str, Any]]:
        """Devuelve todos los recordatorios y Pomodoros pendientes ordenados por vencimiento."""
        with closing(self._connect()) as conn:
            rows = conn.execute(
                """
                SELECT id, tipo, mensaje, vence_en, estado, creado_en, ciclo_descanso_min
                FROM recordatorios
                WHERE estado = 'pendiente'
                ORDER BY vence_en ASC
                """
            ).fetchall()
        return [self._row_to_dict(r) for r in rows]

    def cancel_reminder(self, reminder_id: int | None = None, query: str = "") -> str:
        """Cancela un recordatorio por ID, por coincidencia de texto, o todos si se indica."""
        with closing(self._connect()) as conn:
            if reminder_id is not None:
                cur = conn.execute(
                    "UPDATE recordatorios SET estado = 'cancelado' WHERE id = ? AND estado = 'pendiente'",
                    (int(reminder_id),),
                )
                conn.commit()
                if cur.rowcount > 0:
                    return f"Recordatorio #{reminder_id} cancelado correctamente."
                return f"No encontré ningún recordatorio pendiente con el ID #{reminder_id}."

            clean_q = query.strip().lower()
            if clean_q in ("todos", "todo", "all"):
                cur = conn.execute(
                    "UPDATE recordatorios SET estado = 'cancelado' WHERE estado = 'pendiente'"
                )
                conn.commit()
                if cur.rowcount > 0:
                    return f"Se cancelaron {cur.rowcount} recordatorios pendientes."
                return "No había recordatorios pendientes para cancelar."

            if clean_q == "pomodoro":
                cur = conn.execute(
                    """
                    UPDATE recordatorios
                    SET estado = 'cancelado'
                    WHERE estado = 'pendiente' AND tipo LIKE 'pomodoro_%'
                    """
                )
                conn.commit()
                if cur.rowcount > 0:
                    return f"Pomodoro cancelado ({cur.rowcount} temporizador detenido)."
                return "No tienes ninguna sesión Pomodoro activa en este momento."

            if clean_q:
                rows = conn.execute(
                    """
                    SELECT id, mensaje FROM recordatorios
                    WHERE estado = 'pendiente' AND LOWER(mensaje) LIKE ?
                    ORDER BY vence_en ASC
                    """,
                    (f"%{clean_q}%",),
                ).fetchall()
                if not rows:
                    return f"No encontré recordatorios pendientes que coincidan con '{query}'."
                target_id, target_msg = rows[0]
                conn.execute(
                    "UPDATE recordatorios SET estado = 'cancelado' WHERE id = ?",
                    (target_id,),
                )
                conn.commit()
                return f"Recordatorio #{target_id} ('{target_msg}') cancelado."

            # Sin ID ni consulta: cancelar el más próximo
            row = conn.execute(
                """
                SELECT id, mensaje FROM recordatorios
                WHERE estado = 'pendiente'
                ORDER BY vence_en ASC
                LIMIT 1
                """
            ).fetchone()
            if not row:
                return "No hay recordatorios pendientes para cancelar."
            conn.execute(
                "UPDATE recordatorios SET estado = 'cancelado' WHERE id = ?",
                (row[0],),
            )
            conn.commit()
            return f"Cancelé el recordatorio más próximo: #{row[0]} ('{row[1]}')."

    def check_due(self, now: datetime | None = None) -> list[dict[str, Any]]:
        """Marca como completados los recordatorios vencidos y encadena descansos Pomodoro."""
        current = now or datetime.now()
        now_str = current.isoformat(timespec="seconds")

        due_items: list[dict[str, Any]] = []
        with closing(self._connect()) as conn:
            rows = conn.execute(
                """
                SELECT id, tipo, mensaje, vence_en, estado, creado_en, ciclo_descanso_min
                FROM recordatorios
                WHERE estado = 'pendiente' AND vence_en <= ?
                ORDER BY vence_en ASC
                """,
                (now_str,),
            ).fetchall()

            for row in rows:
                item = self._row_to_dict(row)
                conn.execute(
                    "UPDATE recordatorios SET estado = 'completado' WHERE id = ?",
                    (item["id"],),
                )
                item["estado"] = "completado"

                # Si vence un bloque de enfoque Pomodoro con descanso configurado, programar descanso
                if item["tipo"] == "pomodoro_enfoque" and item["ciclo_descanso_min"] > 0:
                    break_min = item["ciclo_descanso_min"]
                    break_due = (current + timedelta(minutes=break_min)).isoformat(timespec="seconds")
                    cur = conn.execute(
                        """
                        INSERT INTO recordatorios (tipo, mensaje, vence_en, estado, creado_en, ciclo_descanso_min)
                        VALUES ('pomodoro_descanso', ?, ?, 'pendiente', ?, 0)
                        """,
                        (f"Descanso Pomodoro ({break_min} min)", break_due, now_str),
                    )
                    item["descanso_programado_id"] = int(cur.lastrowid)
                    item["descanso_programado_min"] = break_min

                due_items.append(item)

            if rows:
                conn.commit()

        return due_items

    @staticmethod
    def format_due_announcement(item: dict[str, Any]) -> tuple[str, str]:
        """Devuelve (estado_visual, frase_de_voz) apropiados para un vencimiento."""
        tipo = item.get("tipo", "recordatorio")
        mensaje = item.get("mensaje", "Recordatorio")
        if tipo == "pomodoro_enfoque":
            break_min = int(item.get("descanso_programado_min", 0) or 0)
            if break_min > 0:
                return (
                    "celebrando",
                    f"¡Tiempo cumplido! Terminaste tu bloque de enfoque. Tómate un descanso de {break_min} minutos, te avisaré al terminar.",
                )
            return ("celebrando", f"¡Tiempo cumplido! Terminaste tu {mensaje}.")
        if tipo == "pomodoro_descanso":
            return (
                "alerta_sistema",
                "Se acabó el descanso Pomodoro. Cuando estés listo, podemos empezar otro bloque de enfoque.",
            )
        return ("alerta_sistema", f"Recordatorio: {mensaje}.")

    async def monitor_loop(self, on_due: DueCallback, poll_seconds: float = 2.0) -> None:
        """Vigila continuamente SQLite y dispara notificaciones al vencer cada recordatorio."""
        logger.info("Monitor asíncrono de recordatorios y Pomodoro iniciado (db=%s).", self.db_path)
        while True:
            try:
                due_items = await asyncio.to_thread(self.check_due)
                for item in due_items:
                    logger.info(
                        "[REMINDER] Vencido #%s (%s): %s",
                        item["id"],
                        item["tipo"],
                        item["mensaje"],
                    )
                    await on_due(item)
            except asyncio.CancelledError:
                logger.info("Monitor de recordatorios detenido.")
                break
            except Exception as exc:
                logger.warning("Error en monitor de recordatorios: %s", exc)
            await asyncio.sleep(poll_seconds)
