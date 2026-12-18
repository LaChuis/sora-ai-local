"""Bus de eventos de integraciones hacia el orquestador principal."""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Awaitable, Callable

from integrations.base import IntegrationEvent

logger = logging.getLogger(__name__)

EventHandler = Callable[[IntegrationEvent], Awaitable[None]]


class EventBus:
    """Distribuye eventos de integraciones y conserva un historial corto para diagnóstico."""

    def __init__(self, handler: EventHandler | None = None, history_size: int = 50) -> None:
        self._handler = handler
        self.history: deque[IntegrationEvent] = deque(maxlen=history_size)

    def set_handler(self, handler: EventHandler | None) -> None:
        self._handler = handler

    async def emit(self, event: IntegrationEvent) -> None:
        self.history.append(event)
        if self._handler is None:
            return
        try:
            await self._handler(event)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Error manejando evento de integración %s/%s: %s",
                event.origen,
                event.tipo,
                exc,
            )
