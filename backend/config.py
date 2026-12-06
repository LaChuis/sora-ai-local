"""Configuración centralizada de Sora (asistente virtual local)."""

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
PIPER_MODELS_DIR = MODELS_DIR / "piper"


@dataclass(frozen=True)
class OllamaConfig:
    base_url: str = "http://127.0.0.1:11434"
    # Nivel 0 (Router) y Nivel 1 (Rápido) usan qwen2.5:3b (100% GPU, ~0.65s)
    router_model: str = "qwen2.5:3b"
    model: str = "qwen2.5:3b"
    heavy_model: str = os.environ.get("SORA_HEAVY_MODEL", "qwen2.5:3b")
    vision_model: str = "qwen2.5-vl:7b"
    timeout_seconds: float = 180.0
    keep_alive: str = os.environ.get("OLLAMA_KEEP_ALIVE", "5m")
    num_ctx: int = 2048
    max_history_messages: int = 6
    system_prompt: str = (
        "Eres Sora, una asistente virtual personal 100% local que vive en el escritorio del usuario. "
        "Responde siempre en español natural, directo y breve (máximo 2 o 3 frases cortas cuando converses), "
        "porque tus respuestas se leen en voz alta. No uses markdown, viñetas ni emojis."
    )


@dataclass(frozen=True)
class ArchitectConfig:
    # Modos posibles: "local_ollama", "external_api", "opencode_cli"
    mode: str = os.environ.get("ARCHITECT_MODE", "local_ollama")
    local_model: str = os.environ.get("ARCHITECT_LOCAL_MODEL", "qwen2.5:3b")
    keep_alive: str = "5m"
    api_base_url: str = os.environ.get("ARCHITECT_API_URL", "https://api.deepseek.com/v1")
    api_model: str = os.environ.get("ARCHITECT_API_MODEL", "deepseek-reasoner")
    api_key_env: str = "DEEPSEEK_API_KEY"


@dataclass(frozen=True)
class STTConfig:
    model: str = "small"  # "small" con beam_size=1 es ~4x más rápido que "medium" en CPU
    language: str = "es"
    device: str = "cpu"  # "cpu" deja la VRAM (6 GB) libre para Ollama y 3D
    compute_type: str = "int8"
    beam_size: int = 1
    silero_sensitivity: float = 0.35
    silero_deactivity_detection: bool = False
    post_speech_silence_duration: float = 0.85
    min_length_of_recording: float = 0.65
    spinner: bool = False
    initial_prompt: str = ""
    wake_word_enabled: bool = os.environ.get("WAKE_WORD_ENABLED", "1") == "1"
    wake_words: tuple[str, ...] = ("sora", "zora", "xora", "sohra", "sorah")
    followup_window_seconds: float = 15.0


_VOICE_RAW = os.environ.get("PIPER_VOICE", "es_MX-claude-high|0")
_VOICE_PARTS = _VOICE_RAW.split("|", maxsplit=1)
_VOICE_NAME = _VOICE_PARTS[0]
_VOICE_PITCH = float(_VOICE_PARTS[1]) if len(_VOICE_PARTS) > 1 else 0.0


@dataclass(frozen=True)
class TTSConfig:
    # Voces disponibles en backend/models/piper/:
    # - es_MX-claude-high.onnx (voz femenina)
    # - es_ES-davefx-medium.onnx (voz masculina)
    model_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx"
    config_path: Path = PIPER_MODELS_DIR / f"{_VOICE_NAME}.onnx.json"
    speaker_id: int | None = None
    pitch_semitones: float = _VOICE_PITCH


@dataclass(frozen=True)
class VoiceTimbreConfig:
    enabled: bool = os.environ.get("VOICE_TIMBRE_ENABLED", "0") == "1"
    model_path: Path = BASE_DIR / "models" / "rvc" / "companion_voice.pth"
    index_path: Path = BASE_DIR / "models" / "rvc" / "companion_voice.index"
    pitch_shift: int = int(os.environ.get("VOICE_PITCH_SHIFT", "0"))
    device: str = os.environ.get("VOICE_DEVICE", "cpu")


@dataclass(frozen=True)
class WebSocketConfig:
    host: str = "127.0.0.1"
    port: int = 8765


@dataclass(frozen=True)
class MemoryConfig:
    memory_dir: Path = BASE_DIR / "memory"


@dataclass(frozen=True)
class ToolsConfig:
    workspace_dir: Path = BASE_DIR.parent / "workspace_proyectos"


@dataclass(frozen=True)
class AppConfig:
    ollama: OllamaConfig = OllamaConfig()
    architect: ArchitectConfig = ArchitectConfig()
    stt: STTConfig = STTConfig()
    tts: TTSConfig = TTSConfig()
    timbre: VoiceTimbreConfig = VoiceTimbreConfig()
    ws: WebSocketConfig = WebSocketConfig()
    memory: MemoryConfig = MemoryConfig()
    tools: ToolsConfig = ToolsConfig()


config = AppConfig()
