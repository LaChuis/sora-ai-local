"""Driver neuronal offline ligero basado en Kokoro-82M (kokoro-onnx)."""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)


def is_kokoro_available() -> bool:
    return importlib.util.find_spec("kokoro_onnx") is not None


class KokoroDriver:
    name = "kokoro"

    def __init__(
        self,
        models_dir: Path,
        voice: str = "ef_dora",
        lang: str = "es",
        speed: float = 1.0,
    ) -> None:
        self.models_dir = models_dir
        self.voice = voice
        self.lang = lang
        self.speed = speed
        self._kokoro: Any = None

    def load(self) -> None:
        if not is_kokoro_available():
            raise ImportError("El paquete opcional 'kokoro-onnx' no está instalado en .venv.")
        model_path = self.models_dir / "kokoro-v1.0.onnx"
        voices_path = self.models_dir / "voices-v1.0.bin"
        if not model_path.exists() or not voices_path.exists():
            raise FileNotFoundError(
                f"Faltan los pesos de Kokoro en {self.models_dir} (kokoro-v1.0.onnx y voices-v1.0.bin)."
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
