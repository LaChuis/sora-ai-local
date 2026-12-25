"""Gestión persistente de configuración de usuario (sora_settings.json) con valores autodetectados."""

from __future__ import annotations

import copy
import json
import logging
from pathlib import Path
from typing import Any

from core.environment import detect_hardware_profile, find_first_installed_piper_voice

logger = logging.getLogger(__name__)

# Modelos retirados por licencia no comercial o por nombre de tag incorrecto.
_LEGACY_TEXT_MODELS = {
    "qwen2.5:0.5b",
    "qwen2.5:1.5b",
    "qwen2.5:3b",
    "qwen2.5:7b",
    "qwen2.5:14b",
}
_LEGACY_VISION_MODELS = {
    "qwen2.5-vl:3b",
    "qwen2.5-vl:7b",
    "qwen2.5vl:3b",
}


def _migrate_legacy_settings(settings: dict[str, Any], defaults: dict[str, Any]) -> bool:
    """Sustituye modelos retirados y contextos insuficientes por los valores actuales.

    Devuelve True si se modificó algún valor.
    """
    changed = False
    ollama = settings.get("ollama")
    if isinstance(ollama, dict):
        for key in ("router_model", "model", "heavy_model"):
            if str(ollama.get(key, "")) in _LEGACY_TEXT_MODELS:
                ollama[key] = defaults["ollama"][key]
                changed = True
        if str(ollama.get("vision_model", "")) in _LEGACY_VISION_MODELS:
            ollama["vision_model"] = defaults["ollama"]["vision_model"]
            changed = True
        # P0-4 de la auditoría: tools + system superan 4.096 tokens de contexto.
        if int(ollama.get("num_ctx", 0) or 0) < 6144:
            ollama["num_ctx"] = defaults["ollama"]["num_ctx"]
            changed = True

    architect = settings.get("architect")
    if isinstance(architect, dict):
        if str(architect.get("local_model", "")) in _LEGACY_TEXT_MODELS:
            architect["local_model"] = defaults["architect"]["local_model"]
            changed = True

    if changed:
        settings["schema_version"] = 3
    return changed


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
        "schema_version": 3,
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
            "think": False,
        },
        "ollama_vram": {
            "flash_attention": True,
            "kv_cache_type": "q8_0",
            "max_loaded_models": 1,
            "num_parallel": 1,
            "gpu_overhead_bytes": 1073741824,  # 1 GiB
            "vram_eviction_threshold_percent": 92.0,
            "vram_eviction_cooldown_seconds": 45.0,
            "adaptive_num_ctx": True,
        },
        "architect": {
            "mode": "local_ollama",
            "local_model": hw.recommended_ollama_model,
            "keep_alive": "5m",
            "api_base_url": "https://api.deepseek.com/v1",
            "api_model": "deepseek-reasoner",
            "api_key_env": "DEEPSEEK_API_KEY",
            "think": False,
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
            "engine": "piper",  # "piper" | "kokoro" | "anime_local" | "fish_audio"
            "voice": "es_MX-claude-high|0",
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
            "first_chunk_min_chars": 8,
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
            merged = _deep_merge(defaults, raw)
            if _migrate_legacy_settings(merged, defaults):
                logger.info(
                    "Configuración migrada a modelos/contexto actuales (%s / %s, num_ctx=%s).",
                    merged["ollama"]["model"],
                    merged["ollama"]["vision_model"],
                    merged["ollama"]["num_ctx"],
                )
                try:
                    save_settings(project_root, merged)
                except OSError as exc:
                    logger.warning("No se pudo guardar la migración de %s: %s", settings_path.name, exc)
            return merged
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Error leyendo %s (%s); usando valores autodetectados.", settings_path, exc)
    return defaults


def save_settings(project_root: Path, data: dict[str, Any]) -> None:
    settings_path = project_root / "sora_settings.json"
    settings_path.write_text(
        json.dumps(data, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
