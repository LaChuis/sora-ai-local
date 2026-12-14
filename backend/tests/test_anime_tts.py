"""Pruebas unitarias para los drivers TTS Anime (/v1/audio/speech), Edge pitch y filtro RVC v2 HTTP."""

from __future__ import annotations

import io
import json
import sys
import threading
import unittest
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from audio.rvc_processor import VoiceTimbreConverter
from audio.tts_drivers.edge_driver import format_edge_pitch, format_edge_rate
from audio.tts_drivers.openai_speech_driver import FishAudioDriver, OpenAISpeechDriver


def _make_sine_wav(freq_hz: float = 440.0, rate: int = 22050, duration_s: float = 0.25) -> bytes:
    t = np.linspace(0.0, duration_s, int(rate * duration_s), endpoint=False)
    pcm = (np.sin(2.0 * np.pi * freq_hz * t) * 12000.0).astype(np.int16).tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(pcm)
    return buf.getvalue()


class _MockVoiceHandler(BaseHTTPRequestHandler):
    last_json: dict = {}
    last_headers: dict[str, str] = {}

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path == "/v1/audio/speech":
            _MockVoiceHandler.last_json = json.loads(body.decode("utf-8"))
            wav_bytes = _make_sine_wav(523.25)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.end_headers()
            self.wfile.write(wav_bytes)
            return

        if self.path == "/v1/tts":
            _MockVoiceHandler.last_json = json.loads(body.decode("utf-8"))
            _MockVoiceHandler.last_headers = {key.lower(): value for key, value in self.headers.items()}
            wav_bytes = _make_sine_wav(587.33)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.end_headers()
            self.wfile.write(wav_bytes)
            return

        if self.path == "/rvc/convert":
            wav_bytes = _make_sine_wav(659.25)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.end_headers()
            self.wfile.write(wav_bytes)
            return

        self.send_response(404)
        self.end_headers()


class TestAnimeVoicePipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = HTTPServer(("127.0.0.1", 0), _MockVoiceHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_edge_pitch_and_rate_formatting(self) -> None:
        self.assertEqual(format_edge_pitch(8), "+8Hz")
        self.assertEqual(format_edge_pitch(-5), "-5Hz")
        self.assertEqual(format_edge_pitch("+12Hz"), "+12Hz")
        self.assertEqual(format_edge_rate(5), "+5%")

    def test_openai_speech_driver_decodes_to_24k_pcm(self) -> None:
        drv = OpenAISpeechDriver(
            endpoint_url=f"http://127.0.0.1:{self.port}/v1/audio/speech",
            voice="megumin_latino",
            ref_audio_path="megumin_ref.wav",
        )
        drv.load()
        pcm, sw, ch, rate = drv.synthesize_pcm_sync("Explosión carmesí!")
        self.assertEqual((sw, ch, rate), (2, 1, 24000))
        self.assertGreater(len(pcm), 4000)
        self.assertEqual(_MockVoiceHandler.last_json.get("voice"), "megumin_latino")
        self.assertEqual(_MockVoiceHandler.last_json.get("reference_audio"), "megumin_ref.wav")

    def test_fish_audio_driver_sends_model_auth_and_reference_id(self) -> None:
        drv = FishAudioDriver(
            endpoint_url=f"http://127.0.0.1:{self.port}/v1/tts",
            reference_id="fish-megumin-reference",
            api_key="test-api-key",
            model="s3-pro-free",
        )
        drv.load()
        pcm, sw, ch, rate = drv.synthesize_pcm_sync("¡Hola! Prueba de voz.")
        self.assertEqual((sw, ch, rate), (2, 1, 24000))
        self.assertGreater(len(pcm), 4000)
        self.assertEqual(_MockVoiceHandler.last_headers.get("model"), "s3-pro-free")
        self.assertEqual(_MockVoiceHandler.last_headers.get("authorization"), "Bearer test-api-key")
        self.assertEqual(_MockVoiceHandler.last_json.get("reference_id"), "fish-megumin-reference")

    def test_rvc_http_converter_transforms_pcm(self) -> None:
        raw_in = (np.zeros(4800, dtype=np.int16)).tobytes()
        rvc = VoiceTimbreConverter(
            enabled=True,
            pitch_shift=4,
            api_url=f"http://127.0.0.1:{self.port}/rvc/convert",
        )
        self.assertTrue(rvc.load())
        pcm_out, sw, ch, rate = rvc.convert_pcm(raw_in, sample_rate=24000)
        self.assertEqual((sw, ch, rate), (2, 1, 24000))
        arr = np.frombuffer(pcm_out, dtype=np.int16)
        self.assertGreater(int(np.max(np.abs(arr))), 5000)


if __name__ == "__main__":
    unittest.main()
