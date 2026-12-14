"""Gestión persistente de configuración de usuario (sora_settings.json) con valores autodetectados."""

from __future__ import annotations

import copy
import json
import logging
from pathlib import Path
from typing import Any

from core.environment import detect_hardware_profile, find_first_installed_piper_voice

logger = logging.getLogger(__name__)


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for key, val in override.items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], val)
        else:
            merged[key] = val
    return merged


def build_default_settings(base_dir: Path) -> dict[str, Any]:
    hw = detect_hardware_profile()
    piper_dir = base_dir / "models" / "piper"
    default_voice = find_first_installed_piper_voice(piper_dir)

    return {
        "schema_version": 1,
        "hardware": {
            "tier": hw.tier,
            "gpu_name": hw.gpu_name,
            "vram_mb": hw.vram_mb,
            "ram_gb": hw.ram_gb,
        },
        "ollama": {
            "base_url": "http://127.0.0.1:11434",
            "router_model": hw.recommended_ollama_model,
            "model": hw.recommended_ollama_model,
            "heavy_model": hw.recommended_ollama_model,
            "vision_model": hw.recommended_vision_model,
            "num_ctx": hw.recommended_num_ctx,
            "keep_alive": "5m",
            "timeout_seconds": 180.0,
            "max_history_messages": 6,
        },
        "architect": {
            "mode": "local_ollama",
            "local_model": hw.recommended_ollama_model,
            "keep_alive": "5m",
            "api_base_url": "https://api.deepseek.com/v1",
            "api_model": "deepseek-reasoner",
            "api_key_env": "DEEPSEEK_API_KEY",
        },
        "stt": {
            "model": hw.recommended_stt_model,
            "language": "es",
            "device": hw.recommended_stt_device,
            "compute_type": "int8_float16" if hw.recommended_stt_device == "cuda" else "int8",
            "beam_size": 1,
            "silero_sensitivity": 0.35,
            "post_speech_silence_duration": 0.55,
            "min_length_of_recording": 0.55,
            "wake_word_enabled": True,
            "wake_words": ["sora", "zora", "xora", "sohra", "sorah"],
            "followup_window_seconds": 15.0,
            "headphones_mode": False,
        },
        "tts": {
            "engine": "piper",  # "piper" | "edge" | "kokoro" | "anime_local" | "fish_audio"
            "voice": "es_MX-claude-high|0",
            "edge_voice": "es-MX-DaliaNeural",
            "edge_pitch_hz": 8,
            "edge_rate_pct": 5,
            "kokoro_voice": "ef_dora",
            "anime_tts_url": "http://127.0.0.1:8000/v1/audio/speech",
            "anime_tts_voice": "megumin",
            "anime_tts_model": "tts-1",
            "anime_ref_audio": "",
            "fish_api_key": "",
            "fish_voice_id": "",
            "fish_model": "s1",
            "rvc_enabled": False,
            "rvc_model": "",
            "rvc_index": "",
            "rvc_pitch": 0,
            "rvc_api_url": "",
            "first_chunk_min_chars": 10,
            "next_chunk_min_chars": 20,
            "audio_ducking": True,
        },
        "ws": {
            "host": "127.0.0.1",
            "port": 8765,
        },
        "browser": {
            "preferred": "auto",  # "auto" detecta navegador predeterminado del sistema
        },
        "features": {
            "terminal": True,
            "gui_control": True,
            "web_agent": True,
            "vision": True,
            "documents": True,
        },
        "guardian": {
            "ram_threshold": 85.0,
            "poll_interval": 15.0,
            "extra_ides": [],
            "extra_games": [],
        },
        "paths": {
            "workspace_dir": str(base_dir.parent / "workspace_proyectos"),
        },
        "hub": {
            "api_base_url": "http://127.0.0.1:8787",
            "web_base_url": "http://localhost:4321",
        },
    }


def load_or_create_settings(project_root: Path, base_dir: Path) -> dict[str, Any]:
    """Carga sora_settings.json desde project_root; si no existe, lo crea autodetectando hardware."""
    settings_path = project_root / "sora_settings.json"
    defaults = build_default_settings(base_dir)
    if not settings_path.exists():
        try:
            settings_path.write_text(
                json.dumps(defaults, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            logger.info(
                "Perfil de equipo generado en %s (tier=%s, gpu=%s)",
                settings_path.name,
                defaults["hardware"]["tier"],
                defaults["hardware"]["gpu_name"],
            )
        except OSError as exc:
            logger.warning("No se pudo guardar %s: %s", settings_path, exc)
        return defaults

    try:
        raw = json.loads(settings_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return _deep_merge(defaults, raw)
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Error leyendo %s (%s); usando valores autodetectados.", settings_path, exc)
    return defaults


def save_settings(project_root: Path, data: dict[str, Any]) -> None:
    settings_path = project_root / "sora_settings.json"
    settings_path.write_text(
        json.dumps(data, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
