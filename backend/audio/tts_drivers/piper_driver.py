"""Driver local ultra-rápido basado en Piper ONNX (respaldo offline garantizado)."""

from __future__ import annotations

import io
import logging
import wave
from pathlib import Path

import numpy as np
from piper.config import SynthesisConfig
from piper.voice import PiperVoice

logger = logging.getLogger(__name__)


class PiperDriver:
    name = "piper"

    def __init__(
        self,
        model_path: Path,
        config_path: Path,
        speaker_id: int | None = None,
        pitch_semitones: float = 0.0,
    ) -> None:
        self.model_path = model_path
        self.config_path = config_path
        self.speaker_id = speaker_id
        self.pitch_semitones = pitch_semitones
        self._voice: PiperVoice | None = None

    def load(self) -> None:
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"No se encontró el modelo de Piper en: {self.model_path}\n"
                "Descarga el par .onnx y .onnx.json en backend/models/piper/."
            )
        config_arg = str(self.config_path) if self.config_path.exists() else None
        logger.info(
            "Cargando voz Piper desde %s (pitch=%+.1f st)...",
            self.model_path.name,
            self.pitch_semitones,
        )
        self._voice = PiperVoice.load(str(self.model_path), config_path=config_arg)

    def _apply_pitch_shift(self, pcm_bytes: bytes, semitones: float) -> bytes:
        if abs(semitones) < 0.1:
            return pcm_bytes
        samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32)
        if len(samples) == 0:
            return pcm_bytes
        ratio = 2.0 ** (semitones / 12.0)
        new_len = max(1, int(len(samples) / ratio))
        old_idx = np.linspace(0, len(samples) - 1, new_len)
        shifted = np.interp(old_idx, np.arange(len(samples)), samples)
        return np.clip(shifted, -32768, 32767).astype(np.int16).tobytes()

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        if self._voice is None:
            raise RuntimeError("PiperDriver no está cargado. Llama a load() primero.")

        ratio = 2.0 ** (self.pitch_semitones / 12.0) if abs(self.pitch_semitones) >= 0.1 else 1.0
        # Cadencia conversacional ágil (~10% más fluida que el valor base lento de Piper)
        base_length_scale = 0.90 * ratio
        syn_config = SynthesisConfig(
            speaker_id=self.speaker_id,
            length_scale=base_length_scale,
        )

        wav_buffer = io.BytesIO()
        with wave.open(wav_buffer, "wb") as wav_file:
            self._voice.synthesize_wav(text, wav_file, syn_config=syn_config)

        wav_buffer.seek(0)
        with wave.open(wav_buffer, "rb") as wav_read:
            raw_pcm = wav_read.readframes(wav_read.getnframes())
            if abs(self.pitch_semitones) >= 0.1:
                raw_pcm = self._apply_pitch_shift(raw_pcm, self.pitch_semitones)
            return (
                raw_pcm,
                wav_read.getsampwidth(),
                wav_read.getnchannels(),
                wav_read.getframerate(),
            )
