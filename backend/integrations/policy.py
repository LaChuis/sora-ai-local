"""Política de seguridad para turnos remotos (Alexa, control remoto, webhooks)."""

from __future__ import annotations

import contextvars

# Dominios permitidos cuando el turno entra por un canal externo (sin usuario frente a la PC).
REMOTE_DOMAINS: frozenset[str] = frozenset({"none", "memory", "reminders", "music", "smart_home"})

_remote_mode: contextvars.ContextVar[bool] = contextvars.ContextVar("sora_remote_turn", default=False)


def is_remote_turn() -> bool:
    return bool(_remote_mode.get())


def set_remote_mode(enabled: bool = True) -> contextvars.Token[bool]:
    return _remote_mode.set(bool(enabled))


def reset_remote_mode(token: contextvars.Token[bool]) -> None:
    _remote_mode.reset(token)
