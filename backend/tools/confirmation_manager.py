"""Gestor de confirmación humana interactiva para acciones críticas o destructivas."""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

PromptCallback = Callable[[dict[str, Any]], Awaitable[None]]

_DANGEROUS_CMD_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:rm\s+-[a-z]*[rf]|remove-item|del\s+|erase\s+|rmdir|rd\s+/s)\b", re.IGNORECASE), "eliminación de archivos o carpetas"),
    (re.compile(r"\b(?:shutdown|restart-computer|stop-computer|logoff)\b", re.IGNORECASE), "apagado o reinicio del sistema"),
    (re.compile(r"\b(?:stop-process|taskkill)\b", re.IGNORECASE), "cierre forzado de procesos"),
    (re.compile(r"\b(?:format-|diskpart|clear-disk)\b", re.IGNORECASE), "formateo o particionado de discos"),
    (re.compile(r"\b(?:reg\s+delete|remove-itemproperty)\b", re.IGNORECASE), "modificación destructiva del registro"),
    (re.compile(r"\bgit\s+(?:push\s+.*--force|push\s+-f|reset\s+--hard|clean\s+-[a-z]*f)\b", re.IGNORECASE), "operación destructiva de Git"),
    (re.compile(r"\b(?:drop\s+table|drop\s+database|truncate\s+table)\b", re.IGNORECASE), "eliminación de datos en base de datos"),
    (re.compile(r"\b(?:net\s+user|icacls|takeown)\b", re.IGNORECASE), "cambio de permisos o usuarios del sistema"),
)

_DANGEROUS_WEB_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:comprar|pagar|checkout|finalizar\s+compra|transferir)\b", re.IGNORECASE), "transacción o compra en línea"),
    (re.compile(r"\b(?:enviar\s+formulario|enviar\s+solicitud|enviar\s+correo|mandar\s+correo)\b", re.IGNORECASE), "envío final de formulario o correo"),
    (re.compile(r"\b(?:eliminar\s+cuenta|borrar\s+cuenta|eliminar\s+publicaci[oó]n|publicar\s+en)\b", re.IGNORECASE), "acción irreversible en plataforma web"),
)

_AFFIRMATIVE_RE = re.compile(
    r"^(?:s[ií]|si|claro|confirmo|confirmar|adelante|dale|ok|okay|apruebo|procede|hazlo|s[ií]\s+por\s+favor)\b",
    re.IGNORECASE,
)
_NEGATIVE_RE = re.compile(
    r"^(?:no|cancela|cancelar|det[eé]n|detener|rechaza|rechazar|olv[ií]dalo|mejor\s+no|espera)\b",
    re.IGNORECASE,
)


def is_dangerous_command(command: str) -> tuple[bool, str]:
    """Evalúa si un comando de consola es potencialmente destructivo o crítico."""
    cmd = command.strip()
    for pattern, reason in _DANGEROUS_CMD_PATTERNS:
        if pattern.search(cmd):
            return True, reason
    return False, ""


def is_dangerous_web_task(task: str) -> tuple[bool, str]:
    """Evalúa si una tarea web involucra envíos finales, pagos o acciones irreversibles."""
    clean = task.strip()
    for pattern, reason in _DANGEROUS_WEB_PATTERNS:
        if pattern.search(clean):
            return True, reason
    return False, ""


class ConfirmationManager:
    """Coordina confirmaciones humanas asíncronas por voz, chat o botón WebSocket."""

    def __init__(self, on_prompt: PromptCallback | None = None, default_timeout: float = 30.0) -> None:
        self.on_prompt = on_prompt
        self.default_timeout = default_timeout
        self._pending: dict[str, asyncio.Future[bool]] = {}
        self._active_id: str | None = None

    def has_pending(self) -> bool:
        return self._active_id is not None and self._active_id in self._pending

    async def request_confirmation(
        self,
        action_type: str,
        summary: str,
        details: str = "",
        timeout: float | None = None,
    ) -> tuple[bool, str]:
        """Solicita aprobación humana y espera respuesta o vencimiento del timeout."""
        loop = asyncio.get_running_loop()
        req_id = uuid.uuid4().hex[:8]
        fut: asyncio.Future[bool] = loop.create_future()
        self._pending[req_id] = fut
        self._active_id = req_id

        payload = {
            "id": req_id,
            "tipo": action_type,
            "resumen": summary,
            "detalles": details,
            "timeout": timeout or self.default_timeout,
        }

        if self.on_prompt is not None:
            try:
                await self.on_prompt(payload)
            except Exception as exc:
                logger.warning("Error notificando solicitud de confirmación: %s", exc)

        wait_s = timeout if timeout is not None else self.default_timeout
        try:
            approved = await asyncio.wait_for(fut, timeout=wait_s)
            if approved:
                return True, "Acción aprobada por el usuario."
            return False, "Acción cancelada por el usuario."
        except TimeoutError:
            return False, f"Confirmación expirada tras {int(wait_s)}s sin respuesta; acción cancelada por seguridad."
        finally:
            self._pending.pop(req_id, None)
            if self._active_id == req_id:
                self._active_id = next(iter(self._pending), None)

    def resolve(self, approved: bool, request_id: str | None = None) -> bool:
        """Resuelve la confirmación activa (o una específica por ID)."""
        target_id = request_id or self._active_id
        if not target_id or target_id not in self._pending:
            return False
        fut = self._pending[target_id]
        if not fut.done():
            fut.set_result(bool(approved))
            return True
        return False

    def try_resolve_from_text(self, text: str) -> tuple[bool, bool]:
        """Intenta resolver una confirmación pendiente a partir de texto de voz o chat.

        Retorna (manejado, aprobado).
        """
        if not self.has_pending():
            return False, False
        clean = text.strip().rstrip("?.! ")
        if _AFFIRMATIVE_RE.match(clean):
            resolved = self.resolve(True)
            return resolved, resolved
        if _NEGATIVE_RE.match(clean):
            resolved = self.resolve(False)
            return resolved, False
        return False, False
