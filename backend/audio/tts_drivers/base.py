"""Interfaz base para motores TTS intercambiables."""

from __future__ import annotations

from typing import Protocol


class TTSDriver(Protocol):
    """Contrato común para sintetizar texto a PCM lineal (16-bit signed little-endian)."""

    name: str

    def load(self) -> None:
        """Carga modelos o recursos necesarios."""
        ...

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        """Devuelve (pcm_bytes, sampwidth_bytes, channels, sample_rate)."""
        ...
