"""Integración Alexa → Sora: puente de voz con presupuesto de latencia y respuesta diferida."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable
from typing import Any

from integrations.alexa.skill import (
    BUSY_TEXT,
    FALLBACK_TEXT,
    GOODBYE_TEXT,
    HELP_TEXT,
    REPROMPT_TEXT,
    TIMEOUT_TEXT,
    WELCOME_TEXT,
    build_alexa_response,
    parse_alexa_request,
)
from integrations.base import ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

SubmitFn = Callable[[str, str, bool], Awaitable[str]]
_CONTINUE_RE = re.compile(
    r"^(?:contin[uú]a|sigue|como\s+ibas|qu[eé]\s+dijiste|rep[ií]te(?:lo)?)$",
    re.IGNORECASE,
)


class AlexaIntegration:
    id = "alexa"
    nombre = "Alexa (puente de voz)"
    dominios: tuple[str, ...] = ()
    requiere_internet = True

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        budget_seconds: float = 6.5,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._budget = float(budget_seconds)
        self._submit: SubmitFn | None = None
        self._pending_task: asyncio.Task[str] | None = None

    def set_submitter(self, submit: SubmitFn | None) -> None:
        self._submit = submit

    # ------------------------------------------------------------------ contrato Integration
    def configurado(self) -> bool:
        return self._submit is not None

    def tools(self) -> list[ToolSpec]:
        return []

    def tool_hints(self) -> tuple[str, ...]:
        return ()

    def estado(self) -> dict[str, Any]:
        return {
            "conectado": bool(self._submit),
            "detalles": {
                "ayuda": (
                    "Puente de voz Alexa -> Sora. Publica la skill (modelo en integrations/alexa/"
                    "skill_model_es.json) y apunta su endpoint HTTPS a /integrations/alexa/utterance"
                    "?token=TU_TOKEN_LOCAL (directo con túnel o vía relay). Presupuesto de respuesta: "
                    "6.5 s; si tarda, di 'continúa'. En turnos remotos solo se permiten música, hogar "
                    "inteligente, memoria y recordatorios."
                ),
                "campos_config": [],
                "valores": {},
                "endpoint": "/integrations/alexa/utterance",
                "presupuesto_segundos": self._budget,
            },
        }

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        if self._pending_task is not None and not self._pending_task.done():
            self._pending_task.cancel()
        self._pending_task = None

    async def test(self) -> dict[str, Any]:
        if self._submit is None:
            return {"ok": False, "mensaje": "El puente de Alexa no está conectado al motor de Sora."}
        return {"ok": True, "mensaje": "Puente de Alexa listo (endpoint /integrations/alexa/utterance)."}

    # ------------------------------------------------------------------ turno remoto
    @staticmethod
    def _task_reply(task: asyncio.Task[str] | None) -> str:
        if task is None or not task.done() or task.cancelled():
            return ""
        exc = task.exception()
        if exc is not None:
            logger.warning("Turno remoto de Alexa falló: %s", exc)
            return ""
        return str(task.result() or "")

    async def _ask(self, text: str) -> str:
        if self._submit is None:
            return "El puente de Alexa no está conectado al motor de Sora."
        pending = self._pending_task
        if pending is not None:
            if not pending.done():
                return BUSY_TEXT
            self._pending_task = None
        task = asyncio.create_task(self._submit(text, "alexa", False))
        self._pending_task = task
        try:
            reply = await asyncio.wait_for(asyncio.shield(task), timeout=self._budget)
            if self._pending_task is task:
                self._pending_task = None
            return str(reply or "Listo.")
        except asyncio.TimeoutError:
            return TIMEOUT_TEXT

    async def _continue_pending(self) -> str:
        pending = self._pending_task
        if pending is None:
            return FALLBACK_TEXT
        if pending.done():
            reply = self._task_reply(pending)
            self._pending_task = None
            return reply or BUSY_TEXT
        try:
            reply = await asyncio.wait_for(asyncio.shield(pending), timeout=min(2.0, self._budget))
            self._pending_task = None
            return str(reply or "Listo.")
        except asyncio.TimeoutError:
            return BUSY_TEXT

    async def handle_request(self, payload: dict[str, Any]) -> dict[str, Any]:
        parsed = parse_alexa_request(payload)
        if parsed.kind == "launch":
            return build_alexa_response(WELCOME_TEXT, end_session=False)
        if parsed.kind == "session_ended":
            return build_alexa_response("", end_session=True)
        if parsed.kind != "intent":
            return build_alexa_response(FALLBACK_TEXT, end_session=False)
        intent = parsed.intent
        if intent in ("AMAZON.StopIntent", "AMAZON.CancelIntent"):
            return build_alexa_response(GOODBYE_TEXT, end_session=True)
        if intent == "AMAZON.HelpIntent":
            return build_alexa_response(HELP_TEXT, end_session=False)
        if intent == "AMAZON.FallbackIntent":
            return build_alexa_response(FALLBACK_TEXT, end_session=False)
        text = parsed.text.strip()
        if not text:
            return build_alexa_response(REPROMPT_TEXT, end_session=False)
        if _CONTINUE_RE.match(text):
            return build_alexa_response(await self._continue_pending(), end_session=False)
        reply = await self._ask(text)
        return build_alexa_response(reply, end_session=False)
