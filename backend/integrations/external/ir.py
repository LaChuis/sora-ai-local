"""Control IR/RF con Broadlink: descubrimiento local, aprendizaje y envío de códigos."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
from typing import Any

from integrations.base import ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

_DOMAIN = ("external_control",)
_SECRET_DEVICE = "broadlink:dispositivo"
_SECRET_CONTROLS = "broadlink:controles"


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


class BroadlinkIrIntegration:
    id = "broadlink"
    nombre = "Controles IR/RF (Broadlink)"
    dominios = _DOMAIN
    requiere_internet = False

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        module: Any = None,
        discover_timeout: float = 3.0,
        learn_timeout: float = 15.0,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._broadlink = module
        self._discover_timeout = float(discover_timeout)
        self._learn_timeout = float(learn_timeout)

    # ------------------------------------------------------------------ módulo / persistencia
    def _broadlink_module(self) -> Any:
        if self._broadlink is None:
            try:
                import broadlink  # type: ignore

                self._broadlink = broadlink
            except Exception as exc:  # noqa: BLE001
                raise RuntimeError("Falta la dependencia 'broadlink' (pip install broadlink).") from exc
        return self._broadlink

    def _ajustes(self) -> dict[str, Any]:
        return self._config.get(self.id).get("ajustes") or {}

    def _device_info(self) -> dict[str, Any]:
        raw = self._secrets.get(_SECRET_DEVICE)
        if raw:
            try:
                data = json.loads(raw)
                if isinstance(data, dict):
                    return data
            except ValueError:
                pass
        ip = str(self._ajustes().get("ip") or "").strip()
        return {"ip": ip} if ip else {}

    def _save_device(self, info: dict[str, Any]) -> None:
        self._secrets.set(_SECRET_DEVICE, json.dumps(info, ensure_ascii=False))

    def _load_controls(self) -> dict[str, dict[str, str]]:
        raw = self._secrets.get(_SECRET_CONTROLS)
        if not raw:
            return {}
        try:
            data = json.loads(raw)
        except ValueError:
            return {}
        if not isinstance(data, dict):
            return {}
        out: dict[str, dict[str, str]] = {}
        for device, buttons in data.items():
            if isinstance(buttons, dict):
                out[str(device)] = {str(k): str(v) for k, v in buttons.items() if v}
        return out

    def _save_controls(self, controls: dict[str, dict[str, str]]) -> None:
        self._secrets.set(_SECRET_CONTROLS, json.dumps(controls, ensure_ascii=False))

    # ------------------------------------------------------------------ contrato Integration
    def configurado(self) -> bool:
        return bool(str(self._device_info().get("ip") or "").strip())

    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(
                name="controlar_ir",
                schema=_schema(
                    "controlar_ir",
                    "Envía un botón infrarrojo aprendido (por ejemplo 'tv' / 'power') mediante un Broadlink.",
                    properties={
                        "dispositivo": {"type": "string", "description": "Nombre del control (ej. 'tv')."},
                        "boton": {"type": "string", "description": "Nombre del botón (ej. 'power', 'vol_mas')."},
                    },
                    required=["dispositivo", "boton"],
                ),
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=10.0,
            ),
            ToolSpec(
                name="aprender_ir",
                schema=_schema(
                    "aprender_ir",
                    (
                        "Aprende un botón de control remoto infrarrojo: se queda escuchando hasta que el usuario "
                        "apunta el control hacia el Broadlink y pulsa el botón."
                    ),
                    properties={
                        "dispositivo": {"type": "string", "description": "Nombre del control (ej. 'tv')."},
                        "boton": {"type": "string", "description": "Nombre del botón (ej. 'power')."},
                    },
                    required=["dispositivo", "boton"],
                ),
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=20.0,
            ),
            ToolSpec(
                name="listar_controles_ir",
                schema=_schema(
                    "listar_controles_ir",
                    "Lista los controles IR/RF aprendidos y sus botones disponibles.",
                ),
                policy=ToolPolicy.READ,
                timeout=5.0,
            ),
        ]

    def tool_hints(self) -> tuple[str, ...]:
        return (
            "infrarrojo",
            "infrarroja",
            "control remoto",
            "broadlink",
            "televisión",
            "television",
            "tele",
            "aire acondicionado",
        )

    def estado(self) -> dict[str, Any]:
        info = self._device_info()
        controls = self._load_controls()
        total = sum(len(v) for v in controls.values())
        ayuda = (
            "Pulsa Conectar para descubrir tu Broadlink en la red local. Después pide a Sora aprender un "
            "botón (aprender_ir) apuntando el control remoto al Broadlink."
        )
        if info.get("ip"):
            ayuda += (
                f" Dispositivo en {info['ip']} ({info.get('nombre') or 'Broadlink'}). "
                f"{total} botones aprendidos."
            )
        return {
            "conectado": self.configurado(),
            "detalles": {
                "ayuda": ayuda,
                "campos_config": [
                    {"clave": "ip", "etiqueta": "IP de Broadlink (opcional)", "tipo": "text"},
                ],
                "valores": {"ip": str(self._ajustes().get("ip") or info.get("ip") or "")},
                "controles": {dev: sorted(buttons.keys()) for dev, buttons in controls.items()},
            },
        }

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        return None

    # ------------------------------------------------------------------ conexión
    @staticmethod
    def _device_ip(device: Any) -> str:
        host = getattr(device, "host", None)
        if isinstance(host, (tuple, list)) and host:
            return str(host[0] or "").strip()
        if isinstance(host, str):
            return host.strip()
        return ""

    def _connect_sync(self, ip: str) -> Any:
        module = self._broadlink_module()
        device = module.hello(ip, timeout=5)
        if device is None:
            raise RuntimeError("No se pudo crear el dispositivo Broadlink.")
        try:
            device.auth()
        except Exception:  # noqa: BLE001
            pass
        return device

    def _discover_sync(self) -> list[Any]:
        module = self._broadlink_module()
        try:
            found = module.discover(timeout=self._discover_timeout)
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"Error descubriendo dispositivos Broadlink: {exc}") from exc
        return list(found or [])

    async def start_auth(self) -> dict[str, Any]:
        configured_ip = str(self._ajustes().get("ip") or "").strip()
        try:
            if configured_ip:
                try:
                    device = await asyncio.to_thread(self._connect_sync, configured_ip)
                except Exception as exc:  # noqa: BLE001
                    return {"ok": False, "error": f"No se pudo conectar con Broadlink en {configured_ip}: {exc}"}
                name = str(getattr(device, "model", "") or getattr(device, "name", "") or "Broadlink")
                self._save_device(
                    {"ip": configured_ip, "nombre": name, "devtype": getattr(device, "devtype", None)}
                )
                return {"ok": True, "mensaje": f"Broadlink listo en {configured_ip} ({name})."}
            devices = await asyncio.to_thread(self._discover_sync)
        except RuntimeError as exc:
            return {"ok": False, "error": str(exc)}
        if not devices:
            return {
                "ok": False,
                "error": (
                    "No se encontró ningún Broadlink en la red local. Verifica que esté conectado a la misma "
                    "red Wi-Fi o escribe su IP manualmente."
                ),
            }
        device = devices[0]
        ip = self._device_ip(device)
        if not ip:
            return {"ok": False, "error": "Se detectó un Broadlink pero sin dirección IP válida."}
        name = str(getattr(device, "model", "") or getattr(device, "name", "") or "Broadlink")
        self._save_device({"ip": ip, "nombre": name, "devtype": getattr(device, "devtype", None)})
        return {
            "ok": True,
            "mensaje": f"Broadlink detectado en {ip} ({name}). Ya puedes aprender controles IR.",
        }

    async def test(self) -> dict[str, Any]:
        ip = str(self._device_info().get("ip") or "").strip()
        if not ip:
            return {"ok": False, "mensaje": "Sin Broadlink configurado; pulsa Conectar."}
        try:
            device = await asyncio.to_thread(self._connect_sync, ip)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"No se pudo conectar con Broadlink: {exc}"}
        name = str(getattr(device, "model", "") or "Broadlink")
        return {"ok": True, "mensaje": f"Broadlink en {ip} responde ({name})."}

    # ------------------------------------------------------------------ aprendizaje / envío
    def _learn_sync(self, ip: str, timeout: float) -> bytes | None:
        device = self._connect_sync(ip)
        device.enter_learning()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            time.sleep(0.4)
            try:
                data = device.check_data()
            except Exception:  # noqa: BLE001
                continue
            if data:
                return bytes(data)
        return None

    def _send_sync(self, ip: str, code: bytes) -> None:
        device = self._connect_sync(ip)
        sender = getattr(device, "send_data", None) or getattr(device, "send_command", None)
        if sender is None:
            raise RuntimeError("El dispositivo Broadlink no soporta envío de códigos.")
        sender(code)

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if tool == "listar_controles_ir":
            controls = self._load_controls()
            if not controls:
                return "No hay controles IR aprendidos todavía."
            parts = [
                f"{device}: {', '.join(sorted(buttons.keys()))}"
                for device, buttons in sorted(controls.items())
                if buttons
            ]
            return "Controles IR disponibles: " + "; ".join(parts) + "."
        if tool not in ("controlar_ir", "aprender_ir"):
            return f"Herramienta desconocida en controles IR: {tool}"
        ip = str(self._device_info().get("ip") or "").strip()
        if not ip:
            return "No hay un Broadlink configurado. Abre Integraciones y pulsa Conectar para detectarlo."
        dispositivo = str(args.get("dispositivo") or "").strip().lower()
        boton = str(args.get("boton") or "").strip().lower()
        if not dispositivo or not boton:
            return "Indica el dispositivo y el botón del control, por ejemplo 'tv' y 'power'."
        if tool == "aprender_ir":
            try:
                data = await asyncio.to_thread(self._learn_sync, ip, self._learn_timeout)
            except Exception as exc:  # noqa: BLE001
                return f"No se pudo aprender el control IR: {exc}"
            if not data:
                return (
                    f"No se recibió ningún código IR para '{dispositivo}/{boton}'. "
                    "Acerca el control al Broadlink e intenta de nuevo."
                )
            controls = self._load_controls()
            controls.setdefault(dispositivo, {})[boton] = base64.b64encode(data).decode("ascii")
            self._save_controls(controls)
            return f"Código IR aprendido para {dispositivo}/{boton}."
        controls = self._load_controls()
        code_b64 = (controls.get(dispositivo) or {}).get(boton)
        if not code_b64:
            available = ", ".join(sorted((controls.get(dispositivo) or {}).keys())) or "ninguno"
            return (
                f"No tengo aprendido el botón '{boton}' de '{dispositivo}'. "
                f"Botones disponibles: {available}."
            )
        try:
            data = base64.b64decode(code_b64)
            await asyncio.to_thread(self._send_sync, ip, data)
        except Exception as exc:  # noqa: BLE001
            return f"No se pudo enviar el código IR: {exc}"
        return f"Enviado {dispositivo}/{boton}."
