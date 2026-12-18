"""Cliente de Tuya Cloud API (firma HMAC-SHA256) para sincronizar y respaldar dispositivos."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable
from typing import Any

import httpx

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = "https://openapi.tuyaus.com"
TOKEN_PATH = "/v1.0/token"


class TuyaCloudError(RuntimeError):
    """Error controlado de Tuya Cloud."""

    def __init__(self, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def build_path(path: str, params: dict[str, Any] | None = None) -> str:
    """Construye path + query ordenada, igual que se firma y se envía."""
    if not params:
        return path
    query = "&".join(f"{key}={params[key]}" for key in sorted(params))
    return f"{path}?{query}"


def tuya_sign(
    *,
    client_secret: str,
    client_id: str,
    t: int | str,
    method: str,
    path_with_query: str,
    body: dict[str, Any] | None = None,
    access_token: str = "",
) -> str:
    """Calcula la firma HMAC-SHA256 de Tuya Cloud API."""
    body_text = json.dumps(body) if body else ""
    content_hash = hashlib.sha256(body_text.encode("utf-8")).hexdigest()
    string_to_sign = f"{method.upper()}\n{content_hash}\n\n{path_with_query}"
    message = f"{client_id}{access_token}{t}{string_to_sign}"
    return hmac.new(
        client_secret.encode("utf-8"),
        message.encode("utf-8"),
        digestmod=hashlib.sha256,
    ).hexdigest().upper()


class TuyaCloudClient:
    """Cliente HTTP async para Tuya Cloud con token automático y renovación ante 1010/401."""

    def __init__(
        self,
        client_id_getter: Callable[[], str],
        client_secret_getter: Callable[[], str],
        base_url_getter: Callable[[], str] | None = None,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 10.0,
    ) -> None:
        self._client_id_getter = client_id_getter
        self._client_secret_getter = client_secret_getter
        self._base_url_getter = base_url_getter or (lambda: DEFAULT_BASE_URL)
        self._http = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout),
            transport=transport,
        )
        self._token = ""
        self._token_expires_at = 0.0
        self._uid = ""

    async def aclose(self) -> None:
        await self._http.aclose()

    def _credentials(self) -> tuple[str, str, str]:
        client_id = (self._client_id_getter() or "").strip()
        secret = (self._client_secret_getter() or "").strip()
        base_url = (self._base_url_getter() or DEFAULT_BASE_URL).strip().rstrip("/")
        if not client_id or not secret:
            raise TuyaCloudError(
                "Faltan las credenciales de Tuya Cloud (Access ID / Access Secret)."
            )
        return client_id, secret, base_url

    async def _ensure_token(self) -> None:
        if self._token and time.time() < self._token_expires_at - 60:
            return
        data = await self._request(
            "GET",
            TOKEN_PATH,
            params={"grant_type": 1},
            with_token=False,
            _allow_retry=False,
            _skip_token=True,
        )
        result = data.get("result") if isinstance(data, dict) else None
        token = str((result or {}).get("access_token") or "")
        if not token:
            raise TuyaCloudError("Tuya Cloud no devolvió un token de acceso.")
        try:
            expire = float((result or {}).get("expire_time") or (result or {}).get("expire") or 7200)
        except (TypeError, ValueError):
            expire = 7200.0
        self._token = token
        self._token_expires_at = time.time() + expire
        self._uid = str((result or {}).get("uid") or "")

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        body: dict[str, Any] | None = None,
        with_token: bool = True,
        _allow_retry: bool = True,
        _skip_token: bool = False,
    ) -> dict[str, Any]:
        client_id, secret, base_url = self._credentials()
        if with_token and not _skip_token:
            await self._ensure_token()
        t = int(time.time() * 1000)
        full_path = build_path(path, params)
        body_text = json.dumps(body) if body else ""
        sign = tuya_sign(
            client_secret=secret,
            client_id=client_id,
            t=t,
            method=method,
            path_with_query=full_path,
            body=body,
            access_token=self._token if with_token else "",
        )
        headers = {
            "client_id": client_id,
            "sign": sign,
            "sign_method": "HMAC-SHA256",
            "t": str(t),
            "lang": "es",
        }
        if with_token:
            headers["access_token"] = self._token
        content = body_text.encode("utf-8") if body else None
        if content is not None:
            headers["Content-Type"] = "application/json"
        try:
            resp = await self._http.request(
                method,
                f"{base_url}{full_path}",
                headers=headers,
                content=content,
            )
        except httpx.HTTPError as exc:
            raise TuyaCloudError(f"Sin conexión con Tuya Cloud: {exc}") from exc
        try:
            data = resp.json()
        except ValueError as exc:
            raise TuyaCloudError(
                f"Respuesta inválida de Tuya Cloud (HTTP {resp.status_code})."
            ) from exc
        if resp.status_code in (401, 403):
            if with_token and _allow_retry:
                self._token = ""
                self._token_expires_at = 0.0
                return await self._request(
                    method,
                    path,
                    params=params,
                    body=body,
                    with_token=True,
                    _allow_retry=False,
                )
            raise TuyaCloudError(f"Tuya Cloud rechazó la petición (HTTP {resp.status_code}).")
        if resp.status_code >= 400 or not isinstance(data, dict):
            raise TuyaCloudError(f"Tuya Cloud respondió HTTP {resp.status_code}.")
        if not data.get("success", False):
            code = data.get("code")
            if code == 1010 and with_token and _allow_retry:
                self._token = ""
                self._token_expires_at = 0.0
                return await self._request(
                    method,
                    path,
                    params=params,
                    body=body,
                    with_token=True,
                    _allow_retry=False,
                )
            msg = str(data.get("msg") or data.get("message") or "error desconocido")
            raise TuyaCloudError(
                f"Tuya Cloud: {msg}",
                code=code if isinstance(code, int) else None,
            )
        return data

    # ------------------------------------------------------------------ API pública
    async def fetch_devices(self) -> list[dict[str, Any]]:
        data = await self._request("GET", "/v1.0/iot-03/devices")
        result = data.get("result")
        return [d for d in result if isinstance(d, dict)] if isinstance(result, list) else []

    async def fetch_device_detail(self, device_id: str) -> dict[str, Any]:
        try:
            data = await self._request("GET", f"/v1.0/devices/{device_id}")
        except TuyaCloudError:
            return {}
        result = data.get("result")
        return result if isinstance(result, dict) else {}

    async def fetch_device_status(self, device_id: str) -> list[dict[str, Any]]:
        data = await self._request("GET", f"/v1.0/iot-03/devices/{device_id}/status")
        result = data.get("result")
        return [s for s in result if isinstance(s, dict)] if isinstance(result, list) else []

    async def send_commands(self, device_id: str, commands: list[dict[str, Any]]) -> None:
        await self._request(
            "POST",
            f"/v1.0/iot-03/devices/{device_id}/commands",
            body={"commands": commands},
        )
