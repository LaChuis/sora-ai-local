"""Integración de Spotify: herramientas, flujo OAuth PKCE y monitor de reproducción."""

from __future__ import annotations

import asyncio
import logging
import os
import re
import secrets as pysecrets
import time
import webbrowser
from collections.abc import Callable
from typing import Any

from integrations.base import IntegrationEvent, ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore
from integrations.spotify.client import SpotifyApiError, SpotifyClient
from integrations.spotify.oauth import build_authorize_url, build_pkce_pair

logger = logging.getLogger(__name__)

_DOMAIN = ("music",)


def _schema(
    name: str,
    description: str,
    properties: dict[str, Any] | None = None,
    required: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties or {},
                "required": required or [],
            },
        },
    }


class SpotifyIntegration:
    id = "spotify"
    nombre = "Spotify"
    dominios = _DOMAIN
    requiere_internet = True

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        api_port: int = 8766,
        browser_opener: Callable[[str], Any] | None = None,
        client: SpotifyClient | None = None,
        poll_seconds: float = 8.0,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._api_port = int(api_port)
        self._browser_opener = browser_opener or (lambda url: webbrowser.open(url, new=2))
        self._poll_seconds = float(poll_seconds)
        self._pending_auth: dict[str, dict[str, Any]] = {}
        self._client = client or SpotifyClient(secrets, self._client_id)
        self._emit = None
        self._monitor_task: asyncio.Task[None] | None = None
        self._last_key: tuple[Any, ...] | None = None

    # ------------------------------------------------------------------ configuración
    def _client_id(self) -> str:
        env = os.environ.get("SPOTIFY_CLIENT_ID", "").strip()
        if env:
            return env
        ajustes = self._config.get(self.id).get("ajustes") or {}
        return str(ajustes.get("client_id") or "").strip()

    def redirect_uri(self) -> str:
        return f"http://127.0.0.1:{self._api_port}/integrations/spotify/auth/callback"

    def configurado(self) -> bool:
        return bool(self._client_id() and self._client.has_tokens())

    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(
                name="reproducir_en_spotify",
                schema=_schema(
                    "reproducir_en_spotify",
                    (
                        "Busca y reproduce música en Spotify: una canción, artista, álbum o playlist. "
                        "Usa el dispositivo activo o activa el primero disponible."
                    ),
                    properties={
                        "consulta": {
                            "type": "string",
                            "description": "Nombre de la canción, artista, álbum o playlist a reproducir.",
                        },
                        "tipo": {
                            "type": "string",
                            "enum": ["cancion", "artista", "album", "playlist"],
                            "description": "Tipo de búsqueda. Por defecto 'cancion'.",
                        },
                    },
                    required=["consulta"],
                ),
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=12.0,
            ),
            ToolSpec(
                name="control_reproduccion",
                schema=_schema(
                    "control_reproduccion",
                    (
                        "Controla la reproducción de Spotify: play, pause, siguiente, anterior, aleatorio, "
                        "repetir o volumen. Para aleatorio/repetir usa 'valor' (on/off, track/context)."
                    ),
                    properties={
                        "accion": {
                            "type": "string",
                            "enum": ["play", "pause", "siguiente", "anterior", "aleatorio", "repetir", "volumen"],
                            "description": "Acción de reproducción a ejecutar.",
                        },
                        "valor": {
                            "type": "string",
                            "description": "Valor opcional para aleatorio (on/off), repetir (track/context/off) o volumen (0-100).",
                        },
                    },
                    required=["accion"],
                ),
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=8.0,
            ),
            ToolSpec(
                name="que_suena",
                schema=_schema(
                    "que_suena",
                    "Consulta qué canción está sonando actualmente en Spotify.",
                ),
                policy=ToolPolicy.READ,
                timeout=8.0,
            ),
        ]

    def tool_hints(self) -> tuple[str, ...]:
        return (
            "spotify",
            "música",
            "musica",
            "canción",
            "cancion",
            "canciones",
            "playlist",
            "álbum",
            "album",
            "pausa",
            "pausar",
            "reanuda",
            "reanudar",
            "aleatorio",
            "repetir",
            "volumen",
        )

    def estado(self) -> dict[str, Any]:
        return {
            "conectado": bool(self._client.has_tokens()),
            "detalles": {
                "redirect_uri": self.redirect_uri(),
                "ayuda": (
                    "Crea una app en developer.spotify.com/dashboard, agrega el Redirect URI mostrado y pega "
                    "aquí el Client ID. Para pausar o cambiar de canción necesitas Spotify Premium."
                ),
                "campos_config": [
                    {"clave": "client_id", "etiqueta": "Client ID de Spotify", "tipo": "text"},
                ],
                "valores": {"client_id": self._client_id()},
            },
        }

    # ------------------------------------------------------------------ ciclo de vida
    async def start(self, emit) -> None:
        self._emit = emit
        if self._monitor_task is None:
            self._monitor_task = asyncio.create_task(self._monitor_loop())

    async def stop(self) -> None:
        if self._monitor_task is not None:
            self._monitor_task.cancel()
            try:
                await self._monitor_task
            except (asyncio.CancelledError, Exception):  # noqa: B014
                pass
            self._monitor_task = None
        self._emit = None
        await self._client.aclose()

    async def _monitor_loop(self) -> None:
        while True:
            try:
                if self.configurado():
                    await self._poll_now_playing()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.debug("Monitor de Spotify sin cambios: %s", exc)
            await asyncio.sleep(self._poll_seconds)

    async def _poll_now_playing(self) -> None:
        data = await self._client.get_currently_playing()
        snapshot: dict[str, Any] | None = None
        if data and data.get("item"):
            item = data["item"]
            artists = ", ".join(
                str(a.get("name") or "") for a in (item.get("artists") or []) if a.get("name")
            )
            snapshot = {
                "id": item.get("id"),
                "uri": item.get("uri"),
                "track": item.get("name"),
                "artists": artists,
                "album": (item.get("album") or {}).get("name"),
                "is_playing": bool(data.get("is_playing")),
                "progress_ms": data.get("progress_ms"),
                "device": (data.get("device") or {}).get("name"),
            }
        key = (snapshot.get("uri"), snapshot.get("is_playing")) if snapshot else None
        if key == self._last_key:
            return
        self._last_key = key
        if self._emit is None:
            return
        if snapshot is None:
            await self._emit(IntegrationEvent(origen=self.id, tipo="playback_stopped", datos={}))
        else:
            await self._emit(IntegrationEvent(origen=self.id, tipo="track_changed", datos=snapshot))

    # ------------------------------------------------------------------ OAuth
    async def start_auth(self) -> dict[str, Any]:
        client_id = self._client_id()
        redirect_uri = self.redirect_uri()
        if not client_id:
            return {
                "ok": False,
                "error": (
                    "Falta el Client ID de Spotify. Escribe el Client ID en la tarjeta de Spotify y guarda "
                    f"la configuración. El Redirect URI registrado en el dashboard debe ser: {redirect_uri}"
                ),
            }
        verifier, challenge = build_pkce_pair()
        state = pysecrets.token_urlsafe(24)
        now = time.time()
        self._pending_auth = {
            k: v for k, v in self._pending_auth.items() if now - float(v.get("created_at") or 0) < 600
        }
        self._pending_auth[state] = {
            "verifier": verifier,
            "redirect_uri": redirect_uri,
            "created_at": now,
        }
        url = build_authorize_url(
            client_id=client_id,
            redirect_uri=redirect_uri,
            state=state,
            code_challenge=challenge,
        )
        try:
            self._browser_opener(url)
            abierto = True
        except Exception as exc:  # noqa: BLE001
            logger.warning("No se pudo abrir el navegador para Spotify: %s", exc)
            abierto = False
        return {
            "ok": True,
            "url": url,
            "abierto": abierto,
            "mensaje": (
                "Se abrió el navegador para iniciar sesión en Spotify. Al terminar, vuelve al panel y pulsa Actualizar."
                if abierto
                else f"Abre esta URL en tu navegador para iniciar sesión en Spotify: {url}"
            ),
        }

    async def handle_auth_callback(self, params: dict[str, Any]) -> dict[str, Any]:
        if params.get("error"):
            return {"ok": False, "error": f"Spotify rechazó la autorización: {params.get('error')}"}
        state = str(params.get("state") or "")
        code = str(params.get("code") or "")
        pending = self._pending_auth.pop(state, None)
        if not pending:
            return {"ok": False, "error": "Estado OAuth inválido o expirado; vuelve a intentar la conexión."}
        if not code:
            return {"ok": False, "error": "Spotify no devolvió el código de autorización."}
        try:
            await self._client.exchange_code(
                code=code,
                redirect_uri=str(pending["redirect_uri"]),
                code_verifier=str(pending["verifier"]),
            )
        except SpotifyApiError as exc:
            return {"ok": False, "error": f"No se pudo completar la conexión con Spotify: {exc.message}"}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"No se pudo completar la conexión con Spotify: {exc}"}
        self._last_key = None
        return {"ok": True, "mensaje": "Spotify conectado. Ya puedes pedirle música a Sora."}

    async def on_disconnect(self) -> None:
        self._client.clear_tokens()
        self._last_key = None

    # ------------------------------------------------------------------ tools
    async def test(self) -> dict[str, Any]:
        if not self.configurado():
            if not self._client_id():
                return {"ok": False, "mensaje": "Falta el Client ID de Spotify."}
            return {"ok": False, "mensaje": "Spotify aún no está conectado; pulsa Conectar."}
        try:
            data = await self._client.get_currently_playing()
        except SpotifyApiError as exc:
            return {"ok": False, "mensaje": self._friendly_error(exc)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"Sin conexión con Spotify: {exc}"}
        if data and data.get("item"):
            return {"ok": True, "mensaje": f"Conectado. Suena '{data['item'].get('name')}'."}
        return {"ok": True, "mensaje": "Conectado. No hay reproducción activa ahora mismo."}

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if not self.configurado():
            return "Spotify no está conectado. Abre el panel de Integraciones y pulsa Conectar."
        try:
            if tool == "que_suena":
                return await self._que_suena()
            if tool == "control_reproduccion":
                return await self._control_reproduccion(args)
            if tool == "reproducir_en_spotify":
                return await self._reproducir(args)
            return f"Herramienta desconocida en Spotify: {tool}"
        except SpotifyApiError as exc:
            return self._friendly_error(exc)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Error ejecutando tool de Spotify '%s'", tool)
            return f"No se pudo completar la acción en Spotify: {exc}"

    @staticmethod
    def _friendly_error(exc: SpotifyApiError) -> str:
        msg = (exc.message or "").strip()
        low = msg.lower()
        if exc.status == 403 and "premium" in low:
            return "Spotify requiere una cuenta Premium para controlar la reproducción."
        if exc.status == 429:
            return "Spotify limitó las peticiones temporalmente; intenta de nuevo en unos segundos."
        if exc.status == 401:
            return "La sesión de Spotify expiró; vuelve a conectar la cuenta en Integraciones."
        if exc.status == 404 and any(k in low for k in ("device", "no active", "dispositivo")):
            return "No hay un dispositivo activo de Spotify. Abre Spotify en tu PC o teléfono y reproduce algo una vez."
        return f"Spotify respondió con un error: {msg or exc.status}"

    async def _que_suena(self) -> str:
        data = await self._client.get_currently_playing()
        if not data or not data.get("item"):
            return "No hay nada sonando en Spotify ahora mismo."
        item = data["item"]
        artists = (
            ", ".join(str(a.get("name") or "") for a in (item.get("artists") or []) if a.get("name"))
            or "artista desconocido"
        )
        album = (item.get("album") or {}).get("name") or ""
        state = "reproduciendo" if data.get("is_playing") else "en pausa"
        device = (data.get("device") or {}).get("name") or ""
        extra = f" en {device}" if device else ""
        album_txt = f" del álbum {album}" if album else ""
        return f"Suena '{item.get('name')}' de {artists}{album_txt}, {state}{extra}."

    async def _control_reproduccion(self, args: dict[str, Any]) -> str:
        accion = str(args.get("accion") or "").strip().lower()
        valor = str(args.get("valor") or "").strip().lower()
        if accion in ("play", "reproducir", "reanudar"):
            await self._client.play()
            return "Reanudando la reproducción en Spotify."
        if accion in ("pause", "pausa", "pausar"):
            await self._client.pause()
            return "Reproducción pausada en Spotify."
        if accion in ("siguiente", "next"):
            await self._client.next_track()
            return "Pasando a la siguiente canción."
        if accion in ("anterior", "previous", "prev"):
            await self._client.previous_track()
            return "Regresando a la canción anterior."
        if accion in ("aleatorio", "shuffle"):
            if valor in ("off", "no", "desactivar", "desactivado", "false"):
                state = False
            elif valor in ("on", "si", "sí", "activar", "activado", "true"):
                state = True
            else:
                state = True
            await self._client.set_shuffle(state)
            return "Modo aleatorio activado." if state else "Modo aleatorio desactivado."
        if accion in ("repetir", "repeat"):
            if valor in ("track", "canción", "cancion", "una", "pista"):
                state = "track"
            elif valor in ("off", "no", "desactivar", "desactivado", "false"):
                state = "off"
            else:
                state = "context"
            await self._client.set_repeat(state)
            labels = {"track": "repetir canción", "context": "repetir contexto", "off": "sin repetición"}
            return f"Modo de repetición: {labels[state]}."
        if accion in ("volumen", "volume"):
            if not valor:
                return "Indica el volumen deseado (0 a 100)."
            try:
                percent = int(float(valor.replace("%", "")))
            except ValueError:
                return "El volumen debe ser un número entre 0 y 100."
            await self._client.set_volume(percent)
            return f"Volumen ajustado al {max(0, min(100, percent))} por ciento."
        return "Acción de Spotify no reconocida. Usa play, pause, siguiente, anterior, aleatorio, repetir o volumen."

    async def _reproducir(self, args: dict[str, Any]) -> str:
        consulta = str(args.get("consulta") or "").strip()
        if not consulta:
            return "Indica qué canción, artista, álbum o playlist quieres reproducir."
        tipo = str(args.get("tipo") or "cancion").strip().lower()
        if tipo in ("canción", "track"):
            tipo = "cancion"
        elif tipo == "artist":
            tipo = "artista"
        elif tipo == "álbum":
            tipo = "album"
        if tipo not in ("cancion", "artista", "album", "playlist"):
            tipo = "cancion"
        item = await self._client.search(consulta, tipo)
        if not item:
            return f"No encontré resultados en Spotify para '{consulta}'."
        uri = str(item.get("uri") or "")
        name = str(item.get("name") or consulta)
        if tipo == "cancion":
            artists = ", ".join(
                str(a.get("name") or "") for a in (item.get("artists") or []) if a.get("name")
            )
            await self._client.play(uris=[uri])
            suffix = f" de {artists}" if artists else ""
            return f"Reproduciendo '{name}'{suffix} en Spotify."
        if tipo == "playlist":
            await self._client.play(context_uri=uri)
            return f"Reproduciendo la playlist '{name}' en Spotify."
        if tipo == "album":
            artists = ", ".join(
                str(a.get("name") or "") for a in (item.get("artists") or []) if a.get("name")
            )
            await self._client.play(context_uri=uri)
            suffix = f" de {artists}" if artists else ""
            return f"Reproduciendo el álbum '{name}'{suffix} en Spotify."
        await self._client.play(context_uri=uri)
        return f"Reproduciendo música de {name} en Spotify."

    # ------------------------------------------------------------------ atajos deterministas
    def fast_intent(self, text: str):
        low = text.strip().lower().rstrip("?.! ")
        low = re.sub(r"^(?:oye\s+sora|hey\s+sora|sora)[\s,]+", "", low)
        if re.fullmatch(
            r"(?:pausa|pausar|pausa\s+la\s+m[uú]sica|pausa\s+la\s+canci[oó]n|pausa\s+spotify|"
            r"p[aá]sale\s+a\s+la\s+m[uú]sica)",
            low,
        ):
            return ("control_reproduccion", {"accion": "pause"}, "asentir")
        if re.fullmatch(
            r"(?:reanuda|reanudar|contin[uú]a|sigue|quita\s+la\s+pausa)"
            r"(?:\s+la\s+(?:m[uú]sica|canci[oó]n|reproducci[oó]n))?",
            low,
        ):
            return ("control_reproduccion", {"accion": "play"}, "alegre")
        if re.fullmatch(
            r"(?:siguiente(?:\s+(?:canci[oó]n|tema|pista))?|pasa(?:r)?\s+(?:la\s+|de\s+)?(?:canci[oó]n|tema)|"
            r"cambia(?:r)?\s+(?:la\s+|de\s+)?(?:canci[oó]n|tema)|salta(?:r)?\s+(?:la\s+|de\s+)?canci[oó]n)",
            low,
        ):
            return ("control_reproduccion", {"accion": "siguiente"}, "asentir")
        if re.fullmatch(
            r"(?:anterior|regresa(?:r)?\s+(?:la\s+)?canci[oó]n|vuelve\s+a\s+la\s+canci[oó]n\s+anterior|"
            r"canci[oó]n\s+(?:anterior|previa))",
            low,
        ):
            return ("control_reproduccion", {"accion": "anterior"}, "asentir")
        if re.search(
            r"\bqu[eé]\s+(?:est[aá]\s+sonando|suena|canci[oó]n\s+(?:est[aá]\s+sonando|suena))\b|\bqu[eé]\s+suena\b",
            low,
        ):
            return ("que_suena", {}, "explicando")
        return None
