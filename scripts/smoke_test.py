r"""Smoke test de Sora AI Local: comprueba el entorno mínimo para arrancar.

Uso:
    .\.venv\Scripts\python.exe scripts\smoke_test.py
    .\.venv\Scripts\python.exe scripts\smoke_test.py --json

No arranca el avatar ni el backend: solo valida configuración, Ollama,
modelos, memoria SQLite, WebSocket, voz Piper y la instalación de Electron.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@dataclass
class Check:
    name: str
    status: str  # "ok", "warn", "fail"
    detail: str


def _ollama_tags(base_url: str) -> tuple[bool, set[str], str]:
    url = f"{base_url.rstrip('/')}/api/tags"
    try:
        with urllib.request.urlopen(url, timeout=3) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        return False, set(), f"No se pudo consultar {url}: {exc}"

    installed = {
        str(item.get("name", "")).strip()
        for item in data.get("models", [])
        if isinstance(item, dict)
    }
    return True, installed, f"{len(installed)} modelo(s) instalado(s)"


def _has_model(installed: set[str], model: str) -> bool:
    return model in installed or f"{model}:latest" in installed


def _check_memory() -> Check:
    import tempfile

    try:
        from memory.memory_store import MemoryStore
    except Exception as exc:  # noqa: BLE001
        return Check("Memoria SQLite", "fail", f"No se pudo importar MemoryStore: {exc}")

    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = MemoryStore(Path(tmp))
            store.add_memory("smoke", "verificacion interna de sora")
            hits = store.search_memories("verificacion", limit=5)
        if hits:
            engine = "FTS5" if getattr(store, "_fts_enabled", False) else "fallback"
            return Check("Memoria SQLite", "ok", f"Almacenamiento y búsqueda operativos ({engine})")
        return Check("Memoria SQLite", "warn", "No se recuperó el recuerdo de prueba")
    except Exception as exc:  # noqa: BLE001
        return Check("Memoria SQLite", "fail", str(exc))


def _check_websocket() -> Check:
    import asyncio

    try:
        import websockets
        from config import WebSocketConfig
        from server.ws_server import PetWebSocketServer
    except Exception as exc:  # noqa: BLE001
        return Check("WebSocket", "fail", f"No se pudo importar el servidor: {exc}")

    async def _probe() -> str:
        cfg = WebSocketConfig(host="127.0.0.1", port=0)
        server = PetWebSocketServer(cfg)
        await server.start()
        try:
            assert server._server is not None
            port = server._server.sockets[0].getsockname()[1]
            async with websockets.connect(f"ws://127.0.0.1:{port}") as client:
                payload = json.loads(await asyncio.wait_for(client.recv(), timeout=3))
            return str(payload.get("estado", ""))
        finally:
            await server.stop()

    try:
        state = asyncio.run(_probe())
    except Exception as exc:  # noqa: BLE001
        return Check("WebSocket", "fail", f"Fallo en la prueba local: {exc}")
    return Check("WebSocket", "ok", f"Handshake correcto (estado={state or 'vacío'})")


def run_checks() -> list[Check]:
    checks: list[Check] = []

    if sys.version_info >= (3, 12):
        checks.append(Check("Python", "ok", sys.version.split()[0]))
    else:
        checks.append(Check("Python", "fail", f"{sys.version.split()[0]} (se requiere 3.12+)"))

    try:
        from config import config
    except Exception as exc:  # noqa: BLE001
        checks.append(Check("Configuración", "fail", f"No se pudo importar backend/config.py: {exc}"))
        return checks

    settings_path = ROOT / "sora_settings.json"
    if settings_path.exists():
        checks.append(Check("sora_settings.json", "ok", str(settings_path)))
    else:
        checks.append(Check("sora_settings.json", "warn", "No existe; se generará al arrancar el backend"))

    checks.append(
        Check(
            "Modelos configurados",
            "ok",
            f"router={config.ollama.router_model}, rapido={config.ollama.model}, "
            f"pesado={config.ollama.heavy_model}, vision={config.ollama.vision_model}",
        )
    )

    ollama_ok, installed, ollama_detail = _ollama_tags(config.ollama.base_url)
    if not ollama_ok:
        checks.append(Check("Ollama", "fail", ollama_detail))
    else:
        checks.append(Check("Ollama", "ok", ollama_detail))
        required = {
            config.ollama.router_model,
            config.ollama.model,
            config.ollama.heavy_model,
            config.ollama.vision_model,
        }
        missing = sorted(model for model in required if not _has_model(installed, model))
        if missing:
            checks.append(
                Check(
                    "Modelos instalados",
                    "fail",
                    "Faltan: " + ", ".join(missing) + ". Ejecuta: ollama pull <modelo>",
                )
            )
        else:
            checks.append(Check("Modelos instalados", "ok", "Todos los modelos configurados están disponibles"))

    checks.append(_check_memory())
    checks.append(_check_websocket())

    piper_model = Path(config.tts.model_path)
    piper_config = Path(config.tts.config_path)
    if piper_model.exists() and piper_config.exists():
        checks.append(Check("Voz Piper", "ok", piper_model.name))
    else:
        missing = [str(p) for p in (piper_model, piper_config) if not p.exists()]
        checks.append(Check("Voz Piper", "fail", "Faltan: " + ", ".join(missing)))

    electron = ROOT / "frontend-pet" / "node_modules" / "electron" / "dist" / "electron.exe"
    if electron.exists():
        checks.append(Check("Electron", "ok", str(electron)))
    else:
        checks.append(
            Check(
                "Electron",
                "warn",
                "No instalado. Ejecuta: cd frontend-pet; npm install",
            )
        )

    lockfile = ROOT / "frontend-pet" / "package-lock.json"
    checks.append(
        Check(
            "Frontend lockfile",
            "ok" if lockfile.exists() else "warn",
            str(lockfile) if lockfile.exists() else "Falta package-lock.json",
        )
    )

    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke test de Sora AI Local")
    parser.add_argument("--json", action="store_true", help="Salida en JSON")
    args = parser.parse_args()

    checks = run_checks()
    failed = [check for check in checks if check.status == "fail"]
    warned = [check for check in checks if check.status == "warn"]

    if args.json:
        print(json.dumps([asdict(check) for check in checks], ensure_ascii=False, indent=2))
    else:
        labels = {"ok": "[OK]", "warn": "[WARN]", "fail": "[FAIL]"}
        print("Sora AI Local - Smoke test")
        print("=" * 60)
        for check in checks:
            print(f"{labels.get(check.status, '[??]'):<7} {check.name}: {check.detail}")
        print("-" * 60)
        print(f"Resultado: {len(failed)} fallo(s), {len(warned)} advertencia(s)")

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
