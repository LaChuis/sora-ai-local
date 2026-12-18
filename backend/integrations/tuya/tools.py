"""Integración Tuya/Steren: luces y enchufes con control local (LAN) y respaldo Tuya Cloud."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from typing import Any

from integrations.base import IntegrationEvent, ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore
from integrations.tuya.cloud import DEFAULT_BASE_URL, TuyaCloudClient, TuyaCloudError
from integrations.tuya.local import TinytuyaLocal, TuyaLocalError

logger = logging.getLogger(__name__)

_DOMAIN = ("smart_home",)
_SECRET_CLIENT_SECRET = "tuya:client_secret"
_SECRET_DEVICES = "tuya:devices"

_LIGHT_DPS: dict[str, str] = {
    "switch": "20",
    "work_mode": "21",
    "bright": "22",
    "temp": "23",
    "colour": "24",
}
_PLUG_DPS: dict[str, str] = {"switch": "1"}

_LIGHT_CATEGORIES = {"dj", "dd", "fwl", "tynd", "xdd", "bcl", "mbd", "dc"}
_PLUG_CATEGORIES = {"cz", "kg", "tgkg", "pc", "tdq", "zndb"}

_COLOR_NAMES: dict[str, int] = {
    "rojo": 0,
    "naranja": 30,
    "amarillo": 60,
    "verde": 120,
    "cian": 180,
    "azul": 240,
    "morado": 280,
    "violeta": 290,
    "magenta": 320,
    "rosa": 330,
}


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


def _device_kind(category: str, codes: set[str]) -> str:
    cat = (category or "").strip().lower()
    if cat in _LIGHT_CATEGORIES or any(
        code.startswith(("switch_led", "bright", "colour", "temp_value")) for code in codes
    ):
        return "light"
    if cat in _PLUG_CATEGORIES or any(code.startswith("switch_") for code in codes):
        return "plug"
    return "switch"


def _power_code(device: dict[str, Any]) -> str:
    if device.get("kind") == "light":
        return "switch_led"
    codes = [str(c) for c in (device.get("codes") or [])]
    for wanted in ("switch_1", "switch"):
        if wanted in codes:
            return wanted
    for code in codes:
        if code.startswith("switch"):
            return code
    return "switch_1"


def _is_white(color: str) -> bool:
    return color.strip().lower() in (
        "blanco",
        "blanco cálido",
        "blanco calido",
        "blanco frío",
        "blanco frio",
        "white",
    )


def _rgb_to_tuya_hsv(r: float, g: float, b: float) -> dict[str, int]:
    mx, mn = max(r, g, b), min(r, g, b)
    v = mx
    s = 0.0 if mx == 0 else (mx - mn) / mx
    if mx == mn:
        h = 0.0
    elif mx == r:
        h = (60 * ((g - b) / (mx - mn)) + 360) % 360
    elif mx == g:
        h = (60 * ((b - r) / (mx - mn)) + 120) % 360
    else:
        h = (60 * ((r - g) / (mx - mn)) + 240) % 360
    return {"h": int(round(h)), "s": int(round(s * 1000)), "v": int(round(v * 1000))}


def _parse_colour_tuya(color: str) -> dict[str, Any] | None:
    text = (color or "").strip().lower()
    if not text:
        return None
    if text.startswith("#"):
        hexv = text[1:]
        if len(hexv) == 3:
            hexv = "".join(ch * 2 for ch in hexv)
        if len(hexv) != 6:
            return None
        try:
            r = int(hexv[0:2], 16) / 255.0
            g = int(hexv[2:4], 16) / 255.0
            b = int(hexv[4:6], 16) / 255.0
        except ValueError:
            return None
        return _rgb_to_tuya_hsv(r, g, b)
    hue = _COLOR_NAMES.get(text)
    if hue is None:
        return None
    return {"h": hue, "s": 1000, "v": 1000}


def _parse_percent(value: Any, *, lo: int = 1, hi: int = 100) -> int | None:
    if value is None or str(value).strip() == "":
        return None
    try:
        num = float(str(value).replace("%", "").strip())
    except (TypeError, ValueError):
        return None
    if num < lo or num > hi:
        return None
    return int(round(num))


def _normalize_state(values: dict[str, Any], device: dict[str, Any]) -> dict[str, Any]:
    power_code = _power_code(device)
    power: bool | None = None
    if power_code in values:
        power = bool(values.get(power_code))
    bright_raw = values.get("bright_value_v2", values.get("bright_value"))
    brightness: int | None = None
    if isinstance(bright_raw, (int, float)):
        brightness = max(0, min(100, int(round(float(bright_raw) / 10.0))))
    temp_raw = values.get("temp_value_v2", values.get("temp_value"))
    temperature: int | None = None
    if isinstance(temp_raw, (int, float)):
        temperature = max(0, min(100, int(round(float(temp_raw) / 10.0))))
    return {"power": power, "brightness": brightness, "temp": temperature}


def _codes_from_dps(dps: dict[str, Any], device: dict[str, Any]) -> dict[str, Any]:
    dps_map = device.get("dps") or (_LIGHT_DPS if device.get("kind") == "light" else _PLUG_DPS)
    out: dict[str, Any] = {}
    switch_dp = str(dps_map.get("switch") or "")
    if switch_dp in dps:
        out[_power_code(device)] = dps[switch_dp]
    if device.get("kind") == "light":
        for key, code in (
            ("bright", "bright_value_v2"),
            ("temp", "temp_value_v2"),
            ("colour", "colour_data_v2"),
        ):
            dp = str(dps_map.get(key) or "")
            if dp and dp in dps:
                out[code] = dps[dp]
    return out


class TuyaIntegration:
    id = "tuya"
    nombre = "Steren / Tuya"
    dominios = _DOMAIN
    requiere_internet = True

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        cloud: TuyaCloudClient | None = None,
        local: TinytuyaLocal | None = None,
        poll_seconds: float = 20.0,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._cloud = cloud or TuyaCloudClient(
            self._client_id,
            self._client_secret,
            self._base_url,
        )
        self._local = local or TinytuyaLocal()
        self._poll_seconds = float(poll_seconds)
        self._emit = None
        self._monitor_task: asyncio.Task[None] | None = None
        self._last_states: dict[str, tuple[Any, ...]] = {}

    # ------------------------------------------------------------------ credenciales / config
    def _ajustes(self) -> dict[str, Any]:
        return self._config.get(self.id).get("ajustes") or {}

    def _client_id(self) -> str:
        env = os.environ.get("TUYA_CLIENT_ID", "").strip()
        if env:
            return env
        return str(self._ajustes().get("client_id") or "").strip()

    def _client_secret(self) -> str:
        env = os.environ.get("TUYA_CLIENT_SECRET", "").strip()
        if env:
            return env
        return str(self._secrets.get(_SECRET_CLIENT_SECRET) or "").strip()

    def _base_url(self) -> str:
        env = os.environ.get("TUYA_BASE_URL", "").strip()
        if env:
            return env
        return str(self._ajustes().get("base_url") or DEFAULT_BASE_URL).strip()

    def sanitize_config(self, ajustes: dict[str, Any]) -> dict[str, Any]:
        """Mueve el Access Secret al almacén cifrado y devuelve solo ajustes no sensibles."""
        clean = dict(ajustes)
        secret = clean.pop("client_secret", None)
        if secret is not None and str(secret).strip():
            self._secrets.set(_SECRET_CLIENT_SECRET, str(secret).strip())
        return clean

    def configurado(self) -> bool:
        return bool(self._client_id() and self._client_secret() and self._load_devices())

    # ------------------------------------------------------------------ caché de dispositivos
    def _load_devices(self) -> list[dict[str, Any]]:
        raw = self._secrets.get(_SECRET_DEVICES)
        if not raw:
            return []
        try:
            data = json.loads(raw)
        except ValueError:
            return []
        devices = data.get("devices") if isinstance(data, dict) else data
        if not isinstance(devices, list):
            return []
        return [d for d in devices if isinstance(d, dict)]

    def _save_devices(self, devices: list[dict[str, Any]]) -> None:
        payload = {"synced_at": time.time(), "devices": devices}
        self._secrets.set(_SECRET_DEVICES, json.dumps(payload, ensure_ascii=False))

    # ------------------------------------------------------------------ contrato Integration
    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(
                name="listar_dispositivos",
                schema=_schema(
                    "listar_dispositivos",
                    "Lista las luces y enchufes inteligentes configurados en Sora.",
                ),
                policy=ToolPolicy.READ,
                timeout=5.0,
            ),
            ToolSpec(
                name="controlar_luz",
                schema=_schema(
                    "controlar_luz",
                    (
                        "Enciende, apaga, alterna o ajusta brillo, color o temperatura de una luz inteligente. "
                        "Puedes indicar el nombre del dispositivo o 'todas' para aplicar a todas las luces."
                    ),
                    properties={
                        "dispositivo": {
                            "type": "string",
                            "description": "Nombre de la luz (ej. 'Foco Sala') o 'todas'.",
                        },
                        "accion": {
                            "type": "string",
                            "enum": ["encender", "apagar", "alternar", "brillo", "color", "temperatura"],
                            "description": "Acción a ejecutar sobre la luz.",
                        },
                        "brillo": {
                            "type": "number",
                            "description": "Brillo de 1 a 100 (opcional, para acción 'brillo' o al encender).",
                        },
                        "color": {
                            "type": "string",
                            "description": "Color por nombre ('azul', 'rojo', 'blanco') o hexadecimal '#RRGGBB'.",
                        },
                        "temperatura": {
                            "type": "number",
                            "description": "Temperatura de color de 0 (cálido) a 100 (frío).",
                        },
                    },
                    required=["dispositivo", "accion"],
                ),
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=12.0,
            ),
            ToolSpec(
                name="controlar_enchufe",
                schema=_schema(
                    "controlar_enchufe",
                    "Enciende, apaga o alterna un enchufe o interruptor inteligente.",
                    properties={
                        "dispositivo": {
                            "type": "string",
                            "description": "Nombre del enchufe o interruptor (ej. 'Enchufe TV').",
                        },
                        "accion": {
                            "type": "string",
                            "enum": ["encender", "apagar", "alternar"],
                            "description": "Acción a ejecutar sobre el enchufe.",
                        },
                    },
                    required=["dispositivo", "accion"],
                ),
                policy=ToolPolicy.WRITE,
                timeout=12.0,
            ),
            ToolSpec(
                name="estado_luces",
                schema=_schema(
                    "estado_luces",
                    "Consulta el estado actual de las luces inteligentes (encendido, brillo y temperatura).",
                    properties={
                        "dispositivo": {
                            "type": "string",
                            "description": "Nombre de una luz concreta (opcional).",
                        },
                    },
                ),
                policy=ToolPolicy.READ,
                timeout=20.0,
            ),
        ]

    def tool_hints(self) -> tuple[str, ...]:
        return (
            "luz",
            "luces",
            "foco",
            "focos",
            "lámpara",
            "lampara",
            "lámparas",
            "lamparas",
            "enchufe",
            "enchufes",
            "apaga",
            "apagar",
            "enciende",
            "encender",
            "prende",
            "prender",
            "iluminación",
            "iluminacion",
            "inteligente",
        )

    def estado(self) -> dict[str, Any]:
        devices = self._load_devices()
        lights = [d for d in devices if d.get("kind") == "light"]
        plugs = [d for d in devices if d.get("kind") in ("plug", "switch")]
        resumen = ""
        if devices:
            resumen = f" {len(devices)} dispositivos sincronizados ({len(lights)} luces, {len(plugs)} enchufes)."
        return {
            "conectado": self.configurado(),
            "detalles": {
                "ayuda": (
                    "Crea un proyecto en iot.tuya.com (centro de datos Americas), vincula tu cuenta de Steren Home "
                    "en Devices > Link Tuya App Account con el código QR y copia Access ID y Access Secret. "
                    "El Access Secret no se muestra; déjalo vacío para conservarlo. Pulsa Conectar para importar "
                    "tus dispositivos y sus llaves locales." + resumen
                ),
                "campos_config": [
                    {"clave": "client_id", "etiqueta": "Access ID de Tuya", "tipo": "text"},
                    {"clave": "client_secret", "etiqueta": "Access Secret de Tuya", "tipo": "password"},
                ],
                "valores": {"client_id": self._client_id()},
                "dispositivos": [
                    {"id": d.get("id"), "nombre": d.get("name"), "tipo": d.get("kind")} for d in devices
                ],
            },
        }

    async def start(self, emit) -> None:
        self._emit = emit
        if self._monitor_task is None and self._poll_seconds > 0:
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
        await self._cloud.aclose()

    # ------------------------------------------------------------------ sincronización / auth
    async def start_auth(self) -> dict[str, Any]:
        client_id = self._client_id()
        secret = self._client_secret()
        if not client_id or not secret:
            return {
                "ok": False,
                "error": (
                    "Falta el Access ID o Access Secret de Tuya. Escríbelos en la tarjeta de Steren / Tuya "
                    "y pulsa Guardar configuración."
                ),
            }
        try:
            cloud_devices = await self._cloud.fetch_devices()
        except TuyaCloudError as exc:
            return {"ok": False, "error": str(exc.message)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"No se pudo consultar Tuya Cloud: {exc}"}
        if not cloud_devices:
            return {
                "ok": False,
                "error": (
                    "Tuya Cloud no devolvió dispositivos. Verifica que vinculaste tu cuenta de Steren Home "
                    "al proyecto (Devices > Link Tuya App Account)."
                ),
            }
        devices: list[dict[str, Any]] = []
        for item in cloud_devices[:30]:
            dev_id = str(item.get("id") or "")
            if not dev_id:
                continue
            status_list = item.get("status") if isinstance(item.get("status"), list) else []
            codes = {
                str(entry.get("code"))
                for entry in status_list
                if isinstance(entry, dict) and entry.get("code")
            }
            category = str(item.get("category") or "")
            kind = _device_kind(category, codes)
            detail: dict[str, Any] = {}
            try:
                detail = await self._cloud.fetch_device_detail(dev_id)
            except Exception:  # noqa: BLE001
                detail = {}
            local_key = str(detail.get("local_key") or item.get("local_key") or "")
            ip = str(detail.get("ip") or item.get("ip") or "")
            devices.append(
                {
                    "id": dev_id,
                    "name": str(item.get("name") or dev_id),
                    "category": category,
                    "kind": kind,
                    "codes": sorted(codes),
                    "local_key": local_key,
                    "ip": ip,
                    "version": str(item.get("version") or detail.get("version") or "3.3"),
                    "online": bool(item.get("online", True)),
                    "dps": dict(_LIGHT_DPS if kind == "light" else _PLUG_DPS),
                }
            )
        missing_ip = [d for d in devices if d.get("local_key") and not d.get("ip")]
        if missing_ip and self._local.available():
            try:
                found = await self._local.scan()
                by_id = {
                    str(info.get("gwId") or ""): str(ip)
                    for ip, info in (found or {}).items()
                    if isinstance(info, dict)
                }
                for device in devices:
                    if not device.get("ip") and device["id"] in by_id:
                        device["ip"] = by_id[device["id"]]
            except Exception as exc:  # noqa: BLE001
                logger.debug("Escaneo local Tuya falló: %s", exc)
        self._save_devices(devices)
        self._last_states.clear()
        lights = sum(1 for d in devices if d.get("kind") == "light")
        plugs = len(devices) - lights
        local_ready = sum(1 for d in devices if d.get("local_key") and d.get("ip"))
        return {
            "ok": True,
            "mensaje": (
                f"{len(devices)} dispositivos importados ({lights} luces, {plugs} enchufes). "
                f"Listos para control local: {local_ready}."
            ),
        }

    async def test(self) -> dict[str, Any]:
        if not (self._client_id() and self._client_secret()):
            return {"ok": False, "mensaje": "Faltan Access ID y Access Secret de Tuya."}
        devices = self._load_devices()
        if not devices:
            return {"ok": False, "mensaje": "Sin dispositivos sincronizados; pulsa Conectar para importarlos."}
        device = next((d for d in devices if d.get("kind") == "light"), devices[0])
        try:
            values, backend = await self._get_status(device)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"No se pudo consultar '{device.get('name')}': {exc}"}
        state = _normalize_state(values, device)
        power = "encendido" if state.get("power") else "apagado"
        return {
            "ok": True,
            "mensaje": f"Conexión {backend} correcta con '{device.get('name')}' ({power}).",
        }

    # ------------------------------------------------------------------ transporte local/cloud
    async def _get_status(self, device: dict[str, Any]) -> tuple[dict[str, Any], str]:
        local_error = ""
        if device.get("local_key") and device.get("ip") and self._local.available():
            try:
                dps = await self._local.status(device)
                return _codes_from_dps(dps, device), "local"
            except Exception as exc:  # noqa: BLE001
                local_error = str(exc)
                logger.debug("Estado local falló para %s: %s", device.get("name"), exc)
        try:
            status_list = await self._cloud.fetch_device_status(str(device.get("id")))
            return {
                str(entry.get("code")): entry.get("value")
                for entry in status_list
                if isinstance(entry, dict) and entry.get("code")
            }, "cloud"
        except Exception as exc:  # noqa: BLE001
            detail = f" Error local: {local_error}." if local_error else ""
            raise TuyaLocalError(
                f"No se pudo consultar '{device.get('name')}': {exc}.{detail}"
            ) from exc

    async def _apply_to_device(
        self,
        device: dict[str, Any],
        cloud_commands: list[dict[str, Any]],
        local_dps: dict[str, Any],
    ) -> str:
        local_error = ""
        if (
            local_dps
            and device.get("local_key")
            and device.get("ip")
            and self._local.available()
        ):
            try:
                await self._local.set_dps(device, local_dps)
                return "local"
            except Exception as exc:  # noqa: BLE001
                local_error = str(exc)
                logger.debug("Control local falló para %s: %s", device.get("name"), exc)
        try:
            await self._cloud.send_commands(str(device.get("id")), cloud_commands)
            return "cloud"
        except Exception as exc:  # noqa: BLE001
            detail = f" Error local: {local_error}." if local_error else ""
            raise TuyaLocalError(
                f"No se pudo controlar '{device.get('name')}': {exc}.{detail}"
            ) from exc

    # ------------------------------------------------------------------ monitor de estado
    async def _monitor_loop(self) -> None:
        while True:
            try:
                if self.configurado():
                    await self._poll_states()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.debug("Monitor de Tuya sin cambios: %s", exc)
            await asyncio.sleep(self._poll_seconds)

    async def _poll_states(self) -> None:
        for device in self._load_devices():
            try:
                values, _backend = await self._get_status(device)
            except Exception:  # noqa: BLE001
                continue
            state = _normalize_state(values, device)
            key = (state.get("power"), state.get("brightness"), state.get("temp"))
            device_id = str(device.get("id") or "")
            previous = self._last_states.get(device_id)
            if previous is None:
                self._last_states[device_id] = key
                continue
            if key == previous:
                continue
            self._last_states[device_id] = key
            if self._emit is not None:
                await self._emit(
                    IntegrationEvent(
                        origen=self.id,
                        tipo="device_state_changed",
                        datos={
                            "id": device.get("id"),
                            "nombre": device.get("name"),
                            "tipo": device.get("kind"),
                            **state,
                        },
                    )
                )

    # ------------------------------------------------------------------ resolución de dispositivos
    def _resolve_targets(
        self, dispositivo: str, kinds: tuple[str, ...]
    ) -> tuple[list[dict[str, Any]], str]:
        devices = [d for d in self._load_devices() if d.get("kind") in kinds]
        query = (dispositivo or "").strip().lower()
        if not query:
            return [], "Indica qué dispositivo quieres controlar."
        if query in (
            "todas",
            "todos",
            "luces",
            "luz",
            "todas las luces",
            "todos los focos",
            "los focos",
            "las luces",
        ):
            if not devices:
                return [], "No hay luces configuradas."
            return devices, ""
        exact = [
            d
            for d in devices
            if str(d.get("name") or "").strip().lower() == query
            or str(d.get("id") or "").lower() == query
        ]
        if exact:
            return [exact[0]], ""
        partial = [d for d in devices if query in str(d.get("name") or "").strip().lower()]
        if len(partial) == 1:
            return partial, ""
        if len(partial) > 1:
            names = ", ".join(str(d.get("name")) for d in partial[:5])
            return [], f"Hay varios dispositivos que coinciden con '{dispositivo}': {names}. Indica cuál."
        available = ", ".join(str(d.get("name")) for d in devices) or "ninguno"
        return [], f"No encontré un dispositivo llamado '{dispositivo}'. Disponibles: {available}."

    # ------------------------------------------------------------------ acciones
    def _build_light_changes(
        self,
        device: dict[str, Any],
        accion: str,
        brillo: Any,
        color: str,
        temperatura: Any,
        power_now: bool | None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str | None]:
        codes: dict[str, Any] = {}
        desc: str | None = None
        if accion == "encender":
            codes["switch_led"] = True
            desc = "encendida"
            b = _parse_percent(brillo)
            if b is not None:
                codes["work_mode"] = "white"
                codes["bright_value_v2"] = max(10, min(1000, b * 10))
                desc += f" (brillo {b}%)"
            elif color:
                if _is_white(color):
                    codes["work_mode"] = "white"
                    desc += " (color blanco)"
                else:
                    colour = _parse_colour_tuya(color)
                    if colour is not None:
                        codes["work_mode"] = "colour"
                        codes["colour_data_v2"] = colour
                        desc += f" (color {color})"
            elif temperatura is not None and str(temperatura).strip() != "":
                t = _parse_percent(temperatura, lo=0, hi=100)
                if t is not None:
                    codes["work_mode"] = "white"
                    codes["temp_value_v2"] = t * 10
                    desc += f" (temperatura {t}%)"
        elif accion == "apagar":
            codes["switch_led"] = False
            desc = "apagada"
        elif accion == "alternar":
            target = not bool(power_now)
            codes["switch_led"] = target
            desc = "encendida" if target else "apagada"
        elif accion == "brillo":
            b = _parse_percent(brillo)
            if b is None:
                return [], {}, None
            codes["switch_led"] = True
            codes["work_mode"] = "white"
            codes["bright_value_v2"] = max(10, min(1000, b * 10))
            desc = f"brillo al {b}%"
        elif accion == "color":
            if _is_white(color):
                codes["switch_led"] = True
                codes["work_mode"] = "white"
                desc = "color blanco"
            else:
                colour = _parse_colour_tuya(color)
                if colour is None:
                    return [], {}, None
                codes["switch_led"] = True
                codes["work_mode"] = "colour"
                codes["colour_data_v2"] = colour
                desc = f"color {color}"
        elif accion == "temperatura":
            t = _parse_percent(temperatura, lo=0, hi=100)
            if t is None:
                return [], {}, None
            codes["switch_led"] = True
            codes["work_mode"] = "white"
            codes["temp_value_v2"] = t * 10
            desc = f"temperatura {t}%"
        else:
            return [], {}, None
        cloud_commands = [{"code": code, "value": value} for code, value in codes.items()]
        dps_map = device.get("dps") or _LIGHT_DPS
        code_to_dp = {
            "switch_led": dps_map.get("switch", "20"),
            "work_mode": dps_map.get("work_mode", "21"),
            "bright_value_v2": dps_map.get("bright", "22"),
            "temp_value_v2": dps_map.get("temp", "23"),
            "colour_data_v2": dps_map.get("colour", "24"),
        }
        local_dps: dict[str, Any] = {}
        for code, value in codes.items():
            dp = code_to_dp.get(code)
            if dp is not None:
                local_dps[str(dp)] = value
        return cloud_commands, local_dps, desc

    async def _controlar_luz(self, args: dict[str, Any]) -> str:
        dispositivo = str(args.get("dispositivo") or "").strip()
        accion = str(args.get("accion") or "").strip().lower()
        if accion not in ("encender", "apagar", "alternar", "brillo", "color", "temperatura"):
            return (
                "Acción no válida para luz. Usa encender, apagar, alternar, brillo, color o temperatura."
            )
        devices, err = self._resolve_targets(dispositivo, ("light",))
        if err:
            return err
        brillo = args.get("brillo")
        color = str(args.get("color") or "").strip()
        temperatura = args.get("temperatura")
        if accion == "brillo" and _parse_percent(brillo) is None:
            return "Indica un brillo entre 1 y 100 por ciento."
        if accion == "color" and not (_is_white(color) or _parse_colour_tuya(color) is not None):
            return "Indica un color válido, por ejemplo 'azul', 'rojo' o '#FF8800'."
        if accion == "temperatura" and _parse_percent(temperatura, lo=0, hi=100) is None:
            return "Indica una temperatura entre 0 y 100."
        results: list[str] = []
        for device in devices:
            power_now: bool | None = None
            if accion == "alternar":
                try:
                    values, _backend = await self._get_status(device)
                    power_now = bool(_normalize_state(values, device).get("power"))
                except Exception:  # noqa: BLE001
                    power_now = False
            cloud_commands, local_dps, desc = self._build_light_changes(
                device, accion, brillo, color, temperatura, power_now
            )
            if desc is None:
                return "No pude preparar el comando para la luz."
            await self._apply_to_device(device, cloud_commands, local_dps)
            results.append(f"{device.get('name')} {desc}")
        return "; ".join(results) + "."

    async def _controlar_enchufe(self, args: dict[str, Any]) -> str:
        dispositivo = str(args.get("dispositivo") or "").strip()
        accion = str(args.get("accion") or "").strip().lower()
        if accion not in ("encender", "apagar", "alternar"):
            return "Acción no válida para enchufe. Usa encender, apagar o alternar."
        devices, err = self._resolve_targets(dispositivo, ("plug", "switch"))
        if err:
            return err
        results: list[str] = []
        for device in devices:
            if accion == "alternar":
                try:
                    values, _backend = await self._get_status(device)
                    target_on = not bool(_normalize_state(values, device).get("power"))
                except Exception:  # noqa: BLE001
                    target_on = True
            else:
                target_on = accion == "encender"
            switch_code = _power_code(device)
            cloud_commands = [{"code": switch_code, "value": target_on}]
            dps_map = device.get("dps") or _PLUG_DPS
            dp = str(dps_map.get("switch") or "1")
            await self._apply_to_device(device, cloud_commands, {dp: target_on})
            results.append(f"{device.get('name')} {'encendido' if target_on else 'apagado'}")
        return "; ".join(results) + "."

    async def _estado_luces(self, dispositivo: str) -> str:
        lights = [d for d in self._load_devices() if d.get("kind") == "light"]
        if not lights:
            return "No hay luces configuradas. Sincroniza tus dispositivos en Integraciones."
        if dispositivo:
            lights, err = self._resolve_targets(dispositivo, ("light",))
            if err:
                return err
        parts: list[str] = []
        for device in lights[:10]:
            try:
                values, _backend = await self._get_status(device)
                state = _normalize_state(values, device)
            except Exception as exc:  # noqa: BLE001
                parts.append(f"{device.get('name')}: sin respuesta ({exc})")
                continue
            if state.get("power") is None:
                parts.append(f"{device.get('name')}: estado desconocido")
                continue
            if not state.get("power"):
                parts.append(f"{device.get('name')}: apagada")
                continue
            detail_parts = ["encendida"]
            if state.get("brightness") is not None:
                detail_parts.append(f"brillo {state['brightness']}%")
            if state.get("temp") is not None:
                detail_parts.append(f"temperatura {state['temp']}%")
            parts.append(f"{device.get('name')}: " + ", ".join(detail_parts))
        return "; ".join(parts) + "."

    def _listar_dispositivos(self) -> str:
        devices = self._load_devices()
        if not devices:
            return "No hay dispositivos configurados. Sincroniza tus dispositivos en Integraciones."
        lights = [str(d.get("name")) for d in devices if d.get("kind") == "light"]
        plugs = [str(d.get("name")) for d in devices if d.get("kind") in ("plug", "switch")]
        other = [str(d.get("name")) for d in devices if d.get("kind") not in ("light", "plug", "switch")]
        parts: list[str] = []
        if lights:
            parts.append("Luces: " + ", ".join(lights))
        if plugs:
            parts.append("Enchufes: " + ", ".join(plugs))
        if other:
            parts.append("Otros: " + ", ".join(other))
        return ". ".join(parts) + "."

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if not self.configurado():
            return (
                "Los dispositivos Tuya/Steren no están configurados. Abre Integraciones, guarda tus "
                "credenciales y pulsa Conectar."
            )
        try:
            if tool == "listar_dispositivos":
                return self._listar_dispositivos()
            if tool == "controlar_luz":
                return await self._controlar_luz(args)
            if tool == "controlar_enchufe":
                return await self._controlar_enchufe(args)
            if tool == "estado_luces":
                return await self._estado_luces(str(args.get("dispositivo") or "").strip())
            return f"Herramienta desconocida en Tuya: {tool}"
        except (TuyaLocalError, TuyaCloudError) as exc:
            return str(exc)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Error ejecutando tool Tuya '%s'", tool)
            return f"No se pudo completar la acción en Tuya: {exc}"

    # ------------------------------------------------------------------ atajos deterministas
    def fast_intent(self, text: str):
        if not self.configurado():
            return None
        low = text.strip().lower().rstrip("?.! ")
        low = re.sub(r"^(?:oye\s+sora|hey\s+sora|sora)[\s,]+", "", low)
        match = re.fullmatch(r"(apaga|apagar|enciende|encender|prende|prender)\s+(.+)$", low)
        if not match:
            return None
        verb = match.group(1)
        target = re.sub(r"^(?:el|la|los|las|mi|mis)\s+", "", match.group(2).strip()).strip()
        if not target:
            return None
        accion = "apagar" if verb in ("apaga", "apagar") else "encender"
        if target in (
            "luces",
            "luz",
            "todas las luces",
            "todos los focos",
            "focos",
            "las luces",
            "los focos",
        ):
            return ("controlar_luz", {"dispositivo": "todas", "accion": accion}, "asentir")
        devices = self._load_devices()
        matched = [
            d
            for d in devices
            if str(d.get("name") or "").strip().lower() == target
            or str(d.get("id") or "").lower() == target
        ]
        if not matched:
            matched = [d for d in devices if target in str(d.get("name") or "").strip().lower()]
        if len(matched) == 1:
            device = matched[0]
            tool = "controlar_luz" if device.get("kind") == "light" else "controlar_enchufe"
            return (tool, {"dispositivo": str(device.get("name")), "accion": accion}, "asentir")
        if len(matched) > 1 and all(d.get("kind") == "light" for d in matched):
            return ("controlar_luz", {"dispositivo": "todas", "accion": accion}, "asentir")
        return None
