"""Configuración centralizada de Sora (cargada desde sora_settings.json + overrides de entorno)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from core.settings import load_or_create_settings

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
MODELS_DIR = BASE_DIR / "models"
PIPER_MODELS_DIR = MODELS_DIR / "piper"


def _load_settings() -> dict[str, Any]:
    return load_or_create_settings(PROJECT_ROOT, BASE_DIR)


def _secret_or_setting(secret_name: str, fallback: str) -> str:
    """Lee un secreto del almacén cifrado (DPAPI) antes de caer al JSON de ajustes."""
    try:
        from integrations.secrets import SecretStore

        value = SecretStore().get(secret_name)
        if value:
            return value
    except Exception:
        pass
    return fallback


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
_HWP = _S.get("hardware_profiler", {})
if not isinstance(_HWP, dict):
    _HWP = {}
_OV = _S.get("ollama_vram", {})
if not isinstance(_OV, dict):
    _OV = {}


@dataclass(frozen=True)
class HardwareSummaryConfig:
    tier: str = str(_HW.get("tier", "medio"))
    gpu_name: str = str(_HW.get("gpu_name", ""))
    vram_mb: int = int(_HW.get("vram_mb", 0))
    ram_gb: float = float(_HW.get("ram_gb", 0.0))


@dataclass(frozen=True)
class OllamaConfig:
    base_url: str = os.environ.get("OLLAMA_BASE_URL", str(_OL.get("base_url", "http://127.0.0.1:11434")))
    router_model: str = os.environ.get("SORA_ROUTER_MODEL", str(_OL.get("router_model", "qwen3:4b")))
    model: str = os.environ.get("SORA_FAST_MODEL", str(_OL.get("model", "qwen3:4b")))
    heavy_model: str = os.environ.get("SORA_HEAVY_MODEL", str(_OL.get("heavy_model", "qwen3:4b")))
    vision_model: str = os.environ.get("SORA_VISION_MODEL", str(_OL.get("vision_model", "qwen2.5-vl:7b")))
    timeout_seconds: float = float(_OL.get("timeout_seconds", 180.0))
    keep_alive: str = os.environ.get("OLLAMA_KEEP_ALIVE", str(_OL.get("keep_alive", "5m")))
    num_ctx: int = int(os.environ.get("SORA_NUM_CTX", str(_OL.get("num_ctx", 4096))))
    max_history_messages: int = int(_OL.get("max_history_messages", 6))
    system_prompt: str = (
        "Eres Sora, una asistente virtual personal 100% local que vive en el escritorio del usuario. "
        "Responde siempre en español natural, directo y breve (máximo 2 o 3 frases cortas cuando converses), "
        "porque tus respuestas se leen en voz alta. No uses markdown, viñetas ni emojis."
    )


@dataclass(frozen=True)
class ArchitectConfig:
    mode: str = os.environ.get("ARCHITECT_MODE", str(_AR.get("mode", "local_ollama")))
    local_model: str = os.environ.get("ARCHITECT_LOCAL_MODEL", str(_AR.get("local_model", "qwen3:4b")))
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
    engine: str = (
        lambda e: "piper" if e == "edge" else e
    )(os.environ.get("TTS_ENGINE", str(_TT.get("engine", "piper"))).strip().lower())
    model_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx"
    config_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx.json"
    kokoro_voice: str = os.environ.get("KOKORO_VOICE", str(_TT.get("kokoro_voice", "ef_dora")))
    anime_tts_url: str = os.environ.get(
        "ANIME_TTS_URL", str(_TT.get("anime_tts_url", "http://127.0.0.1:8000/v1/audio/speech"))
    )
    anime_tts_voice: str = os.environ.get("ANIME_TTS_VOICE", str(_TT.get("anime_tts_voice", "megumin")))
    anime_tts_model: str = str(_TT.get("anime_tts_model", "tts-1"))
    anime_ref_audio: str = str(_TT.get("anime_ref_audio", ""))
    fish_api_key: str = os.environ.get("FISH_API_KEY") or _secret_or_setting(
        "tts:fish_api_key", str(_TT.get("fish_api_key", ""))
    )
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
    first_chunk_min_chars: int = int(_TT.get("first_chunk_min_chars", 8))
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


@dataclass(frozen=True)
class WebSocketConfig:
    host: str = os.environ.get("SORA_WS_HOST", str(_WS.get("host", "127.0.0.1")))
    port: int = int(os.environ.get("SORA_WS_PORT", str(_WS.get("port", 8765))))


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


@dataclass(frozen=True)
class HardwareProfilerConfig:
    active_interval: float = float(
        os.environ.get("SORA_HW_PROFILER_ACTIVE_INTERVAL", str(_HWP.get("active_interval", 5.0)))
    )
    idle_interval: float = float(
        os.environ.get("SORA_HW_PROFILER_IDLE_INTERVAL", str(_HWP.get("idle_interval", 30.0)))
    )
    gpu_refresh_interval: float = float(
        os.environ.get("SORA_HW_PROFILER_GPU_INTERVAL", str(_HWP.get("gpu_refresh_interval", 90.0)))
    )
    report_interval: float = float(
        os.environ.get("SORA_HW_PROFILER_REPORT_INTERVAL", str(_HWP.get("report_interval", 60.0)))
    )
    ollama_timeout: float = float(
        os.environ.get("SORA_HW_PROFILER_OLLAMA_TIMEOUT", str(_HWP.get("ollama_timeout", 1.5)))
    )
    command_timeout: float = float(
        os.environ.get("SORA_HW_PROFILER_COMMAND_TIMEOUT", str(_HWP.get("command_timeout", 5.0)))
    )
    alert_cooldown: float = float(
        os.environ.get("SORA_HW_PROFILER_ALERT_COOLDOWN", str(_HWP.get("alert_cooldown", 300.0)))
    )
    error_backoff: float = float(
        os.environ.get("SORA_HW_PROFILER_ERROR_BACKOFF", str(_HWP.get("error_backoff", 2.0)))
    )
    max_interval: float = float(
        os.environ.get("SORA_HW_PROFILER_MAX_INTERVAL", str(_HWP.get("max_interval", 120.0)))
    )
    error_backoff_threshold: int = int(
        os.environ.get("SORA_HW_PROFILER_ERROR_THRESHOLD", str(_HWP.get("error_backoff_threshold", 3)))
    )


@dataclass(frozen=True)
class OllamaVramConfig:
    flash_attention: bool = (
        os.environ.get("OLLAMA_FLASH_ATTENTION", "1" if _OV.get("flash_attention", True) else "0")
        .strip()
        .lower()
        in {"1", "true", "yes", "on"}
    )
    kv_cache_type: str = os.environ.get("OLLAMA_KV_CACHE_TYPE", str(_OV.get("kv_cache_type", "q8_0")))
    max_loaded_models: int = int(
        os.environ.get("OLLAMA_MAX_LOADED_MODELS", str(_OV.get("max_loaded_models", 1)))
    )
    num_parallel: int = int(os.environ.get("OLLAMA_NUM_PARALLEL", str(_OV.get("num_parallel", 1)))
    )
    gpu_overhead_bytes: int = int(
        os.environ.get("OLLAMA_GPU_OVERHEAD", str(_OV.get("gpu_overhead_bytes", 1073741824)))
    )
    vram_eviction_threshold_percent: float = float(
        os.environ.get(
            "SORA_VRAM_EVICTION_THRESHOLD",
            str(_OV.get("vram_eviction_threshold_percent", 92.0)),
        )
    )
    vram_eviction_cooldown_seconds: float = float(
        os.environ.get(
            "SORA_VRAM_EVICTION_COOLDOWN",
            str(_OV.get("vram_eviction_cooldown_seconds", 45.0)),
        )
    )
    adaptive_num_ctx: bool = (
        os.environ.get("SORA_ADAPTIVE_NUM_CTX", "1" if _OV.get("adaptive_num_ctx", True) else "0")
        .strip()
        .lower()
        in {"1", "true", "yes", "on"}
    )


@dataclass(frozen=True)
class AppConfig:
    hardware: HardwareSummaryConfig = field(default_factory=HardwareSummaryConfig)
    hardware_profiler: HardwareProfilerConfig = field(default_factory=HardwareProfilerConfig)
    ollama: OllamaConfig = field(default_factory=OllamaConfig)
    ollama_vram: OllamaVramConfig = field(default_factory=OllamaVramConfig)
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
