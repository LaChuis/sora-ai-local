"""Almacén de credenciales de integraciones cifrado con DPAPI (Windows)."""

from __future__ import annotations

import base64
import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)


class SecretStoreError(RuntimeError):
    """Error del almacén de credenciales."""


def default_secret_path() -> Path:
    return Path(__file__).resolve().parent.parent / "memory" / "integrations" / "secrets.json"


def _dpapi_available() -> bool:
    try:
        import win32crypt  # noqa: F401

        return True
    except Exception:
        return False


class SecretStore:
    """Guarda secretos cifrados por usuario con DPAPI. Nunca escribe texto plano."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = Path(path) if path else default_secret_path()

    def available(self) -> bool:
        return _dpapi_available()

    def _load(self) -> dict[str, str]:
        if not self.path.is_file():
            return {}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("No se pudo leer almacén de secretos: %s", exc)
            return {}
        items = raw.get("items") if isinstance(raw, dict) else None
        if not isinstance(items, dict):
            return {}
        return {str(k): str(v) for k, v in items.items()}

    def _save(self, items: dict[str, str]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "items": items}
        self.path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        try:
            self.path.chmod(0o600)
        except OSError:
            pass

    @staticmethod
    def _protect(plaintext: str) -> str:
        try:
            import win32crypt
        except Exception as exc:  # noqa: BLE001
            raise SecretStoreError("Almacén seguro no disponible (falta pywin32/DPAPI).") from exc
        blob = win32crypt.CryptProtectData(
            plaintext.encode("utf-8"),
            "sora-integrations",
            None,
            None,
            None,
            0,
        )
        return base64.b64encode(blob).decode("ascii")

    @staticmethod
    def _unprotect(token: str) -> str:
        try:
            import win32crypt
        except Exception as exc:  # noqa: BLE001
            raise SecretStoreError("Almacén seguro no disponible (falta pywin32/DPAPI).") from exc
        blob = base64.b64decode(token.encode("ascii"))
        _description, data = win32crypt.CryptUnprotectData(blob, None, None, None, 0)
        return data.decode("utf-8")

    def set(self, name: str, value: str) -> None:
        items = self._load()
        items[str(name)] = self._protect(str(value))
        self._save(items)

    def get(self, name: str) -> str | None:
        items = self._load()
        token = items.get(str(name))
        if not token:
            return None
        try:
            return self._unprotect(token)
        except Exception as exc:  # noqa: BLE001
            logger.warning("No se pudo descifrar el secreto '%s': %s", name, exc)
            return None

    def delete(self, name: str) -> bool:
        items = self._load()
        if str(name) not in items:
            return False
        items.pop(str(name), None)
        self._save(items)
        return True

    def delete_prefix(self, prefix: str) -> int:
        items = self._load()
        keys = [k for k in items if k.startswith(prefix)]
        for key in keys:
            items.pop(key, None)
        if keys:
            self._save(items)
        return len(keys)

    def list_keys(self) -> list[str]:
        return sorted(self._load().keys())

    def has(self, name: str) -> bool:
        return str(name) in self._load()
