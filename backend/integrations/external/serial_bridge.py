"""Puente serial (Arduino/ESP32): líneas JSON con lista blanca de comandos."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from integrations.base import ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

_DOMAIN = ("external_control",)
_SECRET_PORT = "serial:puerto"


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


class SerialBridgeIntegration:
    id = "serial"
    nombre = "Puente serial (Arduino/ESP32)"
    dominios = _DOMAIN
    requiere_internet = False

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        serial_module: Any = None,
        timeout: float = 1.5,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._serial = serial_module
        self._timeout = float(timeout)

    # ------------------------------------------------------------------ módulo / ajustes
    def _serial_module(self) -> Any:
        if self._serial is None:
            try:
                import serial  # type: ignore

                self._serial = serial
            except Exception as exc:  # noqa: BLE001
                raise RuntimeError("Falta la dependencia 'pyserial' (pip install pyserial).") from exc
        return self._serial

    def _ajustes(self) -> dict[str, Any]:
        return self._config.get(self.id).get("ajustes") or {}

    def _puerto(self) -> str:
        return str(self._ajustes().get("puerto") or self._secrets.get(_SECRET_PORT) or "").strip()

    def _baudios(self) -> int:
        try:
            return max(300, int(float(str(self._ajustes().get("baudios") or 115200).strip())))
        except (TypeError, ValueError):
            return 115200

    def _comandos(self) -> list[str]:
        raw = self._ajustes().get("comandos")
        if isinstance(raw, list):
            items = [str(x).strip().lower() for x in raw]
        else:
            items = [x.strip().lower() for x in str(raw or "").split(",")]
        return [x for x in items if x]

    # ------------------------------------------------------------------ contrato Integration
    def configurado(self) -> bool:
        return bool(self._puerto() and self._comandos())

    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(
                name="enviar_comando_serial",
                schema=_schema(
                    "enviar_comando_serial",
                    (
                        "Envía un comando permitido a un dispositivo por puerto serial (Arduino/ESP32). "
                        "Se escribe una línea JSON con cmd y arg."
                    ),
                    properties={
                        "comando": {"type": "string", "description": "Comando de la lista blanca (ej. 'led_on')."},
                        "valor": {
                            "type": "string",
                            "description": "Valor opcional para el comando (número o texto).",
                        },
                    },
                    required=["comando"],
                ),
                policy=ToolPolicy.WRITE,
                timeout=8.0,
            )
        ]

    def tool_hints(self) -> tuple[str, ...]:
        return ("serial", "arduino", "esp32", "microcontrolador", "puerto serial")

    def estado(self) -> dict[str, Any]:
        return {
            "conectado": self.configurado(),
            "detalles": {
                "ayuda": (
                    "Conecta tu Arduino/ESP32 por USB y pulsa Conectar para detectar el puerto. "
                    "Escribe los comandos permitidos separados por comas (lista blanca); Sora solo podrá "
                    "enviar esos comandos. Protocolo: una línea JSON {\"cmd\": \"...\", \"arg\": ...}."
                ),
                "campos_config": [
                    {"clave": "puerto", "etiqueta": "Puerto (ej. COM3)", "tipo": "text"},
                    {"clave": "baudios", "etiqueta": "Baudios", "tipo": "text"},
                    {
                        "clave": "comandos",
                        "etiqueta": "Comandos permitidos (separados por comas)",
                        "tipo": "text",
                    },
                ],
                "valores": {
                    "puerto": self._puerto(),
                    "baudios": str(self._baudios()),
                    "comandos": ", ".join(self._comandos()),
                },
            },
        }

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        return None

    # ------------------------------------------------------------------ puertos
    def _list_ports_sync(self) -> list[str]:
        module = self._serial_module()
        tools_obj = getattr(module, "tools", None)
        list_ports = getattr(tools_obj, "list_ports", None)
        if list_ports is None:
            try:
                from serial.tools import list_ports as _lp  # type: ignore

                list_ports = _lp
            except Exception:  # noqa: BLE001
                return []
        try:
            ports = list_ports.comports()
        except Exception:  # noqa: BLE001
            return []
        names: list[str] = []
        for port in ports or []:
            dev = getattr(port, "device", None) or port
            text = str(dev).strip()
            if text:
                names.append(text)
        return names

    async def start_auth(self) -> dict[str, Any]:
        configured = str(self._ajustes().get("puerto") or "").strip()
        try:
            ports = await asyncio.to_thread(self._list_ports_sync)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"No se pudieron listar los puertos seriales: {exc}"}
        if configured:
            self._secrets.set(_SECRET_PORT, configured)
            detected = ", ".join(ports) or "ninguno"
            return {
                "ok": True,
                "mensaje": f"Puerto serial {configured} guardado. Puertos detectados: {detected}.",
            }
        if len(ports) == 1:
            self._secrets.set(_SECRET_PORT, ports[0])
            return {"ok": True, "mensaje": f"Puerto serial {ports[0]} detectado y guardado."}
        if not ports:
            return {
                "ok": False,
                "error": (
                    "No se detectaron puertos seriales. Conecta tu Arduino/ESP32 por USB o escribe el puerto "
                    "manualmente en el campo Puerto."
                ),
            }
        return {
            "ok": False,
            "error": (
                f"Hay varios puertos seriales ({', '.join(ports)}). Escribe cuál usar en el campo Puerto "
                "y guarda la configuración."
            ),
        }

    async def test(self) -> dict[str, Any]:
        port = self._puerto()
        if not port:
            return {"ok": False, "mensaje": "Sin puerto serial configurado; pulsa Conectar."}
        try:
            module = self._serial_module()

            def _probe() -> None:
                conn = module.Serial(port=port, baudrate=self._baudios(), timeout=0.4)
                try:
                    close = getattr(conn, "close", None)
                    if callable(close):
                        close()
                except Exception:  # noqa: BLE001
                    pass

            await asyncio.to_thread(_probe)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"No se pudo abrir {port}: {exc}"}
        return {"ok": True, "mensaje": f"Puerto serial {port} accesible."}

    # ------------------------------------------------------------------ envío
    def _send_sync(self, port: str, baudios: int, line: str) -> str:
        module = self._serial_module()
        conn = module.Serial(port=port, baudrate=baudios, timeout=self._timeout)
        try:
            conn.write((line + "\n").encode("utf-8"))
            try:
                conn.flush()
            except Exception:  # noqa: BLE001
                pass
            response = ""
            try:
                raw = conn.readline()
                if isinstance(raw, bytes):
                    response = raw.decode("utf-8", errors="replace").strip()
                elif isinstance(raw, str):
                    response = raw.strip()
            except Exception:  # noqa: BLE001
                response = ""
            return response
        finally:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if tool != "enviar_comando_serial":
            return f"Herramienta desconocida en puente serial: {tool}"
        port = self._puerto()
        permitidos = self._comandos()
        if not port or not permitidos:
            return (
                "El puente serial no está configurado. Define el puerto y la lista de comandos permitidos "
                "en Integraciones."
            )
        comando = str(args.get("comando") or "").strip().lower()
        if not comando:
            return "Indica el comando serial a enviar."
        if comando not in permitidos:
            return f"El comando '{comando}' no está en la lista permitida ({', '.join(permitidos)})."
        payload: dict[str, Any] = {"cmd": comando}
        valor = args.get("valor")
        if valor is not None and str(valor).strip() != "":
            payload["arg"] = valor
        line = json.dumps(payload, ensure_ascii=False)
        try:
            response = await asyncio.to_thread(self._send_sync, port, self._baudios(), line)
        except Exception as exc:  # noqa: BLE001
            return f"No se pudo enviar el comando por {port}: {exc}"
        base = f"Comando '{comando}' enviado a {port}"
        if response:
            return f"{base}. Respuesta: {response[:200]}"
        return f"{base}."
