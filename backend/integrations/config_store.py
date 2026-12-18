"""Configuración no sensible de integraciones (backend/config/integrations.json) con lectura en caliente."""

from __future__ import annotations

import copy
import json
import logging
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_INTEGRATIONS_CONFIG: dict[str, Any] = {"schema_version": 1, "integraciones": {}}


def default_config_path() -> Path:
    return Path(__file__).resolve().parent.parent / "config" / "integrations.json"


class IntegrationConfigStore:
    """Persiste habilitado/ajustes por integración sin congelar la configuración al importar."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = Path(path) if path else default_config_path()

    def load(self) -> dict[str, Any]:
        if not self.path.is_file():
            return copy.deepcopy(DEFAULT_INTEGRATIONS_CONFIG)
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Error leyendo %s (%s); usando configuración por defecto.", self.path, exc)
            return copy.deepcopy(DEFAULT_INTEGRATIONS_CONFIG)
        if not isinstance(raw, dict):
            return copy.deepcopy(DEFAULT_INTEGRATIONS_CONFIG)
        if not isinstance(raw.get("integraciones"), dict):
            raw["integraciones"] = {}
        raw.setdefault("schema_version", 1)
        return raw

    def save(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def ensure_exists(self) -> None:
        if not self.path.is_file():
            self.save(copy.deepcopy(DEFAULT_INTEGRATIONS_CONFIG))

    def get(self, integration_id: str) -> dict[str, Any]:
        data = self.load()
        entry = data.get("integraciones", {}).get(str(integration_id))
        if not isinstance(entry, dict):
            entry = {}
        return {
            "habilitado": bool(entry.get("habilitado", True)),
            "ajustes": entry.get("ajustes") if isinstance(entry.get("ajustes"), dict) else {},
        }

    def is_enabled(self, integration_id: str) -> bool:
        return bool(self.get(integration_id)["habilitado"])

    def set(
        self,
        integration_id: str,
        *,
        habilitado: bool | None = None,
        ajustes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        data = self.load()
        integraciones = data.setdefault("integraciones", {})
        entry = integraciones.get(str(integration_id))
        if not isinstance(entry, dict):
            entry = {}
        if habilitado is not None:
            entry["habilitado"] = bool(habilitado)
        if ajustes is not None:
            merged = entry.get("ajustes") if isinstance(entry.get("ajustes"), dict) else {}
            merged = dict(merged)
            merged.update(ajustes)
            entry["ajustes"] = merged
        integraciones[str(integration_id)] = entry
        self.save(data)
        return self.get(integration_id)
