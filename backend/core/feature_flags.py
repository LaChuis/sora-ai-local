"""Registro ordenado de Feature Flags para degradación controlada de subsistemas."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

ORDERED_FLAGS: tuple[tuple[str, bool, str], ...] = (
    ("sora_sqlite_store", True, "Persistencia SQLite de Soras, evolución y chat"),
    ("sora_catalog", True, "Catálogo de Cards de arquetipo y matiz"),
    ("sora_standalone_api", True, "Servidor HTTP ligero previo al arranque del bot"),
    ("avatar_importers", True, "Importadores de carpeta, ZIP, UnityPackage y .vrm/.glb/.fbx/Live2D"),
    ("vrm_wizard_preview", True, "Previsualización 3D WebGL dentro del asistente"),
    ("tts_voice_preview", True, "Prueba en vivo de voces locales o remotas"),
    ("fish_audio", True, "Voz personalizada en la nube mediante Fish Audio API"),
    ("evolution_worker", True, "Motor asíncrono de evolución orgánica en segundo plano"),
)


@dataclass
class FeatureFlagRegistry:
    flags: dict[str, bool] = field(default_factory=dict)
    reasons: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for key, default_val, _ in ORDERED_FLAGS:
            self.flags.setdefault(key, default_val)

    def is_enabled(self, key: str) -> bool:
        return bool(self.flags.get(key, False))

    def disable(self, key: str, reason: str = "") -> None:
        self.flags[key] = False
        if reason:
            self.reasons[key] = reason

    def enable(self, key: str) -> None:
        self.flags[key] = True
        self.reasons.pop(key, None)

    def as_dict(self) -> dict[str, Any]:
        return {
            "order": [k for k, _, _ in ORDERED_FLAGS],
            "flags": dict(self.flags),
            "reasons": dict(self.reasons),
        }
