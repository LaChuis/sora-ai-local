"""Capa 2 de Feature Flags: carga centralizada desde feature_flags.json y guardas HTTP 403."""

from __future__ import annotations

import json
from copy import deepcopy
from functools import wraps
from pathlib import Path
from typing import Any, Awaitable, Callable

from starlette.requests import Request
from starlette.responses import JSONResponse

FLAGS_PATH = Path(__file__).resolve().parent.parent / "config" / "feature_flags.json"

DEFAULT_SYSTEM_FLAGS: dict[str, Any] = {
    "mode": "hide",
    "sections": {
        "mis_soras": True,
        "chat_voz": True,
        "personalidad": True,
        "avatar_gestos": True,
        "voz_audio": True,
        "minijuegos": True,
        "modo_sala": False,  # Desactivado por el momento (reservado a futuro)
        "sora_hub": True,
        "ajustes_logs": True,
        "integraciones": True,
    },
    "games": {
        "minesweeper": True,
        "snake": True,
        "chess": True,
        "poker": True,
        "blackjack": True,
        "connect4": True,
        "tetris": True,
    },
    "quick_actions": {
        "saludar": True,
        "crear_word": True,
        "crear_excel": True,
        "ver_ventanas": True,
        "musica_lofi": True,
        "estado_pc": True,
    },
    "integrations": {
        "spotify": False,  # Desactivado por el momento: requiere Spotify Premium para controlar reproducción
        "alexa": False,  # Desactivado hasta publicar la skill y el canal HTTPS (túnel o relay)
    },
}

_FLAG_GROUPS: tuple[str, ...] = ("sections", "games", "quick_actions", "integrations")


def get_system_flags(flags_path: Path = FLAGS_PATH) -> dict[str, Any]:
    out = deepcopy(DEFAULT_SYSTEM_FLAGS)
    if flags_path.is_file():
        try:
            raw = json.loads(flags_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if raw.get("mode") in ("hide", "lock"):
                    out["mode"] = raw["mode"]
                for group in _FLAG_GROUPS:
                    if isinstance(raw.get(group), dict):
                        for k, v in raw[group].items():
                            out[group][str(k)] = bool(v)
        except Exception:
            pass
    return out


def update_system_flags(patch: dict[str, Any], flags_path: Path = FLAGS_PATH) -> dict[str, Any]:
    current = get_system_flags(flags_path)
    if patch.get("mode") in ("hide", "lock"):
        current["mode"] = patch["mode"]
    for group in _FLAG_GROUPS:
        if isinstance(patch.get(group), dict):
            for k, v in patch[group].items():
                current[group][str(k)] = bool(v)
    flags_path.parent.mkdir(parents=True, exist_ok=True)
    flags_path.write_text(json.dumps(current, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return current


def is_flag_enabled(group: str, key: str, flags_path: Path = FLAGS_PATH) -> bool:
    flags = get_system_flags(flags_path)
    return bool(flags.get(group, {}).get(key, False))


def require_flag_response(group: str, key: str, flags_path: Path = FLAGS_PATH) -> JSONResponse | None:
    if is_flag_enabled(group, key, flags_path):
        return None
    return JSONResponse(
        {
            "ok": False,
            "error": f"Función desactivada: {group}.{key}",
            "code": "FEATURE_DISABLED",
            "feature": f"{group}.{key}",
        },
        status_code=403,
    )


def require_flag(
    group: str,
    key: str,
    *,
    flags_path: Path = FLAGS_PATH,
) -> Callable[[Callable[[Request], Awaitable[JSONResponse]]], Callable[[Request], Awaitable[JSONResponse]]]:
    """Decorador Starlette que bloquea peticiones con 403 FEATURE_DISABLED si el flag está apagado."""

    def decorator(fn: Callable[[Request], Awaitable[JSONResponse]]) -> Callable[[Request], Awaitable[JSONResponse]]:
        @wraps(fn)
        async def wrapper(request: Request) -> JSONResponse:
            blocked = require_flag_response(group, key, flags_path=flags_path)
            if blocked is not None:
                return blocked
            return await fn(request)

        return wrapper

    return decorator
