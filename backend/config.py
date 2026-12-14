"""Configuración centralizada de Sora (cargada desde sora_settings.json + overrides de entorno)."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from core.settings import load_or_create_settings

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
MODELS_DIR = BASE_DIR / "models"
PIPER_MODELS_DIR = MODELS_DIR / "piper"


def _load_settings() -> dict[str, Any]:
    return load_or_create_settings(PROJECT_ROOT, BASE_DIR)


_S = _load_settings()
_OL = _S.get("ollama", {})
_AR = _S.get("architect", {})
_ST = _S.get("stt", {})
_TT = _S.get("tts", {})
_WS = _S.get("ws", {})
_BR = _S.get("browser", {})
_FT = _S.get("features", {})
_GD = _S.get("guardian", {})
_PT = _S.get("paths", {})
_HW = _S.get("hardware", {})


@dataclass(frozen=True)
class HardwareSummaryConfig:
    tier: str = str(_HW.get("tier", "medio"))
    gpu_name: str = str(_HW.get("gpu_name", ""))
    vram_mb: int = int(_HW.get("vram_mb", 0))
    ram_gb: float = float(_HW.get("ram_gb", 0.0))


@dataclass(frozen=True)
class OllamaConfig:
    base_url: str = os.environ.get("OLLAMA_BASE_URL", str(_OL.get("base_url", "http://127.0.0.1:11434")))
    router_model: str = os.environ.get("SORA_ROUTER_MODEL", str(_OL.get("router_model", "qwen2.5:3b")))
    model: str = os.environ.get("SORA_FAST_MODEL", str(_OL.get("model", "qwen2.5:3b")))
    heavy_model: str = os.environ.get("SORA_HEAVY_MODEL", str(_OL.get("heavy_model", "qwen2.5:3b")))
    vision_model: str = os.environ.get("SORA_VISION_MODEL", str(_OL.get("vision_model", "qwen2.5-vl:7b")))
    timeout_seconds: float = float(_OL.get("timeout_seconds", 180.0))
    keep_alive: str = os.environ.get("OLLAMA_KEEP_ALIVE", str(_OL.get("keep_alive", "5m")))
    num_ctx: int = int(os.environ.get("SORA_NUM_CTX", str(_OL.get("num_ctx", 4096))))
    max_history_messages: int = int(_OL.get("max_history_messages", 6))
    # P1-12: presupuesto por turno para no encadenar 8 pasos indefinidamente.
    max_turn_seconds: float = float(
        os.environ.get("SORA_MAX_TURN_SECONDS", str(_OL.get("max_turn_seconds", 90.0)))
    )
    max_tokens_per_turn: int = int(
        os.environ.get(
            "SORA_MAX_TOKENS_PER_TURN", str(_OL.get("max_tokens_per_turn", 60000))
        )
    )
    system_prompt: str = (
        "Eres Sora, una asistente virtual personal 100% local que vive en el escritorio del usuario. "
        "Responde siempre en español natural, directo y breve (máximo 2 o 3 frases cortas cuando converses), "
        "porque tus respuestas se leen en voz alta. No uses markdown, viñetas ni emojis."
    )

    def __post_init__(self) -> None:
        # P0-4: system + catálogo de tools ya ronda 4 358 tokens. Por debajo de
        # 8192 Ollama trunca el prompt en silencio; se eleva el mínimo.
        if self.num_ctx < 8192:
            logger.warning(
                "num_ctx=%d es insuficiente para el prompt y las tools; se usa 8192.",
                self.num_ctx,
            )
            object.__setattr__(self, "num_ctx", 8192)


@dataclass(frozen=True)
class ArchitectConfig:
    mode: str = os.environ.get("ARCHITECT_MODE", str(_AR.get("mode", "local_ollama")))
    local_model: str = os.environ.get("ARCHITECT_LOCAL_MODEL", str(_AR.get("local_model", "qwen2.5:3b")))
    keep_alive: str = str(_AR.get("keep_alive", "5m"))
    api_base_url: str = os.environ.get("ARCHITECT_API_URL", str(_AR.get("api_base_url", "https://api.deepseek.com/v1")))
    api_model: str = os.environ.get("ARCHITECT_API_MODEL", str(_AR.get("api_model", "deepseek-reasoner")))
    api_key_env: str = str(_AR.get("api_key_env", "DEEPSEEK_API_KEY"))


@dataclass(frozen=True)
class STTConfig:
    model: str = os.environ.get("STT_MODEL", str(_ST.get("model", "base")))
    language: str = str(_ST.get("language", "es"))
    device: str = os.environ.get("STT_DEVICE", str(_ST.get("device", "cpu")))
    compute_type: str = str(_ST.get("compute_type", "int8"))
    beam_size: int = int(_ST.get("beam_size", 1))
    silero_sensitivity: float = float(_ST.get("silero_sensitivity", 0.35))
    silero_deactivity_detection: bool = False
    post_speech_silence_duration: float = float(_ST.get("post_speech_silence_duration", 0.55))
    min_length_of_recording: float = float(_ST.get("min_length_of_recording", 0.55))
    spinner: bool = False
    initial_prompt: str = ""
    wake_word_enabled: bool = (
        os.environ["WAKE_WORD_ENABLED"] == "1"
        if "WAKE_WORD_ENABLED" in os.environ
        else bool(_ST.get("wake_word_enabled", True))
    )
    wake_words: tuple[str, ...] = tuple(_ST.get("wake_words", ("sora", "zora", "xora", "sohra", "sorah")))
    followup_window_seconds: float = float(_ST.get("followup_window_seconds", 15.0))
    headphones_mode: bool = bool(_ST.get("headphones_mode", False))


_VOICE_RAW = os.environ.get("PIPER_VOICE", str(_TT.get("voice", "es_MX-claude-high|0")))
_VOICE_PARTS = _VOICE_RAW.split("|", maxsplit=1)
_VOICE_NAME = _VOICE_PARTS[0]
_VOICE_PITCH = float(_VOICE_PARTS[1]) if len(_VOICE_PARTS) > 1 else 0.0


@dataclass(frozen=True)
class TTSConfig:
    engine: str = os.environ.get("TTS_ENGINE", str(_TT.get("engine", "piper")))
    model_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx"
    config_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx.json"
    edge_voice: str = os.environ.get("EDGE_TTS_VOICE", str(_TT.get("edge_voice", "es-MX-DaliaNeural")))
    edge_pitch_hz: int = int(_TT.get("edge_pitch_hz", 8))
    edge_rate_pct: int = int(_TT.get("edge_rate_pct", 5))
    kokoro_voice: str = os.environ.get("KOKORO_VOICE", str(_TT.get("kokoro_voice", "ef_dora")))
    anime_tts_url: str = os.environ.get(
        "ANIME_TTS_URL", str(_TT.get("anime_tts_url", "http://127.0.0.1:8000/v1/audio/speech"))
    )
    anime_tts_voice: str = os.environ.get("ANIME_TTS_VOICE", str(_TT.get("anime_tts_voice", "megumin")))
    anime_tts_model: str = str(_TT.get("anime_tts_model", "tts-1"))
    anime_ref_audio: str = str(_TT.get("anime_ref_audio", ""))
    fish_api_key: str = os.environ.get("FISH_API_KEY", str(_TT.get("fish_api_key", "")))
    fish_voice_id: str = os.environ.get("FISH_VOICE_ID", str(_TT.get("fish_voice_id", "")))
    fish_model: str = str(_TT.get("fish_model", "s3-pro-free"))
    rvc_enabled: bool = (
        os.environ["VOICE_TIMBRE_ENABLED"] == "1"
        if "VOICE_TIMBRE_ENABLED" in os.environ
        else bool(_TT.get("rvc_enabled", False))
    )
    rvc_model: str = str(_TT.get("rvc_model", ""))
    rvc_index: str = str(_TT.get("rvc_index", ""))
    rvc_pitch: int = int(os.environ.get("VOICE_PITCH_SHIFT", str(_TT.get("rvc_pitch", 0))))
    rvc_api_url: str = os.environ.get("RVC_API_URL", str(_TT.get("rvc_api_url", "")))
    speaker_id: int | None = None
    pitch_semitones: float = _VOICE_PITCH
    first_chunk_min_chars: int = int(_TT.get("first_chunk_min_chars", 10))
    next_chunk_min_chars: int = int(_TT.get("next_chunk_min_chars", 20))
    audio_ducking: bool = bool(_TT.get("audio_ducking", True))


@dataclass(frozen=True)
class VoiceTimbreConfig:
    enabled: bool = bool(_TT.get("rvc_enabled", os.environ.get("VOICE_TIMBRE_ENABLED", "0") == "1"))
    model_path: Path = (
        Path(_TT["rvc_model"])
        if _TT.get("rvc_model")
        else BASE_DIR / "models" / "rvc" / "companion_voice.pth"
    )
    index_path: Path = (
        Path(_TT["rvc_index"])
        if _TT.get("rvc_index")
        else BASE_DIR / "models" / "rvc" / "companion_voice.index"
    )
    pitch_shift: int = int(os.environ.get("VOICE_PITCH_SHIFT", str(_TT.get("rvc_pitch", 0))))
    api_url: str = os.environ.get("RVC_API_URL", str(_TT.get("rvc_api_url", "")))
    device: str = os.environ.get("VOICE_DEVICE", "auto")


def _ws_allowed_origins() -> tuple[str, ...]:
    raw = os.environ.get("SORA_WS_ALLOWED_ORIGINS", "")
    if raw.strip():
        return tuple(item.strip().lower() for item in raw.split(",") if item.strip())
    return (
        "file://",
        "null",
        "app://sora",
        "http://127.0.0.1",
        "http://localhost",
        "https://127.0.0.1",
        "https://localhost",
    )


@dataclass(frozen=True)
class WebSocketConfig:
    host: str = os.environ.get("SORA_WS_HOST", str(_WS.get("host", "127.0.0.1")))
    port: int = int(os.environ.get("SORA_WS_PORT", str(_WS.get("port", 8765))))
    # Token efímero exigido en el handshake. Si está vacío, el servidor lo
    # genera y lo escribe en ``token_file`` para que Electron lo lea (P0-2).
    token: str = os.environ.get("SORA_WS_TOKEN", "")
    token_file: Path = Path(
        os.environ.get(
            "SORA_WS_TOKEN_FILE", str(PROJECT_ROOT / "runtime" / "ws_token.txt")
        )
    )
    allowed_origins: tuple[str, ...] = field(default_factory=_ws_allowed_origins)
    max_message_bytes: int = int(os.environ.get("SORA_WS_MAX_MESSAGE_BYTES", "1048576"))


@dataclass(frozen=True)
class MemoryConfig:
    memory_dir: Path = BASE_DIR / "memory"


@dataclass(frozen=True)
class ToolsConfig:
    workspace_dir: Path = Path(
        os.environ.get("SORA_WORKSPACE_DIR", str(_PT.get("workspace_dir", BASE_DIR.parent / "workspace_proyectos")))
    )


@dataclass(frozen=True)
class BrowserConfig:
    preferred: str = str(_BR.get("preferred", "auto"))


@dataclass(frozen=True)
class FeaturesConfig:
    terminal: bool = bool(_FT.get("terminal", True))
    gui_control: bool = bool(_FT.get("gui_control", True))
    web_agent: bool = bool(_FT.get("web_agent", True))
    vision: bool = bool(_FT.get("vision", True))
    documents: bool = bool(_FT.get("documents", True))


@dataclass(frozen=True)
class GuardianConfig:
    ram_threshold: float = float(_GD.get("ram_threshold", 85.0))
    poll_interval: float = float(_GD.get("poll_interval", 15.0))
    extra_ides: tuple[str, ...] = tuple(_GD.get("extra_ides", ()))
    extra_games: tuple[str, ...] = tuple(_GD.get("extra_games", ()))
    # P1-11: umbral de VRAM y modelos pesados a descargar de forma selectiva.
    vram_threshold: float = float(
        os.environ.get("SORA_VRAM_THRESHOLD", str(_GD.get("vram_threshold", 92.0)))
    )
    vram_models: tuple[str, ...] = tuple(_GD.get("vram_models", ()))


@dataclass(frozen=True)
class AppConfig:
    hardware: HardwareSummaryConfig = field(default_factory=HardwareSummaryConfig)
    ollama: OllamaConfig = field(default_factory=OllamaConfig)
    architect: ArchitectConfig = field(default_factory=ArchitectConfig)
    stt: STTConfig = field(default_factory=STTConfig)
    tts: TTSConfig = field(default_factory=TTSConfig)
    timbre: VoiceTimbreConfig = field(default_factory=VoiceTimbreConfig)
    ws: WebSocketConfig = field(default_factory=WebSocketConfig)
    memory: MemoryConfig = field(default_factory=MemoryConfig)
    tools: ToolsConfig = field(default_factory=ToolsConfig)
    browser: BrowserConfig = field(default_factory=BrowserConfig)
    features: FeaturesConfig = field(default_factory=FeaturesConfig)
    guardian: GuardianConfig = field(default_factory=GuardianConfig)


config = AppConfig()
