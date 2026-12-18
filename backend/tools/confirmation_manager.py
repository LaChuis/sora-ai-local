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
    (re.compile(r"\b(?:rm\s+-[a-z]*[rf]|remove-item|del\s+|erase\s+|rmdir|rd\s+/s)\b", re.I), "eliminación de archivos o carpetas"),
    (re.compile(r"\b(?:shutdown|restart-computer|stop-computer|logoff)\b", re.I), "apagado o reinicio del sistema"),
    (re.compile(r"\b(?:stop-process|taskkill)\b", re.I), "cierre forzado de procesos"),
    (re.compile(r"\b(?:format-|diskpart|clear-disk)\b", re.I), "formateo o particionado de discos"),
    (re.compile(r"\b(?:reg\s+delete|remove-itemproperty)\b", re.I), "modificación destructiva del registro"),
    (re.compile(r"\bgit\s+(?:push\s+.*--force|push\s+-f|reset\s+--hard|clean\s+-[a-z]*f)\b", re.I), "operación destructiva de Git"),
    (re.compile(r"\b(?:drop\s+table|drop\s+database|truncate\s+table)\b", re.I), "eliminación de datos en base de datos"),
    (re.compile(r"\b(?:net\s+user|icacls|takeown)\b", re.I), "cambio de permisos o usuarios del sistema"),
    (re.compile(r"\b(?:move-item|rename-item|set-content|out-file)\b.*(?:c:\\windows|system32|program files|soras\.db|sora_settings\.json)", re.I), "modificación de rutas críticas del sistema o app"),
)

_HARD_BLOCKED_CMD_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?:^|\s)-(?:enc|encodedcommand)\b", re.I), "comando PowerShell ofuscado"),
    (re.compile(r"\b(?:invoke-expression|iex)\b", re.I), "ejecución dinámica arbitraria (iex)"),
    (re.compile(r"\b(?:irm|invoke-restmethod|invoke-webrequest|curl|wget)\b[^|\n]*\|\s*(?:iex|sh|bash|powershell|pwsh|cmd)", re.I), "descarga y ejecución remota encadenada"),
    (re.compile(r"\b(?:format-|diskpart|clear-disk|bcdedit)\b", re.I), "operación crítica de disco o arranque"),
    (re.compile(r"(?:windows\\system32|soras\.db|sora_auth\.db)", re.I), "acceso restringido a archivos críticos de sistema/Sora"),
)

_DANGEROUS_WEB_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:comprar|pagar|checkout|finalizar\s+compra|transferir)\b", re.I), "transacción o compra en línea"),
    (re.compile(r"\b(?:enviar\s+formulario|enviar\s+solicitud|enviar\s+correo|mandar\s+correo)\b", re.I), "envío final de formulario o correo"),
    (re.compile(r"\b(?:eliminar\s+cuenta|borrar\s+cuenta|eliminar\s+publicaci[oó]n|publicar\s+en)\b", re.I), "acción irreversible en plataforma web"),
)

_AFFIRMATIVE_RE = re.compile(
    r"^(?:s[ií]|si|claro|confirmo|confirmar|adelante|dale|ok|okay|apruebo|procede|hazlo|s[ií]\s+por\s+favor)\b",
    re.I,
)
_NEGATIVE_RE = re.compile(
    r"^(?:no|cancela|cancelar|det[eé]n|detener|rechaza|rechazar|olv[ií]dalo|mejor\s+no|espera)\b",
    re.I,
)


def is_dangerous_command(command: str) -> tuple[bool, str]:
    """Evalúa si un comando de consola es potencialmente destructivo o crítico."""
    cmd = command.strip()
    for pattern, reason in _DANGEROUS_CMD_PATTERNS:
        if pattern.search(cmd):
            return True, reason
    return False, ""


def is_hard_blocked_command(command: str) -> tuple[bool, str]:
    """Bloquea sin posibilidad de aprobación patrones de ofuscación o daño grave al SO/app."""
    cmd = command.strip()
    for pattern, reason in _HARD_BLOCKED_CMD_PATTERNS:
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
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error notificando solicitud de confirmación: %s", exc)

        wait_s = timeout if timeout is not None else self.default_timeout
        try:
            approved = await asyncio.wait_for(fut, timeout=wait_s)
            if approved:
                return True, "Acción aprobada por el usuario."
            return False, "Acción cancelada por el usuario."
        except asyncio.TimeoutError:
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
            self.resolve(True)
            return True, True
        if _NEGATIVE_RE.match(clean):
            self.resolve(False)
            return True, False
        return False, False
