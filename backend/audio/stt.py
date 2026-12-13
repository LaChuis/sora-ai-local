"""Módulo Oído: captura de micrófono con VAD, filtrado de alucinaciones y transcripción rápida."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable

import numpy as np
from RealtimeSTT import AudioToTextRecorder

from config import STTConfig

logger = logging.getLogger(__name__)

StateCallback = Callable[[], Awaitable[None]]
LevelCallback = Callable[[float], Awaitable[None]]

# Periodo minimo entre emisiones de nivel de microfono (evita inundar el
# websocket: los chunks de RealtimeSTT llegan cada ~32 ms).
LEVEL_EMIT_INTERVAL = 0.08

# Ganancia para normalizar el RMS del microfono a un rango util 0..1.
LEVEL_GAIN = 5.0

# Frases típicas que Whisper alucina cuando solo hay ruido o silencio
HALLUCINATION_SUBSTRINGS = (
    "gracias por ver",
    "suscríbete",
    "suscribete",
    "subtítulos",
    "subtitulos",
    "transcripción",
    "amara.org",
    "dale like",
    "hasta la próxima",
    "gracias por su atención",
)


def is_hallucination(text: str) -> bool:
    clean = text.strip().lower().strip(".!?,¡¿ ")
    if len(clean) < 2:
        return True
    if re.fullmatch(r"[\[(].*?[\])]", clean):
        return True
    return any(sub in clean for sub in HALLUCINATION_SUBSTRINGS)


class SpeechToTextListener:
    """Envuelve RealtimeSTT para ejecutarse sin bloquear el event loop de asyncio."""

    def __init__(
        self,
        cfg: STTConfig,
        loop: asyncio.AbstractEventLoop,
        on_speech_start: StateCallback | None = None,
        on_speech_end: StateCallback | None = None,
        on_audio_level: LevelCallback | None = None,
    ) -> None:
        self.cfg = cfg
        self._loop = loop
        self._on_speech_start = on_speech_start
        self._on_speech_end = on_speech_end
        self._on_audio_level = on_audio_level
        self._recorder: AudioToTextRecorder | None = None
        self._mic_enabled = False
        self._last_level_emit = 0.0
        self._speech_end_at = 0.0
        self.last_stt_ms: float = 0.0

    def _schedule_callback(self, cb: StateCallback | None) -> None:
        if cb is not None and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(cb(), self._loop)

    def _schedule_level(self, level: float) -> None:
        cb = self._on_audio_level
        if cb is not None and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(cb(level), self._loop)

    def _on_recorded_chunk(self, data: bytes) -> None:
        """Calcula el nivel de voz del usuario a partir del audio capturado.

        Se invoca desde el hilo de captura de RealtimeSTT con los chunks
        crudos (int16). Se limita la frecuencia de emision para no saturar
        el websocket.
        """
        if self._on_audio_level is None or not self._mic_enabled or not data:
            return

        now = time.monotonic()
        if now - self._last_level_emit < LEVEL_EMIT_INTERVAL:
            return
        self._last_level_emit = now

        try:
            arr = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        except (ValueError, TypeError):
            return
        if arr.size == 0:
            return

        rms = float(np.sqrt(np.mean(arr * arr)))
        self._schedule_level(min(1.0, rms * LEVEL_GAIN))

    def _on_rec_stop(self) -> None:
        self._speech_end_at = time.perf_counter()
        self._schedule_callback(self._on_speech_end)

    def _init_recorder(self) -> AudioToTextRecorder:
        try:
            import os
            import torch
            hub_dir = torch.hub.get_dir()
            os.makedirs(hub_dir, exist_ok=True)
            trusted_file = os.path.join(hub_dir, "trusted_list")
            existing = ""
            if os.path.exists(trusted_file):
                with open(trusted_file, "r", encoding="utf-8") as fh:
                    existing = fh.read()
            if "snakers4_silero-vad" not in existing:
                with open(trusted_file, "a", encoding="utf-8") as fh:
                    if existing and not existing.endswith("\n"):
                        fh.write("\n")
                    fh.write("snakers4_silero-vad\n")
        except Exception as exc:
            logger.debug("No se pudo pre-registrar snakers4_silero-vad en torch.hub: %s", exc)

        logger.info(
            "Inicializando RealtimeSTT (modelo=%s, device=%s, beam=%d, idioma=%s)...",
            self.cfg.model,
            self.cfg.device,
            self.cfg.beam_size,
            self.cfg.language,
        )
        return AudioToTextRecorder(
            model=self.cfg.model,
            language=self.cfg.language,
            device=self.cfg.device,
            compute_type=self.cfg.compute_type,
            beam_size=self.cfg.beam_size,
            silero_sensitivity=self.cfg.silero_sensitivity,
            silero_use_onnx=True,
            silero_deactivity_detection=self.cfg.silero_deactivity_detection,
            post_speech_silence_duration=self.cfg.post_speech_silence_duration,
            min_length_of_recording=self.cfg.min_length_of_recording,
            spinner=self.cfg.spinner,
            initial_prompt=self.cfg.initial_prompt,
            on_recording_start=lambda: self._schedule_callback(self._on_speech_start),
            on_recording_stop=self._on_rec_stop,
            on_recorded_chunk=self._on_recorded_chunk,
        )

    async def start(self) -> None:
        """Inicializa el grabador en un hilo secundario para no congelar asyncio."""
        self._recorder = await asyncio.to_thread(self._init_recorder)
        logger.info("Micrófono listo (Silero VAD ONNX activo).")

    async def listen_once(self) -> str:
        """Espera a que el usuario hable y devuelve el texto limpio."""
        if self._recorder is None:
            raise RuntimeError("SpeechToTextListener no ha sido inicializado con start().")

        self._speech_end_at = 0.0
        text: str = await asyncio.to_thread(self._recorder.text)
        if self._speech_end_at > 0:
            self.last_stt_ms = (time.perf_counter() - self._speech_end_at) * 1000.0
            logger.info("[PERF] STT transcripción: %.0fms", self.last_stt_ms)
        clean = text.strip()
        if is_hallucination(clean):
            return ""
        return clean

    def set_microphone(self, enabled: bool) -> None:
        """Silencia o reactiva la captura (útil mientras Sora habla o está en mute)."""
        self._mic_enabled = bool(enabled)
        if self._recorder is not None:
            self._recorder.set_microphone(enabled)

    def clear_queue(self) -> None:
        """Descarta fragmentos de audio residuales en cola."""
        if self._recorder is not None:
            try:
                self._recorder.clear_audio_queue()
            except Exception as exc:  # noqa: BLE001
                logger.debug("No se pudo limpiar la cola de audio: %s", exc)

    def abort_wait(self) -> None:
        """Interrumpe la espera actual de audio (p. ej. al expirar ventana post-Sora)."""
        if self._recorder is not None:
            try:
                self._recorder.abort()
            except Exception as exc:  # noqa: BLE001
                logger.debug("No se pudo abortar espera de audio: %s", exc)

    @property
    def is_listening(self) -> bool:
        return bool(self._recorder is not None and getattr(self._recorder, "state", "") == "listening")

    def force_start(self) -> None:
        """Inicia la grabación de inmediato sin esperar al VAD (para Alt+S)."""
        self._mic_enabled = True
        if self._recorder is not None:
            self._recorder.set_microphone(True)
            self._recorder.start()

    def force_stop(self) -> None:
        """Detiene la grabación activa y dispara la transcripción inmediata (2do Alt+S)."""
        if self._recorder is not None:
            self._recorder.stop()

    @property
    def is_recording(self) -> bool:
        return bool(self._recorder is not None and getattr(self._recorder, "is_recording", False))

    def shutdown(self) -> None:
        if self._recorder is not None:
            try:
                self._recorder.shutdown()
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error cerrando RealtimeSTT: %s", exc)
            finally:
                self._recorder = None
