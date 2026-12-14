"""Driver neuronal offline ligero basado en Kokoro-82M (kokoro-onnx)."""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from typing import Any

import httpx
import numpy as np

logger = logging.getLogger(__name__)

KOKORO_RELEASE_BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
KOKORO_MODEL_URL = f"{KOKORO_RELEASE_BASE}/kokoro-v1.0.onnx"
KOKORO_VOICES_URL = f"{KOKORO_RELEASE_BASE}/voices-v1.0.bin"

KOKORO_VOICES: tuple[tuple[str, str], ...] = (
    ("ef_dora", "Dora (Español · Femenina natural)"),
    ("af_bella", "Bella (Femenina suave expresiva)"),
    ("af_heart", "Heart (Femenina dulce / anime)"),
    ("jf_alpha", "Alpha (Japonés · Femenina anime)"),
    ("em_alex", "Alex (Español · Masculina)"),
)


def is_kokoro_available() -> bool:
    return importlib.util.find_spec("kokoro_onnx") is not None


def download_kokoro_weights(models_dir: Path) -> dict[str, Any]:
    """Descarga kokoro-v1.0.onnx y voices-v1.0.bin si faltan en backend/models/kokoro/."""
    models_dir.mkdir(parents=True, exist_ok=True)
    targets = (
        ("kokoro-v1.0.onnx", KOKORO_MODEL_URL),
        ("voices-v1.0.bin", KOKORO_VOICES_URL),
    )
    with httpx.Client(timeout=httpx.Timeout(300.0), follow_redirects=True) as client:
        for fname, url in targets:
            dest = models_dir / fname
            if dest.exists() and dest.stat().st_size > 1024 * 1024:
                continue
            logger.info("Descargando Kokoro-82M (%s) desde GitHub Releases...", fname)
            tmp = dest.with_suffix(dest.suffix + ".part")
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                with tmp.open("wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=131072):
                        if chunk:
                            f.write(chunk)
            tmp.replace(dest)
    return {
        "ok": True,
        "kind": "kokoro_bundle",
        "voice_id": "kokoro-82m-v1",
        "label": "Kokoro-82M v1.0 (ONNX + Voces)",
        "path": str(models_dir / "kokoro-v1.0.onnx"),
    }


class KokoroDriver:
    name = "kokoro"

    def __init__(
        self,
        models_dir: Path,
        voice: str = "ef_dora",
        lang: str = "es",
        speed: float = 1.08,
        auto_download: bool = False,
    ) -> None:
        self.models_dir = models_dir
        self.voice = (voice or "ef_dora").strip()
        self.lang = "ja" if self.voice.startswith("j") else lang
        self.speed = float(speed)
        self.auto_download = auto_download
        self._kokoro: Any = None

    def load(self) -> None:
        if not is_kokoro_available():
            raise ImportError("El paquete opcional 'kokoro-onnx' no está instalado en .venv.")
        model_path = self.models_dir / "kokoro-v1.0.onnx"
        voices_path = self.models_dir / "voices-v1.0.bin"
        if (not model_path.exists() or not voices_path.exists()) and self.auto_download:
            download_kokoro_weights(self.models_dir)
        if not model_path.exists() or not voices_path.exists():
            raise FileNotFoundError(
                f"Faltan los pesos de Kokoro en {self.models_dir} (descárgalos desde Catálogo de Modelos en Audio)."
            )
        from kokoro_onnx import Kokoro

        self._kokoro = Kokoro(str(model_path), str(voices_path))
        logger.info("Driver Kokoro-82M ONNX listo (voz=%s, lang=%s).", self.voice, self.lang)

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        if self._kokoro is None:
            raise RuntimeError("KokoroDriver no está cargado.")
        samples, sample_rate = self._kokoro.create(
            text,
            voice=self.voice,
            speed=self.speed,
            lang=self.lang,
        )
        pcm_int16 = np.clip(np.asarray(samples, dtype=np.float32) * 32767.0, -32768, 32767).astype(np.int16)
        return pcm_int16.tobytes(), 2, 1, int(sample_rate)
