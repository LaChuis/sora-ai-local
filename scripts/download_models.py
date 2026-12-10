r"""Descarga los modelos que necesita Sora AI Local.

Uso:
    .\.venv\Scripts\python.exe scripts\download_models.py --piper
    .\.venv\Scripts\python.exe scripts\download_models.py --ollama
    .\.venv\Scripts\python.exe scripts\download_models.py --all
    .\.venv\Scripts\python.exe scripts\download_models.py --all --heavy

--piper   descarga la voz Piper en backend\models\piper
--ollama  descarga qwen3:4b y qwen2.5vl:7b mediante Ollama
--heavy   añade qwen3:8b (requiere 8 GB+ de VRAM)
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPER_DIR = ROOT / "backend" / "models" / "piper"

DEFAULT_PIPER_VOICE = "es_MX-claude-high"
REQUIRED_OLLAMA_MODELS = ("qwen3:4b", "qwen2.5vl:7b")
HEAVY_OLLAMA_MODEL = "qwen3:8b"


def _find_ollama() -> str | None:
    found = shutil.which("ollama")
    if found:
        return found
    candidate = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
    return str(candidate) if candidate.exists() else None


def download_piper(voice: str) -> int:
    PIPER_DIR.mkdir(parents=True, exist_ok=True)
    print(f"[piper] Descargando voz {voice} en {PIPER_DIR} ...")
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "piper.download_voices",
            voice,
            "--download-dir",
            str(PIPER_DIR),
        ],
        check=False,
    )
    return result.returncode


def download_ollama(models: tuple[str, ...]) -> int:
    ollama = _find_ollama()
    if not ollama:
        print("[ollama] No se encontró ollama.exe. Instala Ollama desde https://ollama.com")
        return 1

    console = shutil.which("ollama")
    if not console:
        # Iniciar el servidor local si no está activo
        subprocess.run([ollama, "serve"], check=False, creationflags=subprocess.CREATE_NO_WINDOW)

    code = 0
    for model in models:
        print(f"[ollama] Descargando {model} ...")
        result = subprocess.run([ollama, "pull", model], check=False)
        code = code or result.returncode
    return code


def main() -> int:
    parser = argparse.ArgumentParser(description="Descarga los modelos de Sora AI Local")
    parser.add_argument("--piper", action="store_true", help="Descargar la voz Piper")
    parser.add_argument("--ollama", action="store_true", help="Descargar modelos de Ollama")
    parser.add_argument("--all", action="store_true", help="Descargar voz Piper y modelos de Ollama")
    parser.add_argument("--heavy", action="store_true", help="Incluir qwen3:8b (8 GB+ VRAM)")
    parser.add_argument("--voice", default=DEFAULT_PIPER_VOICE, help="Nombre de la voz Piper")
    args = parser.parse_args()

    download_piper_voice = args.piper or args.all
    download_ollama_models = args.ollama or args.all
    if not (download_piper_voice or download_ollama_models):
        parser.error("Indica --piper, --ollama o --all")

    code = 0
    if download_piper_voice:
        code = download_piper(args.voice)

    if download_ollama_models:
        models = REQUIRED_OLLAMA_MODELS + ((HEAVY_OLLAMA_MODEL,) if args.heavy else ())
        code = code or download_ollama(models)

    if code == 0:
        print("Modelos descargados. Ejecuta scripts\\smoke_test.py para verificar.")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
