"""Módulo Voz: síntesis local ultrarrápida con Piper TTS y envío de nivel para Lip-Sync 3D."""

from __future__ import annotations

import asyncio
import io
import logging
import re
import time
import wave
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import replace
from pathlib import Path

import numpy as np
import pyaudio
from piper.config import SynthesisConfig
from piper.voice import PiperVoice

from config import PIPER_MODELS_DIR, TTSConfig

logger = logging.getLogger(__name__)

LevelCallback = Callable[..., Awaitable[None]]


class PiperTTSEngine:
    """Sintetiza texto a voz localmente con Piper y reproduce frase por frase."""

    def __init__(
        self,
        cfg: TTSConfig,
        loop: asyncio.AbstractEventLoop | None = None,
        on_audio_level: LevelCallback | None = None,
    ) -> None:
        self.cfg = cfg
        self._loop = loop
        self._on_audio_level = on_audio_level
        self._voice: PiperVoice | None = None
        self._interrupted: bool = False
        self._is_speaking: bool = False

    @property
    def is_speaking(self) -> bool:
        return self._is_speaking

    def interrupt(self) -> None:
        """Interrupción inmediata (Barge-in): cancela la reproducción en curso y vacía colas."""
        self._interrupted = True
        self._is_speaking = False
        self._emit_level(0.0)
        logger.info("PiperTTS interrumpido por voz del usuario (Barge-in).")

    def play_wav_file_sync(self, wav_path: Path | str) -> None:
        """Reproduce de inmediato un archivo .wav (ej. filler) emitiendo niveles para Lip-Sync."""
        path = Path(wav_path)
        if not path.exists():
            return
        self._interrupted = False
        self._is_speaking = True
        try:
            with wave.open(str(path), "rb") as wf:
                pcm = wf.readframes(wf.getnframes())
                self._play_pcm_sync(pcm, wf.getsampwidth(), wf.getnchannels(), wf.getframerate())
        finally:
            self._is_speaking = False

    async def play_wav_file(self, wav_path: Path | str) -> None:
        await asyncio.to_thread(self.play_wav_file_sync, wav_path)

    def load(self) -> None:
        if not self.cfg.model_path.exists():
            raise FileNotFoundError(
                f"No se encontró el modelo de Piper en: {self.cfg.model_path}\n"
                "Descarga el par .onnx y .onnx.json en backend/models/piper/."
            )
        config_arg = str(self.cfg.config_path) if self.cfg.config_path.exists() else None
        logger.info(
            "Cargando voz Piper desde %s (pitch=%+.1f st)...",
            self.cfg.model_path.name,
            self.cfg.pitch_semitones,
        )
        self._voice = PiperVoice.load(str(self.cfg.model_path), config_path=config_arg)

    def reload_voice(self, voice_spec: str) -> str:
        """Recarga otra voz entrenada de Piper (formato 'voice_id|pitch_semitones') en caliente."""
        parts = voice_spec.strip().split("|", maxsplit=1)
        voice_name = parts[0].strip()
        pitch = float(parts[1]) if len(parts) > 1 else 0.0
        new_model = PIPER_MODELS_DIR / f"{voice_name}.onnx"
        new_cfg_path = PIPER_MODELS_DIR / f"{voice_name}.onnx.json"
        if not new_model.exists():
            raise FileNotFoundError(f"No existe el modelo de voz: {new_model}")
        cfg_arg = str(new_cfg_path) if new_cfg_path.exists() else None
        new_voice = PiperVoice.load(str(new_model), config_path=cfg_arg)
        self.cfg = replace(
            self.cfg,
            model_path=new_model,
            config_path=new_cfg_path,
            pitch_semitones=pitch,
        )
        self._voice = new_voice
        logger.info("Voz cambiada en vivo a %s (pitch=%+.1f st).", voice_name, pitch)
        return voice_name

    def _emit_level(self, level: float, onset: bool = False) -> None:
        if self._on_audio_level is not None and self._loop is not None and self._loop.is_running():
            try:
                coro = self._on_audio_level(level, onset)
            except TypeError:
                # Callbacks legacy de un solo argumento
                coro = self._on_audio_level(level)
            asyncio.run_coroutine_threadsafe(coro, self._loop)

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

    def _synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        if self._voice is None:
            raise RuntimeError("PiperTTSEngine no está cargado. Llama a load() primero.")

        ratio = 2.0 ** (self.cfg.pitch_semitones / 12.0) if abs(self.cfg.pitch_semitones) >= 0.1 else 1.0
        syn_config = SynthesisConfig(
            speaker_id=self.cfg.speaker_id,
            length_scale=ratio if ratio != 1.0 else None,
        )

        wav_buffer = io.BytesIO()
        with wave.open(wav_buffer, "wb") as wav_file:
            self._voice.synthesize_wav(text, wav_file, syn_config=syn_config)

        wav_buffer.seek(0)
        with wave.open(wav_buffer, "rb") as wav_read:
            raw_pcm = wav_read.readframes(wav_read.getnframes())
            if abs(self.cfg.pitch_semitones) >= 0.1:
                raw_pcm = self._apply_pitch_shift(raw_pcm, self.cfg.pitch_semitones)
            return (
                raw_pcm,
                wav_read.getsampwidth(),
                wav_read.getnchannels(),
                wav_read.getframerate(),
            )

    def _play_pcm_sync(self, pcm: bytes, sampwidth: int, channels: int, rate: int) -> None:
        pa = pyaudio.PyAudio()
        last_emit = 0.0
        prev_rms = 0.0
        last_onset_at = 0.0
        try:
            stream = pa.open(
                format=pa.get_format_from_width(sampwidth),
                channels=channels,
                rate=rate,
                output=True,
            )
            try:
                chunk_bytes = 2048
                for offset in range(0, len(pcm), chunk_bytes):
                    if self._interrupted:
                        break
                    chunk = pcm[offset : offset + chunk_bytes]
                    stream.write(chunk)
                    now = time.monotonic()
                    if self._on_audio_level is not None and now - last_emit >= 0.05:
                        arr = np.frombuffer(chunk, dtype=np.int16).astype(np.float32)
                        rms = float(np.sqrt(np.mean(arr * arr)) / 6500.0) if len(arr) else 0.0
                        # Deteccion de acento (onset): el nivel sube de forma
                        # clara respecto al previo. El cliente lo usa para
                        # mover la boca en el ritmo de la silaba y para
                        # acentuar el gesto de la cabeza.
                        onset = (
                            rms > 0.06
                            and rms > prev_rms * 1.7
                            and (now - last_onset_at) > 0.12
                        )
                        if onset:
                            last_onset_at = now
                        prev_rms = rms
                        self._emit_level(min(1.0, max(0.0, rms)), onset)
                        last_emit = now
            finally:
                self._emit_level(0.0)
                stream.stop_stream()
                stream.close()
        finally:
            pa.terminate()

    async def speak(self, text: str) -> None:
        """Sintetiza y reproduce un texto completo en un hilo dedicado con soporte para Barge-In."""
        clean_text = text.strip()
        if not clean_text:
            return
        self._interrupted = False
        self._is_speaking = True
        try:
            pcm, sw, ch, rate = await asyncio.to_thread(self._synthesize_pcm_sync, clean_text)
            if not self._interrupted:
                await asyncio.to_thread(self._play_pcm_sync, pcm, sw, ch, rate)
        finally:
            self._is_speaking = False

    async def speak_stream(self, token_or_sentence_stream: AsyncIterator[str]) -> str:
        """Cola de audio por fragmentos de puntuación (Chunked Streaming < 400ms).
        Acumula tokens, corta por signos (. , ! ? ; : ~) cuando el buffer tiene >= 20 caracteres
        y sintetiza en paralelo para reproducción continua y gapless.
        """
        self._interrupted = False
        self._is_speaking = True
        audio_queue: asyncio.Queue[tuple[bytes, int, int, int] | None] = asyncio.Queue(maxsize=5)
        collected: list[str] = []

        sentence_regex = re.compile(r"([.!?;\n~]+[\s]+|,\s+)")

        async def producer() -> None:
            buffer = ""
            first_min = max(6, int(getattr(self.cfg, "first_chunk_min_chars", 10)))
            next_min = max(12, int(getattr(self.cfg, "next_chunk_min_chars", 20)))
            is_first_chunk = True
            try:
                async for chunk in token_or_sentence_stream:
                    if self._interrupted:
                        break
                    buffer += chunk
                    while True:
                        if self._interrupted:
                            break
                        match = sentence_regex.search(buffer)
                        if not match:
                            break
                        end = match.end()
                        candidate = buffer[:end].strip()
                        threshold = first_min if is_first_chunk else next_min
                        if len(candidate) >= threshold or "\n" in candidate:
                            buffer = buffer[end:]
                            collected.append(candidate)
                            is_first_chunk = False
                            audio_data = await asyncio.to_thread(self._synthesize_pcm_sync, candidate)
                            await audio_queue.put(audio_data)
                        else:
                            break

                tail = buffer.strip()
                if tail and not self._interrupted:
                    collected.append(tail)
                    audio_data = await asyncio.to_thread(self._synthesize_pcm_sync, tail)
                    await audio_queue.put(audio_data)
            except Exception as exc:
                logger.warning("Error en productor TTS stream: %s", exc)
            finally:
                await audio_queue.put(None)

        async def consumer() -> None:
            try:
                while True:
                    if self._interrupted:
                        break
                    item = await audio_queue.get()
                    if item is None:
                        break
                    pcm, sw, ch, rate = item
                    if not self._interrupted:
                        await asyncio.to_thread(self._play_pcm_sync, pcm, sw, ch, rate)
            finally:
                self._is_speaking = False
                self._emit_level(0.0)

        try:
            await asyncio.gather(producer(), consumer())
        finally:
            self._is_speaking = False
            self._emit_level(0.0)

        return " ".join(collected)
