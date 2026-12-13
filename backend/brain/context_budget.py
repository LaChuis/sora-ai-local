"""Presupuesto de contexto para Ollama (P0-4 / F2-06 y F3-11).

El prompt de sistema + los schemas de tools ya superaban ``num_ctx=4096`` antes
del primer turno, así que Ollama truncaba en silencio. Este módulo:

* estima tokens de forma conservadora (≈4 caracteres por token);
* reserva espacio para la respuesta;
* recorta resultados de tools (que se reenviaban enteros en cada paso);
* elimina los mensajes más antiguos hasta que todo cabe en ``num_ctx``.
"""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Iterable
from typing import Any

logger = logging.getLogger(__name__)

# Mínimo recomendado tras la auditoría: system + 28 tools ≈ 4 358 tokens.
MIN_NUM_CTX = 8192
DEFAULT_OUTPUT_RESERVE = 1024
MAX_TOOL_RESULT_CHARS = 1500
MAX_MESSAGE_CHARS = 4000


def estimate_tokens(value: object) -> int:
    """Estimación conservadora: ~4 caracteres por token."""
    text = "" if value is None else str(value)
    return max(1, math.ceil(len(text) / 4))


def estimate_tools_tokens(tools: Iterable[dict[str, Any]] | None) -> int:
    if not tools:
        return 0
    return estimate_tokens(json.dumps(list(tools), ensure_ascii=False))


def truncate_text(text: object, max_chars: int, marker: str = "\n…[truncado]") -> str:
    value = "" if text is None else str(text)
    if len(value) <= max_chars:
        return value
    keep = max(0, max_chars - len(marker))
    return value[:keep].rstrip() + marker


def _normalize_history(
    history: Iterable[dict[str, Any]],
    max_tool_chars: int = MAX_TOOL_RESULT_CHARS,
    max_message_chars: int = MAX_MESSAGE_CHARS,
) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    for message in history:
        item = dict(message)
        role = item.get("role", "")
        limit = max_tool_chars if role == "tool" else max_message_chars
        content = item.get("content")
        if isinstance(content, str):
            item["content"] = truncate_text(content, limit)
        normalized.append(item)
    return normalized


def fit_messages(
    system_prompt: str,
    history: Iterable[dict[str, Any]],
    num_ctx: int,
    tools_tokens: int = 0,
    output_reserve: int | None = None,
    max_tool_chars: int = MAX_TOOL_RESULT_CHARS,
    max_message_chars: int = MAX_MESSAGE_CHARS,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Devuelve ``[system, *historial]`` que cabe en ``num_ctx``.

    El mensaje de sistema nunca se elimina; si por sí solo excede el
    presupuesto se registra una advertencia (no se puede recortar sin perder
    reglas de seguridad).
    """
    if output_reserve is None:
        output_reserve = min(DEFAULT_OUTPUT_RESERVE, max(256, num_ctx // 4))
    reserve = max(0, output_reserve)
    tools_tokens = max(0, tools_tokens)
    system_tokens = estimate_tokens(system_prompt)
    available = max(0, num_ctx - reserve - tools_tokens)

    if system_tokens > available:
        logger.warning(
            "El prompt de sistema (%d tok) supera el presupuesto (%d tok) con "
            "num_ctx=%d y tools=%d tok.",
            system_tokens,
            available,
            num_ctx,
            tools_tokens,
        )

    normalized = _normalize_history(history, max_tool_chars, max_message_chars)
    used = system_tokens
    selected: list[dict[str, Any]] = []

    for message in reversed(normalized):
        cost = estimate_tokens(message.get("content")) + 4  # rol/separadores
        if used + cost <= available:
            selected.append(message)
            used += cost
            continue
        # Un mensaje grande del pasado no debe bloquear los turnos recientes:
        # se intenta recortarlo hasta el hueco disponible.
        room_chars = max(0, (available - used - 4) * 4)
        if room_chars >= 200:
            trimmed = dict(message)
            trimmed["content"] = truncate_text(
                message.get("content"), room_chars
            )
            selected.append(trimmed)
            used += estimate_tokens(trimmed.get("content")) + 4
        break

    selected.reverse()
    # Elimina huérfanos al principio (tool o assistant con tool_calls).
    while selected and (
        selected[0].get("role") == "tool"
        or (
            selected[0].get("role") == "assistant"
            and selected[0].get("tool_calls")
        )
    ):
        selected.pop(0)

    messages = [
        {"role": "system", "content": system_prompt},
        *selected,
    ]
    report = {
        "num_ctx": num_ctx,
        "system_tokens": system_tokens,
        "tools_tokens": tools_tokens,
        "output_reserve": reserve,
        "history_tokens": used - system_tokens,
        "total_tokens": used,
        "history_messages": len(selected),
    }
    return messages, report
