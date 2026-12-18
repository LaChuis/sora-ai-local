"""Protocolo de la skill de Alexa: parseo de solicitudes y construcción de respuestas JSON."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

WELCOME_TEXT = "Hola, soy el puente de Sora. Pregúntame lo que quieras."
HELP_TEXT = "Pregúntame algo así: pídele a Sora que apague las luces o que ponga música."
FALLBACK_TEXT = "No te entendí. Intenta decir: pregúntale a Sora qué hora es."
REPROMPT_TEXT = "¿Qué quieres preguntarle a Sora?"
GOODBYE_TEXT = "Hasta luego."
TIMEOUT_TEXT = "Sigo pensando en eso. Dime continúa en un momento para escuchar la respuesta."
BUSY_TEXT = "Sigo pensando en tu pregunta anterior; dame un momento."


@dataclass
class ParsedAlexaRequest:
    kind: str
    intent: str = ""
    text: str = ""
    session_id: str = ""


def _find_slot_text(intent_obj: dict[str, Any]) -> str:
    slots = intent_obj.get("slots")
    if not isinstance(slots, dict):
        return ""
    for preferred in ("pregunta", "texto", "consulta"):
        slot = slots.get(preferred)
        if isinstance(slot, dict) and str(slot.get("value") or "").strip():
            return str(slot.get("value")).strip()
    for slot in slots.values():
        if isinstance(slot, dict):
            value = str(slot.get("value") or "").strip()
            if value:
                return value
    return ""


def parse_alexa_request(payload: Any) -> ParsedAlexaRequest:
    if not isinstance(payload, dict):
        return ParsedAlexaRequest(kind="other")
    request = payload.get("request")
    if not isinstance(request, dict):
        return ParsedAlexaRequest(kind="other")
    session = payload.get("session") if isinstance(payload.get("session"), dict) else {}
    session_id = str(session.get("sessionId") or "")
    req_type = str(request.get("type") or "")
    if req_type == "LaunchRequest":
        return ParsedAlexaRequest(kind="launch", session_id=session_id)
    if req_type == "SessionEndedRequest":
        return ParsedAlexaRequest(kind="session_ended", session_id=session_id)
    if req_type == "IntentRequest":
        intent_obj = request.get("intent")
        if not isinstance(intent_obj, dict):
            intents = request.get("intents")
            if isinstance(intents, list) and intents and isinstance(intents[0], dict):
                intent_obj = intents[0]
        intent_obj = intent_obj or {}
        return ParsedAlexaRequest(
            kind="intent",
            intent=str(intent_obj.get("name") or ""),
            text=_find_slot_text(intent_obj),
            session_id=session_id,
        )
    return ParsedAlexaRequest(kind="other", session_id=session_id)


def build_alexa_response(text: str, *, end_session: bool) -> dict[str, Any]:
    clean = " ".join(str(text or "").split())
    if len(clean) > 800:
        clean = clean[:797].rstrip() + "..."
    response: dict[str, Any] = {"shouldEndSession": bool(end_session)}
    if clean:
        response["outputSpeech"] = {"type": "PlainText", "text": clean}
    return {"version": "1.0", "response": response}
