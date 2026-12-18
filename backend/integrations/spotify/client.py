"""Cliente HTTP asíncrono para Spotify Web API con tokens guardados en el almacén seguro."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from typing import Any

import httpx

from integrations.secrets import SecretStore
from integrations.spotify.oauth import TOKEN_URL

logger = logging.getLogger(__name__)

API_BASE_URL = "https://api.spotify.com/v1"

SECRET_ACCESS = "spotify:access_token"
SECRET_REFRESH = "spotify:refresh_token"
SECRET_EXPIRES = "spotify:expires_at"
SECRET_SCOPE = "spotify:scope"


class SpotifyApiError(RuntimeError):
    """Error controlado de la API o del flujo OAuth de Spotify."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = int(status)
        self.message = message


def _oauth_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except Exception:  # noqa: BLE001
        return resp.text[:200] or f"HTTP {resp.status_code}"
    if isinstance(data, dict):
        return str(data.get("error_description") or data.get("error") or f"HTTP {resp.status_code}")
    return f"HTTP {resp.status_code}"


class SpotifyClient:
    """Envoltorio de la API de Spotify con renovación automática de token."""

    def __init__(
        self,
        secrets: SecretStore,
        client_id_getter: Callable[[], str],
        *,
        api_transport: httpx.AsyncBaseTransport | None = None,
        oauth_transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 10.0,
    ) -> None:
        self.secrets = secrets
        self._client_id_getter = client_id_getter
        self._api = httpx.AsyncClient(
            base_url=API_BASE_URL,
            timeout=httpx.Timeout(timeout),
            transport=api_transport,
        )
        self._oauth = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout),
            transport=oauth_transport,
        )

    async def aclose(self) -> None:
        await self._api.aclose()
        await self._oauth.aclose()

    # ------------------------------------------------------------------ tokens
    def has_tokens(self) -> bool:
        return bool(self.secrets.get(SECRET_REFRESH) or self.secrets.get(SECRET_ACCESS))

    def clear_tokens(self) -> None:
        for name in (SECRET_ACCESS, SECRET_REFRESH, SECRET_EXPIRES, SECRET_SCOPE):
            self.secrets.delete(name)

    def _store_token_payload(self, payload: dict[str, Any]) -> None:
        access = str(payload.get("access_token") or "")
        if access:
            self.secrets.set(SECRET_ACCESS, access)
        if payload.get("refresh_token"):
            self.secrets.set(SECRET_REFRESH, str(payload["refresh_token"]))
        try:
            expires_in = float(payload.get("expires_in") or 3600)
        except (TypeError, ValueError):
            expires_in = 3600.0
        self.secrets.set(SECRET_EXPIRES, str(time.time() + expires_in))
        if payload.get("scope"):
            self.secrets.set(SECRET_SCOPE, str(payload["scope"]))

    async def exchange_code(self, *, code: str, redirect_uri: str, code_verifier: str) -> dict[str, Any]:
        client_id = self._client_id_getter()
        if not client_id:
            raise SpotifyApiError(400, "Falta el Client ID de Spotify.")
        resp = await self._oauth.post(
            TOKEN_URL,
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "client_id": client_id,
                "code_verifier": code_verifier,
            },
        )
        if resp.status_code >= 400:
            raise SpotifyApiError(resp.status_code, _oauth_error(resp))
        payload = resp.json()
        if not isinstance(payload, dict) or not payload.get("access_token"):
            raise SpotifyApiError(500, "Respuesta de token inválida.")
        self._store_token_payload(payload)
        return payload

    async def _refresh(self) -> str:
        refresh_token = self.secrets.get(SECRET_REFRESH)
        client_id = self._client_id_getter()
        if not refresh_token or not client_id:
            raise SpotifyApiError(401, "La sesión de Spotify expiró; vuelve a conectar la integración.")
        resp = await self._oauth.post(
            TOKEN_URL,
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": client_id,
            },
        )
        if resp.status_code >= 400:
            raise SpotifyApiError(
                401,
                "No se pudo renovar la sesión de Spotify; vuelve a conectar la integración.",
            )
        payload = resp.json()
        if not isinstance(payload, dict) or not payload.get("access_token"):
            raise SpotifyApiError(401, "Respuesta de renovación inválida.")
        self._store_token_payload(payload)
        return str(payload.get("access_token") or "")

    async def _access_token(self, *, force_refresh: bool = False) -> str:
        if not force_refresh:
            token = self.secrets.get(SECRET_ACCESS)
            try:
                expires_at = float(self.secrets.get(SECRET_EXPIRES) or 0)
            except (TypeError, ValueError):
                expires_at = 0.0
            if token and time.time() < expires_at - 60:
                return token
        return await self._refresh()

    async def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> httpx.Response:
        token = await self._access_token()
        headers = {"Authorization": f"Bearer {token}"}
        resp = await self._api.request(method, path, params=params, json=json_body, headers=headers)
        if resp.status_code == 401:
            token = await self._access_token(force_refresh=True)
            resp = await self._api.request(
                method,
                path,
                params=params,
                json=json_body,
                headers={"Authorization": f"Bearer {token}"},
            )
        return resp

    @staticmethod
    def _error_from_response(resp: httpx.Response) -> SpotifyApiError:
        message = ""
        try:
            data = resp.json()
            err = data.get("error") if isinstance(data, dict) else None
            if isinstance(err, dict):
                message = str(err.get("message") or err.get("reason") or "")
            elif isinstance(err, str):
                raw = data if isinstance(data, dict) else {}
                message = str(raw.get("error_description") or err)
        except Exception:  # noqa: BLE001
            message = resp.text[:200]
        return SpotifyApiError(resp.status_code, message or f"HTTP {resp.status_code}")

    # ------------------------------------------------------------------ API
    async def get_currently_playing(self) -> dict[str, Any] | None:
        resp = await self.request("GET", "/me/player/currently-playing")
        if resp.status_code == 204:
            return None
        if resp.status_code >= 400:
            raise self._error_from_response(resp)
        if not resp.content:
            return None
        try:
            data = resp.json()
        except ValueError:
            return None
        if isinstance(data, dict) and data.get("item"):
            return data
        return None

    async def get_devices(self) -> list[dict[str, Any]]:
        resp = await self.request("GET", "/me/player/devices")
        if resp.status_code >= 400:
            raise self._error_from_response(resp)
        data = resp.json() if resp.content else {}
        devices = data.get("devices") if isinstance(data, dict) else []
        return list(devices or [])

    async def _pick_device_id(self) -> str | None:
        devices = await self.get_devices()
        if not devices:
            return None
        active = [d for d in devices if d.get("is_active")]
        if active:
            return str(active[0].get("id") or "") or None
        computers = [d for d in devices if str(d.get("type") or "").lower() == "computer"]
        chosen = computers[0] if computers else devices[0]
        return str(chosen.get("id") or "") or None

    async def transfer_to_device(self, device_id: str, *, play: bool = False) -> None:
        resp = await self.request("PUT", "/me/player", json_body={"device_ids": [device_id], "play": play})
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def play(self, *, uris: list[str] | None = None, context_uri: str | None = None) -> None:
        body: dict[str, Any] = {}
        if uris:
            body["uris"] = list(uris)
        if context_uri:
            body["context_uri"] = context_uri
        resp = await self.request("PUT", "/me/player/play", json_body=body or None)
        if resp.status_code == 404:
            device_id = await self._pick_device_id()
            if not device_id:
                raise SpotifyApiError(
                    404,
                    "No hay un dispositivo activo de Spotify. Abre Spotify en tu PC o teléfono y reproduce algo una vez.",
                )
            await self.transfer_to_device(device_id, play=not body)
            if body:
                await asyncio.sleep(0.4)
                resp = await self.request(
                    "PUT",
                    "/me/player/play",
                    params={"device_id": device_id},
                    json_body=body,
                )
                if resp.status_code >= 400:
                    raise self._error_from_response(resp)
            return
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def pause(self) -> None:
        resp = await self.request("PUT", "/me/player/pause")
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def next_track(self) -> None:
        resp = await self.request("POST", "/me/player/next")
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def previous_track(self) -> None:
        resp = await self.request("POST", "/me/player/previous")
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def set_shuffle(self, state: bool) -> None:
        resp = await self.request("PUT", "/me/player/shuffle", params={"state": "true" if state else "false"})
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def set_repeat(self, state: str) -> None:
        resp = await self.request("PUT", "/me/player/repeat", params={"state": state})
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def set_volume(self, percent: int) -> None:
        clamped = max(0, min(100, int(percent)))
        resp = await self.request("PUT", "/me/player/volume", params={"volume_percent": clamped})
        if resp.status_code >= 400:
            raise self._error_from_response(resp)

    async def search(self, query: str, kind: str) -> dict[str, Any] | None:
        type_map = {"cancion": "track", "artista": "artist", "album": "album", "playlist": "playlist"}
        typ = type_map.get(kind, "track")
        resp = await self.request("GET", "/search", params={"q": query, "type": typ, "limit": 1})
        if resp.status_code >= 400:
            raise self._error_from_response(resp)
        data = resp.json() if resp.content else {}
        if not isinstance(data, dict):
            return None
        items = ((data.get(f"{typ}s") or {}).get("items")) or []
        return items[0] if items else None
