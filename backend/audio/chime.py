"""Generador de chime suave estilo Alexa para feedback acústico inmediato (<150 ms)."""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np


def ensure_wake_chime_wav(target_path: Path, sample_rate: int = 22050) -> Path:
    """Genera un tono dual armónico agradable (C5 -> G5) si no existe en disco."""
    if target_path.exists():
        return target_path

    target_path.parent.mkdir(parents=True, exist_ok=True)
    dur_total = 0.22
    t = np.linspace(0.0, dur_total, int(sample_rate * dur_total), endpoint=False)

    # Dos notas suaves superpuestas (523.25 Hz -> 783.99 Hz) con envolvente exponencial
    env1 = np.exp(-t * 18.0) * np.minimum(1.0, t / 0.01)
    t2 = np.maximum(0.0, t - 0.065)
    env2 = np.where(t >= 0.065, np.exp(-t2 * 16.0) * np.minimum(1.0, t2 / 0.01), 0.0)

    sig = 0.28 * np.sin(2.0 * np.pi * 523.25 * t) * env1 + 0.26 * np.sin(2.0 * np.pi * 783.99 * t) * env2
    pcm = np.clip(sig * 32767.0, -32768, 32767).astype(np.int16)

    with wave.open(str(target_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())

    return target_path
