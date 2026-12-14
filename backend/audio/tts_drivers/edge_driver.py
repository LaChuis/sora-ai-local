"""Driver neuronal en la nube gratuito usando edge-tts + decodificación en memoria con PyAV."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import logging

import av
import numpy as np

logger = logging.getLogger(__name__)

EDGE_ANIME_VOICES: tuple[tuple[str, str], ...] = (
    ("es-MX-DaliaNeural", "Dalia (es-MX · Femenina dulce / base ideal anime)"),
    ("es-MX-MarinaNeural", "Marina (es-MX · Femenina juvenil suave)"),
    ("es-AR-ElenaNeural", "Elena (es-AR · Femenina expresiva)"),
    ("es-CO-SalomeNeural", "Salomé (es-CO · Femenina cálida)"),
    ("es-CL-CatalinaNeural", "Catalina (es-CL · Femenina clara)"),
    ("es-ES-ElviraNeural", "Elvira (es-ES · Femenina natural)"),
    ("es-VE-PaolaNeural", "Paola (es-VE · Femenina alegre)"),
    ("ja-JP-NanamiNeural", "Nanami (ja-JP · Anime japonés nativo)"),
)


def is_edge_tts_available() -> bool:
    return importlib.util.find_spec("edge_tts") is not None


def format_edge_pitch(pitch_hz: int | str) -> str:
    if isinstance(pitch_hz, str):
        clean = pitch_hz.strip()
        if clean.endswith("Hz") and (clean.startswith("+") or clean.startswith("-")):
            return clean
        try:
            val = int(float(clean.replace("Hz", "").strip()))
        except ValueError:
            val = 0
    else:
        val = int(pitch_hz)
    val = max(-40, min(50, val))
    return f"{val:+d}Hz"


def format_edge_rate(rate_pct: int | str) -> str:
    if isinstance(rate_pct, str):
        clean = rate_pct.strip()
        if clean.endswith("%") and (clean.startswith("+") or clean.startswith("-")):
            return clean
        try:
            val = int(float(clean.replace("%", "").strip()))
        except ValueError:
            val = 5
    else:
        val = int(rate_pct)
    val = max(-40, min(60, val))
    return f"{val:+d}%"


class EdgeTTSDriver:
    name = "edge"

    def __init__(
        self,
        voice: str = "es-MX-DaliaNeural",
        rate: str | int = "+5%",
        pitch: str | int = "+0Hz",
    ) -> None:
        self.voice = (voice or "es-MX-DaliaNeural").strip()
        self.rate = format_edge_rate(rate)
        self.pitch = format_edge_pitch(pitch)

    def load(self) -> None:
        if not is_edge_tts_available():
            raise ImportError("El paquete opcional 'edge-tts' no está instalado en .venv.")
        logger.info("Driver Edge-TTS listo (voz=%s, rate=%s, pitch=%s).", self.voice, self.rate, self.pitch)

    async def _fetch_mp3(self, text: str) -> bytes:
        import edge_tts

        communicate = edge_tts.Communicate(text, voice=self.voice, rate=self.rate, pitch=self.pitch)
        chunks: list[bytes] = []
        async for msg in communicate.stream():
            if msg.get("type") == "audio":
                data = msg.get("data")
                if data:
                    chunks.append(data)
        return b"".join(chunks)

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        loop = asyncio.new_event_loop()
        try:
            mp3_bytes = loop.run_until_complete(self._fetch_mp3(text))
        finally:
            loop.close()

        if not mp3_bytes:
            raise RuntimeError("edge-tts no devolvió bytes de audio.")

        resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
        pcm_parts: list[bytes] = []
        with av.open(io.BytesIO(mp3_bytes), format="mp3") as container:
            for frame in container.decode(audio=0):
                for out_frame in resampler.resample(frame):
                    arr = out_frame.to_ndarray()
                    pcm_parts.append(np.asarray(arr, dtype=np.int16).tobytes())
        for out_frame in resampler.resample(None):
            arr = out_frame.to_ndarray()
            pcm_parts.append(np.asarray(arr, dtype=np.int16).tobytes())

        return b"".join(pcm_parts), 2, 1, 24000
