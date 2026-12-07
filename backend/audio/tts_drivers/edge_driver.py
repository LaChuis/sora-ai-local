"""Driver neuronal en la nube gratuito usando edge-tts + decodificación en memoria con PyAV."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import logging

import av
import numpy as np

logger = logging.getLogger(__name__)


def is_edge_tts_available() -> bool:
    return importlib.util.find_spec("edge_tts") is not None


class EdgeTTSDriver:
    name = "edge"

    def __init__(self, voice: str = "es-MX-DaliaNeural", rate: str = "+5%") -> None:
        self.voice = voice
        self.rate = rate

    def load(self) -> None:
        if not is_edge_tts_available():
            raise ImportError("El paquete opcional 'edge-tts' no está instalado en .venv.")
        logger.info("Driver Edge-TTS listo (voz=%s, rate=%s).", self.voice, self.rate)

    async def _fetch_mp3(self, text: str) -> bytes:
        import edge_tts

        communicate = edge_tts.Communicate(text, voice=self.voice, rate=self.rate)
        chunks: list[bytes] = []
        async for msg in communicate.stream():
            if msg.get("type") == "audio":
                data = msg.get("data")
                if data:
                    chunks.append(data)
        return b"".join(chunks)

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        mp3_bytes = asyncio.run(self._fetch_mp3(text))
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
