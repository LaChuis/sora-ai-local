"""Controles externos: infrarrojos Broadlink, puente serial y presencia Bluetooth BLE."""

from integrations.external.ble_presence import BlePresenceIntegration
from integrations.external.ir import BroadlinkIrIntegration
from integrations.external.serial_bridge import SerialBridgeIntegration

__all__ = ["BlePresenceIntegration", "BroadlinkIrIntegration", "SerialBridgeIntegration"]
