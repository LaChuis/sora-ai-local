"""Módulo Voz: síntesis local ultrarrápida con Piper TTS / Kokoro / Fish Audio y Lip-Sync 3D."""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import re
import time
import wave
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import replace
from pathlib import Path

import numpy as np
import pyaudio

from audio.rvc_processor import VoiceTimbreConverter
from audio.tts_drivers.base import TTSDriver
from audio.tts_drivers.kokoro_driver import KokoroDriver
from audio.tts_drivers.openai_speech_driver import FishAudioDriver, OpenAISpeechDriver
from audio.tts_drivers.piper_driver import PiperDriver
from config import MODELS_DIR, PIPER_MODELS_DIR, TTSConfig
from core.telemetry import current as current_turn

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
        self._piper = PiperDriver(
            model_path=cfg.model_path,
            config_path=cfg.config_path,
            speaker_id=cfg.speaker_id,
            pitch_semitones=cfg.pitch_semitones,
        )
        self._driver: TTSDriver = self._piper
        self._ephemeral_cache: OrderedDict[tuple[str, str], TTSDriver] = OrderedDict()
        self._rvc: VoiceTimbreConverter = self._build_rvc(cfg)
        self._interrupted: bool = False
        self._is_speaking: bool = False

    def _build_rvc(self, cfg: TTSConfig) -> VoiceTimbreConverter:
        rvc_dir = MODELS_DIR / "rvc"
        raw_model = str(getattr(cfg, "rvc_model", "") or "").strip()
        raw_index = str(getattr(cfg, "rvc_index", "") or "").strip()
        model_path: Path | None = None
        index_path: Path | None = None
        if raw_model:
            p = Path(raw_model)
            model_path = p if p.is_absolute() else (rvc_dir / raw_model)
        if raw_index:
            idx_p = Path(raw_index)
            index_path = idx_p if idx_p.is_absolute() else (rvc_dir / raw_index)
        return VoiceTimbreConverter(
            model_path=model_path,
            index_path=index_path,
            pitch_shift=int(getattr(cfg, "rvc_pitch", 0)),
            enabled=bool(getattr(cfg, "rvc_enabled", False)),
            api_url=str(getattr(cfg, "rvc_api_url", "") or ""),
        )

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
        # Piper siempre se carga como respaldo offline garantizado
        self._piper.load()
        self._driver = self._select_driver(getattr(self.cfg, "engine", "piper"))
        self._rvc.load()

    def _select_driver(self, engine_name: str) -> TTSDriver:
        eng = (engine_name or "piper").strip().lower()
        if eng == "kokoro":
            try:
                drv = KokoroDriver(
                    models_dir=MODELS_DIR / "kokoro",
                    voice=getattr(self.cfg, "kokoro_voice", "ef_dora"),
                )
                drv.load()
                return drv
            except Exception as exc:  # noqa: BLE001
                logger.warning("Kokoro-82M no disponible (%s); usando respaldo Piper.", exc)
        elif eng == "anime_local":
            try:
                drv = OpenAISpeechDriver(
                    endpoint_url=getattr(self.cfg, "anime_tts_url", "http://127.0.0.1:8000/v1/audio/speech"),
                    voice=getattr(self.cfg, "anime_tts_voice", "megumin"),
                    model=getattr(self.cfg, "anime_tts_model", "tts-1"),
                    ref_audio_path=getattr(self.cfg, "anime_ref_audio", "") or None,
                )
                drv.load()
                return drv
            except Exception as exc:  # noqa: BLE001
                logger.warning("TTS Local Anime no disponible (%s); usando respaldo Piper.", exc)
        elif eng == "fish_audio":
            try:
                drv = FishAudioDriver(
                    reference_id=getattr(self.cfg, "fish_voice_id", ""),
                    api_key=getattr(self.cfg, "fish_api_key", ""),
                    model=getattr(self.cfg, "fish_model", "s3-pro-free"),
                )
                drv.load()
                return drv
            except Exception as exc:  # noqa: BLE001
                logger.warning("Fish Audio no disponible (%s); usando respaldo Piper.", exc)
        return self._piper

    def configure_hot(self, updates: dict[str, object]) -> dict[str, object]:
        """Actualiza motor, voces (Kokoro/Piper/Anime Local/Fish) y filtro RVC v2 en vivo sin reiniciar."""
        allowed = {
            "engine",
            "kokoro_voice",
            "anime_tts_url",
            "anime_tts_voice",
            "anime_tts_model",
            "anime_ref_audio",
            "fish_api_key",
            "fish_voice_id",
            "fish_model",
            "rvc_enabled",
            "rvc_model",
            "rvc_index",
            "rvc_pitch",
            "rvc_api_url",
        }
        clean_updates: dict[str, object] = {}
        for k, v in updates.items():
            if k not in allowed or v is None:
                continue
            if k == "rvc_pitch":
                clean_updates[k] = int(float(str(v)))
            elif k == "rvc_enabled":
                clean_updates[k] = bool(v)
            else:
                clean_updates[k] = str(v).strip()

        if "voice" in updates and updates["voice"]:
            try:
                self.reload_voice(str(updates["voice"]))
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudo recargar voz Piper '%s': %s", updates["voice"], exc)

        if clean_updates:
            self.cfg = replace(self.cfg, **clean_updates)
        self._driver = self._select_driver(self.cfg.engine)
        self._rvc = self._build_rvc(self.cfg)
        rvc_ready = self._rvc.load()
        return {
            "active_engine": self._driver.name,
            "requested_engine": self.cfg.engine,
            "rvc_active": rvc_ready,
            "rvc_mode": self._rvc._mode,
        }

    def set_engine(self, engine_name: str) -> str:
        """Cambia el motor TTS en caliente con fallback automático a Piper."""
        self.cfg = replace(self.cfg, engine=engine_name)
        self._driver = self._select_driver(engine_name)
        return self._driver.name

    def reload_voice(self, voice_spec: str) -> str:
        """Recarga otra voz entrenada de Piper (formato 'voice_id|pitch_semitones') en caliente."""
        parts = voice_spec.strip().split("|", maxsplit=1)
        voice_name = parts[0].strip()
        pitch = float(parts[1]) if len(parts) > 1 else 0.0
        new_model = PIPER_MODELS_DIR / f"{voice_name}.onnx"
        new_cfg_path = PIPER_MODELS_DIR / f"{voice_name}.onnx.json"
        new_piper = PiperDriver(
            model_path=new_model,
            config_path=new_cfg_path,
            speaker_id=self.cfg.speaker_id,
            pitch_semitones=pitch,
        )
        new_piper.load()
        self.cfg = replace(
            self.cfg,
            model_path=new_model,
            config_path=new_cfg_path,
            pitch_semitones=pitch,
        )
        self._piper = new_piper
        if self._driver.name == "piper":
            self._driver = self._piper
        logger.info("Voz Piper cambiada en vivo a %s (pitch=%+.1f st).", voice_name, pitch)
        return voice_name

    def _emit_level(self, level: float, onset: bool = False) -> None:
        if self._on_audio_level is not None and self._loop is not None and self._loop.is_running():
            try:
                coro = self._on_audio_level(level, onset)
            except TypeError:
                # Callbacks legacy de un solo argumento
                coro = self._on_audio_level(level)
            asyncio.run_coroutine_threadsafe(coro, self._loop)

    def _synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        try:
            pcm, sw, ch, rate = self._driver.synthesize_pcm_sync(text)
        except Exception as exc:  # noqa: BLE001
            if self._driver is not self._piper:
                logger.warning("Fallo en driver %s (%s); usando respaldo Piper.", self._driver.name, exc)
                pcm, sw, ch, rate = self._piper.synthesize_pcm_sync(text)
            else:
                raise

        if self._rvc.is_active:
            pcm, sw, ch, rate = self._rvc.convert_pcm(pcm, sample_rate=rate, channels=ch, sampwidth=sw)
        return pcm, sw, ch, rate

    @staticmethod
    def pcm_to_wav_base64(pcm: bytes, sampwidth: int, channels: int, rate: int) -> str:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(channels)
            wf.setsampwidth(sampwidth)
            wf.setframerate(rate)
            wf.writeframes(pcm)
        return base64.b64encode(buf.getvalue()).decode("ascii")

    def _build_ephemeral_driver(
        self,
        provider: str,
        voice_id: str,
        fish_api_key: str = "",
    ) -> TTSDriver:
        prov = (provider or "piper").strip().lower()
        vid = (voice_id or "").strip()
        cache_key = (prov, vid or "default")
        if prov in ("piper", "kokoro") and cache_key in self._ephemeral_cache:
            drv = self._ephemeral_cache[cache_key]
            self._ephemeral_cache.move_to_end(cache_key)
            return drv
        if prov == "kokoro":
            drv = KokoroDriver(models_dir=MODELS_DIR / "kokoro", voice=vid or self.cfg.kokoro_voice)
            drv.load()
            self._ephemeral_cache[cache_key] = drv
            return drv
        if prov == "fish_audio":
            key = (fish_api_key or self.cfg.fish_api_key or "").strip()
            drv = FishAudioDriver(
                reference_id=vid,
                api_key=key,
                model=getattr(self.cfg, "fish_model", "s3-pro-free"),
            )
            drv.load()
            return drv
        if prov == "anime_tts":
            drv = OpenAISpeechDriver(
                base_url=getattr(self.cfg, "anime_tts_url", "http://127.0.0.1:8020/v1"),
                api_key=getattr(self.cfg, "anime_tts_api_key", ""),
                model=getattr(self.cfg, "anime_tts_model", "tts-1"),
                voice=vid or getattr(self.cfg, "anime_tts_voice", "default"),
            )
            drv.load()
            return drv
        parts = (vid or "es_MX-claude-high|0").split("|", maxsplit=1)
        vname = parts[0].strip()
        pitch = float(parts[1]) if len(parts) > 1 else 0.0
        target_onnx = PIPER_MODELS_DIR / f"{vname}.onnx"
        if not target_onnx.exists():
            installed = sorted(PIPER_MODELS_DIR.glob("*.onnx"))
            if installed:
                target_onnx = installed[0]
        drv = PiperDriver(
            model_path=target_onnx,
            config_path=target_onnx.with_suffix(".onnx.json"),
            speaker_id=self.cfg.speaker_id,
            pitch_semitones=pitch,
        )
        drv.load()
        self._ephemeral_cache[cache_key] = drv
        while len([k for k in self._ephemeral_cache if k[0] == "piper"]) > 2:
            for k in list(self._ephemeral_cache.keys()):
                if k[0] == "piper":
                    self._ephemeral_cache.pop(k, None)
                    break
        return drv

    def synthesize_with_profile(
        self,
        text: str,
        *,
        provider: str,
        voice_id: str,
        fallback_provider: str = "piper",
        fallback_voice_id: str = "es_MX-claude-high|0",
        fish_api_key: str = "",
        allow_fallback: bool = True,
        apply_rvc_on_fallback: bool = True,
    ) -> tuple[bytes, int, int, int, bool, str]:
        """Sintetiza usando un perfil de voz con fallback offline automático opcional."""
        try:
            drv = self._build_ephemeral_driver(provider, voice_id, fish_api_key=fish_api_key)
            pcm, sw, ch, rate = drv.synthesize_pcm_sync(text)
            if apply_rvc_on_fallback and provider in ("piper", "kokoro") and self._rvc.is_active:
                try:
                    pcm, sw, ch, rate = self._rvc.convert_pcm(pcm, sample_rate=rate, channels=ch, sampwidth=sw)
                except Exception:
                    pass
            return pcm, sw, ch, rate, False, provider
        except Exception as exc:
            if not allow_fallback:
                raise
            logger.warning("Fallo en voz %s (%s); aplicando respaldo local %s.", provider, exc, fallback_provider)
            try:
                fb = self._build_ephemeral_driver(fallback_provider, fallback_voice_id)
                pcm, sw, ch, rate = fb.synthesize_pcm_sync(text)
                used_prov = fallback_provider
            except Exception:
                if self._piper._voice is None:
                    self._piper.load()
                pcm, sw, ch, rate = self._piper.synthesize_pcm_sync(text)
                used_prov = "piper"
            if apply_rvc_on_fallback and self._rvc.is_active:
                try:
                    pcm, sw, ch, rate = self._rvc.convert_pcm(pcm, sample_rate=rate, channels=ch, sampwidth=sw)
                except Exception:
                    pass
            return pcm, sw, ch, rate, True, used_prov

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
            metrics = current_turn()
            if metrics is not None:
                metrics.mark_ttfa()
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

        sentence_regex = re.compile(r"([.!?;\n~]+(?:\s+|$)|,\s+)")

        async def producer() -> None:
            buffer = ""
            first_min = max(6, int(getattr(self.cfg, "first_chunk_min_chars", 10)))
            next_min = max(12, int(getattr(self.cfg, "next_chunk_min_chars", 20)))
            is_first_chunk = True
            try:
                async for chunk in token_or_sentence_stream:
                    if self._interrupted:
                        break
                    if chunk:
                        if buffer and not buffer[-1].isspace() and not chunk[0].isspace():
                            buffer += " "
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
            first_audio_logged = False
            try:
                while True:
                    if self._interrupted:
                        break
                    item = await audio_queue.get()
                    if item is None:
                        break
                    pcm, sw, ch, rate = item
                    if not first_audio_logged:
                        first_audio_logged = True
                        metrics = current_turn()
                        if metrics is not None:
                            metrics.mark_ttfa()
                        logger.info("[PERF] TTS TTFA (stream): %.0fms", (time.perf_counter() - t_stream_start) * 1000.0)
                    if not self._interrupted:
                        await asyncio.to_thread(self._play_pcm_sync, pcm, sw, ch, rate)
            finally:
                self._is_speaking = False
                self._emit_level(0.0)

        t_stream_start = time.perf_counter()

        try:
            await asyncio.gather(producer(), consumer())
        finally:
            self._is_speaking = False
            self._emit_level(0.0)

        return " ".join(collected)
