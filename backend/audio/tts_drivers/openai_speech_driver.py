"""Driver TTS universal para servidores locales estilo OpenAI (/v1/audio/speech) y Fish Audio API.
Soporta Chatterbox-TTS-Server, Qwen3-TTS, AllTalk TTS v2, GPT-SoVITS y Fish Audio (s3-pro / s1).
Decodifica cualquier formato de respuesta (WAV, MP3, Opus, FLAC, PCM) en memoria a 24 kHz mono int16.
"""

from __future__ import annotations

import io
import logging
from pathlib import Path

import av
import httpx
import numpy as np

logger = logging.getLogger(__name__)


def decode_audio_bytes_to_pcm24k(raw_bytes: bytes, hint_format: str | None = None) -> tuple[bytes, int, int, int]:
    """Decodifica bytes de audio comprimido o WAV a PCM s16 mono @ 24000 Hz en memoria."""
    if not raw_bytes:
        raise RuntimeError("El servidor TTS devolvió una respuesta de audio vacía.")

    resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
    pcm_parts: list[bytes] = []
    open_kwargs = {"format": hint_format} if hint_format else {}
    try:
        container = av.open(io.BytesIO(raw_bytes), **open_kwargs)
    except Exception:
        container = av.open(io.BytesIO(raw_bytes))

    with container:
        for frame in container.decode(audio=0):
            for out_frame in resampler.resample(frame):
                arr = out_frame.to_ndarray()
                pcm_parts.append(np.asarray(arr, dtype=np.int16).tobytes())
    for out_frame in resampler.resample(None):
        arr = out_frame.to_ndarray()
        pcm_parts.append(np.asarray(arr, dtype=np.int16).tobytes())

    pcm = b"".join(pcm_parts)
    if not pcm:
        raise RuntimeError("No se pudieron decodificar muestras PCM del audio recibido.")
    return pcm, 2, 1, 24000


class OpenAISpeechDriver:
    """Conecta con cualquier servidor local /v1/audio/speech (Chatterbox, Qwen3-TTS, AllTalk, GPT-SoVITS)."""

    name = "anime_local"

    def __init__(
        self,
        endpoint_url: str = "http://127.0.0.1:8000/v1/audio/speech",
        voice: str = "megumin",
        model: str = "tts-1",
        api_key: str = "",
        speed: float = 1.0,
        ref_audio_path: Path | str | None = None,
        timeout_seconds: float = 45.0,
    ) -> None:
        self.endpoint_url = (endpoint_url or "http://127.0.0.1:8000/v1/audio/speech").strip()
        self.voice = (voice or "default").strip()
        self.model = (model or "tts-1").strip()
        self.api_key = (api_key or "").strip()
        self.speed = float(speed)
        self.ref_audio_path = str(ref_audio_path) if ref_audio_path else ""
        self.timeout_seconds = timeout_seconds

    def load(self) -> None:
        if not self.endpoint_url.startswith(("http://", "https://")):
            raise ValueError(f"URL de TTS Local Anime inválida: {self.endpoint_url}")
        logger.info(
            "Driver TTS Local Anime (/v1/audio/speech) configurado -> %s (voz=%s)",
            self.endpoint_url,
            self.voice,
        )

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        payload: dict[str, object] = {
            "model": self.model,
            "input": text,
            "voice": self.voice,
            "response_format": "wav",
            "speed": self.speed,
        }
        if self.ref_audio_path:
            payload["reference_audio"] = self.ref_audio_path

        is_local = any(h in self.endpoint_url for h in ("127.0.0.1", "localhost"))
        with httpx.Client(timeout=httpx.Timeout(self.timeout_seconds), trust_env=not is_local) as client:
            resp = client.post(self.endpoint_url, json=payload, headers=headers)
            resp.raise_for_status()
            content_type = (resp.headers.get("content-type") or "").lower()
            hint = "mp3" if "mpeg" in content_type or "mp3" in content_type else None
            return decode_audio_bytes_to_pcm24k(resp.content, hint_format=hint)


class FishAudioDriver:
    """Driver para Fish Audio (https://api.fish.audio/v1/tts o servidor Fish Speech local)."""

    name = "fish_audio"

    def __init__(
        self,
        reference_id: str = "",
        api_key: str = "",
        endpoint_url: str = "https://api.fish.audio/v1/tts",
        model: str = "s1",
        timeout_seconds: float = 30.0,
    ) -> None:
        self.reference_id = (reference_id or "").strip()
        self.api_key = (api_key or "").strip()
        self.endpoint_url = (endpoint_url or "https://api.fish.audio/v1/tts").strip()
        self.model = (model or "s1").strip()
        self.timeout_seconds = timeout_seconds
        self._client: httpx.Client | None = None

    def _get_client(self) -> httpx.Client:
        if self._client is None or self._client.is_closed:
            is_local = any(h in self.endpoint_url for h in ("127.0.0.1", "localhost"))
            self._client = httpx.Client(
                timeout=httpx.Timeout(self.timeout_seconds),
                trust_env=not is_local,
            )
        return self._client

    def load(self) -> None:
        is_cloud = "api.fish.audio" in self.endpoint_url.lower()
        if is_cloud and not self.api_key:
            raise ValueError("Falta API Key de Fish Audio (configúrala en la pestaña Audio).")
        logger.info(
            "Driver Fish Audio listo -> %s (reference_id=%s, model=%s)",
            self.endpoint_url,
            self.reference_id or "default",
            self.model,
        )

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "model": self.model,
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        payload: dict[str, object] = {
            "text": text,
            "format": "mp3",
            "mp3_bitrate": 128,
            "latency": "normal",
            "prosody": {"speed": 1.06},
        }
        if self.reference_id:
            payload["reference_id"] = self.reference_id

        resp = self._get_client().post(self.endpoint_url, json=payload, headers=headers)
        resp.raise_for_status()
        return decode_audio_bytes_to_pcm24k(resp.content, hint_format="mp3")
