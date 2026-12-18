"""Control local LAN de dispositivos Tuya mediante tinytuya (importación perezosa)."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

logger = logging.getLogger(__name__)


class TuyaLocalError(RuntimeError):
    """Error del transporte local Tuya."""


class TinytuyaLocal:
    """Adaptador local: usa tinytuya y ejecuta las llamadas bloqueantes en hilos."""

    def __init__(self, module: Any = None, timeout: float = 3.0) -> None:
        self._module = module
        self._timeout = float(timeout)

    def _load(self) -> Any:
        if self._module is None:
            try:
                import tinytuya  # type: ignore

                self._module = tinytuya
            except Exception as exc:  # noqa: BLE001
                raise TuyaLocalError(
                    "Falta la dependencia 'tinytuya' para control local (pip install tinytuya)."
                ) from exc
        return self._module

    def available(self) -> bool:
        try:
            self._load()
            return True
        except TuyaLocalError:
            return False

    def _device(self, device: dict[str, Any]) -> Any:
        tinytuya = self._load()
        dev_id = str(device.get("id") or "")
        ip = str(device.get("ip") or device.get("address") or "")
        key = str(device.get("local_key") or "")
        if not (dev_id and ip and key):
            raise TuyaLocalError("El dispositivo no tiene IP o local_key para control local.")
        try:
            version = float(device.get("version") or 3.3)
        except (TypeError, ValueError):
            version = 3.3
        return tinytuya.Device(
            dev_id,
            ip,
            key,
            version=version,
            connection_timeout=self._timeout,
        )

    def _status_sync(self, device: dict[str, Any]) -> dict[str, Any]:
        dev = self._device(device)
        try:
            data = dev.status()
        finally:
            try:
                dev.close()
            except Exception:  # noqa: BLE001
                pass
        if not isinstance(data, dict) or "dps" not in data or "Error" in data or "Err" in data:
            err = ""
            if isinstance(data, dict):
                err = str(data.get("Error") or data.get("Err") or "")
            raise TuyaLocalError(
                f"El dispositivo no respondió en la red local ({err or 'sin respuesta'})."
            )
        return {str(k): v for k, v in (data.get("dps") or {}).items()}

    async def status(self, device: dict[str, Any]) -> dict[str, Any]:
        return await asyncio.to_thread(self._status_sync, device)

    def _set_dps_sync(self, device: dict[str, Any], dps: dict[str, Any]) -> None:
        dev = self._device(device)
        payload = {str(k): v for k, v in dps.items()}
        try:
            if len(payload) == 1:
                key = next(iter(payload))
                result = dev.set_value(key, payload[key])
            else:
                result = dev.set_multiple_values(payload)
        finally:
            try:
                dev.close()
            except Exception:  # noqa: BLE001
                pass
        if isinstance(result, dict) and ("Error" in result or "Err" in result):
            err = result.get("Error") or result.get("Err")
            raise TuyaLocalError(f"El dispositivo rechazó el comando local ({err}).")

    async def set_dps(self, device: dict[str, Any], dps: dict[str, Any]) -> None:
        await asyncio.to_thread(self._set_dps_sync, device, dps)

    def _scan_sync(self, maxretry: int = 2) -> dict[str, dict[str, Any]]:
        tinytuya = self._load()
        try:
            found = tinytuya.deviceScan(False, maxretry=maxretry, color=False, poll=False)
        except Exception as exc:  # noqa: BLE001
            raise TuyaLocalError(f"Error explorando la red local: {exc}") from exc
        return found if isinstance(found, dict) else {}

    async def scan(self, maxretry: int = 2) -> dict[str, dict[str, Any]]:
        return await asyncio.to_thread(self._scan_sync, maxretry)
