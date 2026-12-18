"""Canal de entrada para solicitudes externas (Alexa, webhooks, controles) hacia el turno de Sora."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

logger = logging.getLogger(__name__)

InboundHandler = Callable[[str, str, bool], Awaitable[str]]

MAX_TEXT_LENGTH = 1000


class InboundError(RuntimeError):
    """Error al procesar una solicitud externa."""


class InboundChannel:
    """Convierte texto externo en un turno normal de Sora y devuelve la respuesta."""

    def __init__(self, handler: InboundHandler | None = None) -> None:
        self._handler = handler

    def set_handler(self, handler: InboundHandler | None) -> None:
        self._handler = handler

    def is_ready(self) -> bool:
        return self._handler is not None

    async def submit(self, texto: str, origen: str = "externo", hablar: bool = True) -> str:
        clean = str(texto or "").strip()
        if not clean:
            raise InboundError("Texto vacío.")
        if len(clean) > MAX_TEXT_LENGTH:
            clean = clean[:MAX_TEXT_LENGTH]
        if self._handler is None:
            raise InboundError("Canal de entrada no conectado al motor de Sora.")
        origen_clean = str(origen or "externo").strip()[:40] or "externo"
        logger.info("Solicitud entrante de integración '%s': %s", origen_clean, clean[:120])
        return await self._handler(clean, origen_clean, bool(hablar))
