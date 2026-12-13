"""Módulo de conversión de timbre de voz en tiempo real (RVC v2).
Convierte la señal PCM generada por Edge-TTS, Kokoro o Piper al timbre del personaje (.pth/.index):
1. Modo Servidor HTTP RVC local (microservicio FastAPI, AllTalk RVC, Applio API) -> 0 conflictos en Python 3.12.
2. Modo en memoria con `rvc_python` (CUDA en RTX 2060 ~1.5 GB VRAM o CPU) si está instalado.
"""

from __future__ import annotations

import base64
import importlib.util
import io
import logging
import tempfile
import wave
from pathlib import Path
from typing import Any

import httpx

from audio.tts_drivers.openai_speech_driver import decode_audio_bytes_to_pcm24k

logger = logging.getLogger(__name__)


def _pcm_to_wav_bytes(pcm_bytes: bytes, sample_rate: int, channels: int = 1, sampwidth: int = 2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sampwidth)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _detect_default_device(preferred: str = "auto") -> str:
    pref = (preferred or "auto").strip().lower()
    if pref in ("cpu", "cuda", "cuda:0"):
        return "cuda:0" if pref == "cuda" else pref
    try:
        if importlib.util.find_spec("torch") is not None:
            import torch

            if torch.cuda.is_available():
                return "cuda:0"
    except Exception:
        pass
    return "cpu"


def list_installed_rvc_models(rvc_dir: Path) -> list[dict[str, Any]]:
    """Escanea backend/models/rvc/ buscando modelos .pth y su .index opcional."""
    rvc_dir.mkdir(parents=True, exist_ok=True)
    models: list[dict[str, Any]] = []
    index_files = list(rvc_dir.rglob("*.index"))
    for pth in sorted(rvc_dir.rglob("*.pth")):
        stem_lower = pth.stem.lower()
        matched_index = ""
        for idx_file in index_files:
            if idx_file.parent == pth.parent and (
                stem_lower in idx_file.stem.lower() or idx_file.stem.lower() in stem_lower
            ):
                matched_index = str(idx_file)
                break
        if not matched_index:
            same_dir = [i for i in index_files if i.parent == pth.parent]
            if len(same_dir) == 1:
                matched_index = str(same_dir[0])
        models.append(
            {
                "id": pth.stem,
                "filename": pth.name,
                "path": str(pth),
                "index_path": matched_index,
                "size_mb": round(pth.stat().st_size / (1024 * 1024), 1),
            }
        )
    return models


class VoiceTimbreConverter:
    """Filtro RVC v2 post-TTS para transformar el timbre plano al de un personaje."""

    def __init__(
        self,
        model_path: Path | None = None,
        index_path: Path | None = None,
        pitch_shift: int = 0,
        device: str = "auto",
        enabled: bool = False,
        api_url: str = "",
        f0_method: str = "rmvpe",
        index_rate: float = 0.75,
    ) -> None:
        self.model_path = model_path
        self.index_path = index_path
        self.pitch_shift = int(pitch_shift)
        self.device = _detect_default_device(device)
        self.enabled = bool(enabled)
        self.api_url = (api_url or "").strip()
        self.f0_method = (f0_method or "rmvpe").strip()
        self.index_rate = float(index_rate)
        self._rvc_instance: Any = None
        self._mode: str = "off"  # "off" | "http" | "local"

    @property
    def is_active(self) -> bool:
        return self.enabled and self._mode in ("http", "local")

    def load(self) -> bool:
        """Activa el filtro RVC por HTTP local o cargando el .pth en memoria una sola vez."""
        self._mode = "off"
        self._rvc_instance = None
        if not self.enabled:
            return False

        # Prioridad 1: Microservicio HTTP RVC v2 configurado (ej. http://127.0.0.1:7897/convert)
        if self.api_url.startswith(("http://", "https://")):
            self._mode = "http"
            logger.info(
                "Filtro RVC v2 HTTP activo -> %s (modelo=%s, pitch=%+d st)",
                self.api_url,
                self.model_path.name if self.model_path else "server-default",
                self.pitch_shift,
            )
            return True

        # Prioridad 2: Inferencia local en memoria con rvc_python
        if self.model_path is None or not self.model_path.exists():
            logger.warning(
                "Filtro RVC activado, pero no hay servidor HTTP ni archivo .pth en '%s'. Usando voz base.",
                self.model_path,
            )
            return False

        try:
            if importlib.util.find_spec("rvc_python") is None:
                logger.warning(
                    "Modelo RVC '%s' detectado, pero 'rvc_python' no está instalado y no se configuró URL HTTP RVC. "
                    "Configura la URL de tu servidor RVC local o instala rvc-python.",
                    self.model_path.name,
                )
                return False

            from rvc_python.infer import RVCInference

            logger.info("Cargando modelo RVC '%s' en %s...", self.model_path.name, self.device)
            rvc = RVCInference(device=self.device)
            rvc.load_model(str(self.model_path))
            if hasattr(rvc, "set_params"):
                params: dict[str, Any] = {
                    "f0method": self.f0_method,
                    "f0up_key": self.pitch_shift,
                    "index_rate": self.index_rate,
                }
                if self.index_path and self.index_path.exists():
                    params["index_path"] = str(self.index_path)
                rvc.set_params(**params)
            self._rvc_instance = rvc
            self._mode = "local"
            logger.info("Modelo RVC v2 cargado en memoria (%s).", self.device)
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("No se pudo inicializar RVC local (%s); usando voz base.", exc)
            return False

    def convert_pcm(
        self,
        pcm_bytes: bytes,
        sample_rate: int = 24000,
        channels: int = 1,
        sampwidth: int = 2,
    ) -> tuple[bytes, int, int, int]:
        """Transforma el timbre del PCM y devuelve (pcm, sampwidth, channels, sample_rate)."""
        if not self.is_active or not pcm_bytes:
            return pcm_bytes, sampwidth, channels, sample_rate

        if self._mode == "http":
            return self._convert_via_http(pcm_bytes, sample_rate, channels, sampwidth)
        if self._mode == "local" and self._rvc_instance is not None:
            return self._convert_via_local_rvc(pcm_bytes, sample_rate, channels, sampwidth)
        return pcm_bytes, sampwidth, channels, sample_rate

    def _convert_via_http(
        self,
        pcm_bytes: bytes,
        sample_rate: int,
        channels: int,
        sampwidth: int,
    ) -> tuple[bytes, int, int, int]:
        wav_in = _pcm_to_wav_bytes(pcm_bytes, sample_rate, channels, sampwidth)
        model_name = self.model_path.stem if self.model_path else ""
        index_str = str(self.index_path) if self.index_path and self.index_path.exists() else ""

        is_local = any(h in self.api_url for h in ("127.0.0.1", "localhost"))
        try:
            with httpx.Client(timeout=httpx.Timeout(30.0), trust_env=not is_local) as client:
                # Intentar multipart estándar (/convert o /rvc) aceptado por microservicios FastAPI RVC
                files = {"audio": ("speech.wav", wav_in, "audio/wav")}
                data = {
                    "pitch": str(self.pitch_shift),
                    "f0_up_key": str(self.pitch_shift),
                    "f0_method": self.f0_method,
                    "model_name": model_name,
                    "model_path": str(self.model_path) if self.model_path else "",
                    "index_path": index_str,
                    "index_rate": str(self.index_rate),
                }
                resp = client.post(self.api_url, data=data, files=files)
                if resp.status_code == 415 or resp.status_code == 422:
                    # Fallback JSON base64 (rvc-python API server: POST /convert con audio_data base64)
                    b64_payload = {
                        "audio_data": base64.b64encode(wav_in).decode("ascii"),
                        "f0_up_key": self.pitch_shift,
                        "f0_method": self.f0_method,
                        "index_rate": self.index_rate,
                        "model_name": model_name,
                    }
                    resp = client.post(self.api_url, json=b64_payload)

                resp.raise_for_status()
                ctype = (resp.headers.get("content-type") or "").lower()
                if "application/json" in ctype:
                    body = resp.json()
                    b64_out = body.get("audio") or body.get("audio_data") or body.get("wav")
                    if not b64_out:
                        raise RuntimeError("Respuesta JSON del servidor RVC no contiene campo 'audio'.")
                    raw_out = base64.b64decode(b64_out)
                else:
                    raw_out = resp.content
                return decode_audio_bytes_to_pcm24k(raw_out)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Fallo en servidor RVC HTTP (%s); reproduciendo voz base sin filtro.", exc)
            return pcm_bytes, sampwidth, channels, sample_rate

    def _convert_via_local_rvc(
        self,
        pcm_bytes: bytes,
        sample_rate: int,
        channels: int,
        sampwidth: int,
    ) -> tuple[bytes, int, int, int]:
        wav_in = _pcm_to_wav_bytes(pcm_bytes, sample_rate, channels, sampwidth)
        in_path: Path | None = None
        out_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f_in:
                f_in.write(wav_in)
                in_path = Path(f_in.name)
            out_path = in_path.with_name(f"{in_path.stem}_rvc.wav")

            if hasattr(self._rvc_instance, "set_params"):
                self._rvc_instance.set_params(f0up_key=self.pitch_shift, f0method=self.f0_method)
            self._rvc_instance.infer_file(str(in_path), str(out_path))
            raw_out = out_path.read_bytes()
            return decode_audio_bytes_to_pcm24k(raw_out)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Error en inferencia RVC local (%s); usando audio base.", exc)
            return pcm_bytes, sampwidth, channels, sample_rate
        finally:
            for p in (in_path, out_path):
                if p is not None:
                    try:
                        p.unlink(missing_ok=True)
                    except Exception:
                        pass
