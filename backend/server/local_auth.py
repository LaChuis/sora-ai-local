"""Token local y validación de origen para la API HTTP de integraciones."""

from __future__ import annotations

import hmac
import logging
import secrets
from pathlib import Path
from urllib.parse import urlparse

from starlette.requests import Request
from starlette.responses import JSONResponse

logger = logging.getLogger(__name__)

TOKEN_HEADER = "x-sora-token"
_MIN_TOKEN_LENGTH = 32


def get_or_create_api_token(path: Path) -> str:
    """Lee o crea el token local compartido con Electron."""
    try:
        if path.is_file():
            existing = path.read_text(encoding="utf-8").strip()
            if len(existing) >= _MIN_TOKEN_LENGTH:
                return existing
    except OSError as exc:
        logger.warning("No se pudo leer token local: %s", exc)
    token = secrets.token_urlsafe(32)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(token, encoding="utf-8")
        try:
            path.chmod(0o600)
        except OSError:
            pass
    except OSError as exc:
        logger.warning("No se pudo guardar token local en %s: %s", path, exc)
    return token


def token_matches(expected: str | None, provided: str | None) -> bool:
    if not expected or not provided:
        return False
    return hmac.compare_digest(str(expected), str(provided))


def _is_blocked_web_origin(value: str) -> bool:
    """Bloquea orígenes web externos; permite páginas locales (127.0.0.1/localhost) que traigan token."""
    low = value.strip().lower()
    if low == "null":
        return True
    if low.startswith("http://") or low.startswith("https://"):
        try:
            parsed = urlparse(low)
        except Exception:  # noqa: BLE001
            return True
        host = (parsed.hostname or "").lower()
        if parsed.scheme == "http" and host in ("127.0.0.1", "localhost", "::1"):
            return False
        return True
    return False


def check_local_token(request: Request, expected: str | None) -> JSONResponse | None:
    """Rechaza peticiones de páginas web externas y exige el token local en la cabecera."""
    origin = request.headers.get("origin") or request.headers.get("referer") or ""
    if origin and _is_blocked_web_origin(origin):
        return JSONResponse(
            {"ok": False, "error": "Origen no permitido", "code": "FORBIDDEN_ORIGIN"},
            status_code=403,
        )
    provided = request.headers.get(TOKEN_HEADER)
    if not token_matches(expected, provided):
        return JSONResponse(
            {"ok": False, "error": "Token local requerido", "code": "UNAUTHORIZED"},
            status_code=401,
        )
    return None
