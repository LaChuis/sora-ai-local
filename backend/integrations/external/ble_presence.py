"""Presencia por Bluetooth BLE (beacons o teléfonos) mediante bleak."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from integrations.base import IntegrationEvent, ToolPolicy, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

_DOMAIN = ("external_control",)


async def _bleak_scan(timeout: float) -> list[dict[str, Any]]:
    try:
        from bleak import BleakScanner  # type: ignore
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError("Falta la dependencia 'bleak' (pip install bleak).") from exc
    devices = await BleakScanner.discover(timeout=timeout)
    out: list[dict[str, Any]] = []
    for device in devices or []:
        out.append(
            {
                "address": str(getattr(device, "address", "") or ""),
                "name": str(getattr(device, "name", "") or ""),
            }
        )
    return out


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


class BlePresenceIntegration:
    id = "ble"
    nombre = "Presencia Bluetooth (BLE)"
    dominios = _DOMAIN
    requiere_internet = False

    def __init__(
        self,
        *,
        config: IntegrationConfigStore,
        secrets: SecretStore,
        scanner: Any = None,
        poll_seconds: float = 30.0,
        scan_timeout: float = 5.0,
    ) -> None:
        self._config = config
        self._secrets = secrets
        self._scanner = scanner or _bleak_scan
        self._poll_seconds = float(poll_seconds)
        self._scan_timeout = float(scan_timeout)
        self._emit = None
        self._monitor_task: asyncio.Task[None] | None = None
        self._last_present: set[str] | None = None

    # ------------------------------------------------------------------ configuración
    def _ajustes(self) -> dict[str, Any]:
        return self._config.get(self.id).get("ajustes") or {}

    def _targets(self) -> list[str]:
        raw = self._ajustes().get("dispositivos")
        if isinstance(raw, list):
            items = [str(x).strip() for x in raw]
        else:
            items = [x.strip() for x in str(raw or "").split(",")]
        return [x for x in items if x]

    def configurado(self) -> bool:
        return bool(self._targets())

    # ------------------------------------------------------------------ contrato Integration
    def tools(self) -> list[ToolSpec]:
        return [
            ToolSpec(
                name="estado_presencia",
                schema=_schema(
                    "estado_presencia",
                    "Consulta si los dispositivos Bluetooth configurados están presentes (cerca de la PC).",
                ),
                policy=ToolPolicy.READ,
                timeout=10.0,
            )
        ]

    def tool_hints(self) -> tuple[str, ...]:
        return ("bluetooth", "presencia", "presente", "cerca de la pc", "beacon")

    def estado(self) -> dict[str, Any]:
        targets = self._targets()
        present = self._last_present
        resumen = ""
        if targets:
            known = "sin escanear" if present is None else f"{len(present & set(targets))} presentes"
            resumen = f" {len(targets)} dispositivos configurados ({known})."
        return {
            "conectado": self.configurado(),
            "detalles": {
                "ayuda": (
                    "Escribe direcciones MAC o nombres separados por comas (ej. AA:BB:CC:DD:EE:FF, MiBanda). "
                    "Sora escanea Bluetooth periódicamente y emite eventos de presencia al panel." + resumen
                ),
                "campos_config": [
                    {
                        "clave": "dispositivos",
                        "etiqueta": "Dispositivos BLE (MAC o nombre, separados por comas)",
                        "tipo": "text",
                    }
                ],
                "valores": {"dispositivos": ", ".join(targets)},
                "dispositivos": targets,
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

    # ------------------------------------------------------------------ escaneo
    @staticmethod
    def _match(target: str, device: dict[str, Any]) -> bool:
        wanted = target.strip().lower()
        address = str(device.get("address") or "").strip().lower()
        name = str(device.get("name") or "").strip().lower()
        if not wanted:
            return False
        if wanted == address or wanted == name:
            return True
        return len(wanted) >= 3 and wanted in name

    async def _monitor_loop(self) -> None:
        while True:
            try:
                if self.configurado():
                    await self._poll_presence()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.debug("Monitor BLE sin cambios: %s", exc)
            await asyncio.sleep(self._poll_seconds)

    async def _poll_presence(self) -> None:
        targets = self._targets()
        found = await self._scanner(self._scan_timeout)
        found_devices = [d for d in (found or []) if isinstance(d, dict)]
        matched: set[str] = set()
        for target in targets:
            if any(self._match(target, device) for device in found_devices):
                matched.add(target)
        if self._last_present is None:
            self._last_present = matched
            return
        entered = matched - self._last_present
        exited = self._last_present - matched
        self._last_present = matched
        if self._emit is None:
            return
        for target in sorted(entered):
            await self._emit(
                IntegrationEvent(
                    origen=self.id,
                    tipo="presencia",
                    datos={"dispositivo": target, "presente": True},
                )
            )
        for target in sorted(exited):
            await self._emit(
                IntegrationEvent(
                    origen=self.id,
                    tipo="presencia",
                    datos={"dispositivo": target, "presente": False},
                )
            )

    async def test(self) -> dict[str, Any]:
        if not self.configurado():
            return {"ok": False, "mensaje": "Sin dispositivos BLE configurados."}
        try:
            await self._poll_presence()
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"Escaneo BLE falló: {exc}"}
        present = self._last_present or set()
        return {
            "ok": True,
            "mensaje": f"Escaneo BLE correcto. Presentes: {len(present)} de {len(self._targets())}.",
        }

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if tool != "estado_presencia":
            return f"Herramienta desconocida en presencia BLE: {tool}"
        targets = self._targets()
        if not targets:
            return "No hay dispositivos BLE configurados."
        try:
            await self._poll_presence()
        except Exception as exc:  # noqa: BLE001
            return f"No se pudo escanear Bluetooth: {exc}"
        present = self._last_present or set()
        parts = [f"{target}: {'presente' if target in present else 'ausente'}" for target in targets]
        return "Presencia BLE: " + "; ".join(parts) + "."
