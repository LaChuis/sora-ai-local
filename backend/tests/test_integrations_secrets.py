"""Pruebas del almacén de secretos cifrado con DPAPI."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from integrations.secrets import SecretStore, _dpapi_available


@unittest.skipUnless(_dpapi_available(), "DPAPI no disponible en este sistema")
class TestSecretStore(unittest.TestCase):
    def test_roundtrip_no_plaintext_and_delete_prefix(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = SecretStore(Path(tmp) / "secrets.json")
            store.set("fake:token", "valor-super-secreto")
            self.assertTrue(store.has("fake:token"))
            self.assertEqual(store.get("fake:token"), "valor-super-secreto")
            self.assertIn("fake:token", store.list_keys())

            raw = store.path.read_text(encoding="utf-8")
            self.assertNotIn("valor-super-secreto", raw)
            payload = json.loads(raw)
            self.assertEqual(payload["version"], 1)
            self.assertNotEqual(payload["items"]["fake:token"], "valor-super-secreto")

            store.set("fake:otro", "segundo")
            store.set("otra:token", "tercero")
            removed = store.delete_prefix("fake:")
            self.assertEqual(removed, 2)
            self.assertIsNone(store.get("fake:token"))
            self.assertEqual(store.get("otra:token"), "tercero")
            self.assertTrue(store.delete("otra:token"))
            self.assertFalse(store.delete("otra:token"))

    def test_corrupt_secret_returns_none(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = SecretStore(Path(tmp) / "secrets.json")
            store.path.parent.mkdir(parents=True, exist_ok=True)
            store.path.write_text(json.dumps({"version": 1, "items": {"roto": "no-es-base64"}}), encoding="utf-8")
            self.assertIsNone(store.get("roto"))
            self.assertTrue(store.has("roto"))


if __name__ == "__main__":
    unittest.main()
