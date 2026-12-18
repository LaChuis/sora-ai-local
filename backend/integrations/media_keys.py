"""Integración ligera de teclas multimedia de Windows (sin autenticación)."""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Callable
from typing import Any

from integrations.base import ToolPolicy, ToolSpec

logger = logging.getLogger(__name__)

_VK_CODES: dict[str, int] = {
    "reproducir_pausa": 0xB3,
    "siguiente": 0xB0,
    "anterior": 0xB1,
    "detener": 0xB2,
    "subir_volumen": 0xAF,
    "bajar_volumen": 0xAE,
    "silenciar": 0xAD,
}

_ALIASES: dict[str, str] = {
    "play_pause": "reproducir_pausa",
    "playpause": "reproducir_pausa",
    "reproducir": "reproducir_pausa",
    "pausa": "reproducir_pausa",
    "pause": "reproducir_pausa",
    "next": "siguiente",
    "previous": "anterior",
    "prev": "anterior",
    "stop": "detener",
    "mute": "silenciar",
    "silencio": "silenciar",
    "silenciar": "silenciar",
}

_LABELS: dict[str, str] = {
    "reproducir_pausa": "Reproducir/pausa enviado al reproductor activo.",
    "siguiente": "Siguiente pista enviada al reproductor activo.",
    "anterior": "Pista anterior enviada al reproductor activo.",
    "detener": "Reproducción detenida en el reproductor activo.",
    "subir_volumen": "Volumen subido.",
    "bajar_volumen": "Volumen bajado.",
    "silenciar": "Silencio alternado.",
}


def send_media_key(vk_code: int) -> None:
    """Envía una tecla multimedia virtual en Windows."""
    if os.name != "nt":
        raise RuntimeError("Las teclas multimedia solo están disponibles en Windows.")
    import ctypes

    user32 = ctypes.windll.user32
    keyeventf_keyup = 0x0002
    user32.keybd_event(vk_code, 0, 0, 0)
    user32.keybd_event(vk_code, 0, keyeventf_keyup, 0)


class MediaKeysIntegration:
    id = "media"
    nombre = "Controles multimedia"
    dominios = ("music",)
    requiere_internet = False

    def __init__(self, key_sender: Callable[[int], None] | None = None) -> None:
        self._send = key_sender or send_media_key

    def configurado(self) -> bool:
        return True

    def tools(self) -> list[ToolSpec]:
        schema = {
            "type": "function",
            "function": {
                "name": "control_multimedia",
                "description": (
                    "Controla el reproductor multimedia activo de Windows con teclas multimedia: "
                    "reproducir_pausa, siguiente, anterior, detener, subir_volumen, bajar_volumen o silenciar."
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "accion": {
                            "type": "string",
                            "enum": list(_VK_CODES.keys()),
                            "description": "Acción multimedia a ejecutar.",
                        }
                    },
                    "required": ["accion"],
                },
            },
        }
        return [
            ToolSpec(
                name="control_multimedia",
                schema=schema,
                policy=ToolPolicy.WRITE,
                confirmar=False,
                timeout=3.0,
            )
        ]

    async def start(self, emit) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def execute(self, tool: str, args: dict[str, Any]) -> str:
        if tool != "control_multimedia":
            return f"Herramienta desconocida en controles multimedia: {tool}"
        accion = str(args.get("accion") or "").strip().lower()
        accion = _ALIASES.get(accion, accion)
        vk = _VK_CODES.get(accion)
        if vk is None:
            return (
                "Acción multimedia no reconocida. Usa reproducir_pausa, siguiente, anterior, detener, "
                "subir_volumen, bajar_volumen o silenciar."
            )
        try:
            self._send(vk)
        except Exception as exc:  # noqa: BLE001
            return f"No se pudo enviar la tecla multimedia: {exc}"
        return _LABELS[accion]

    def estado(self) -> dict[str, Any]:
        return {"conectado": True, "detalles": {"teclas": "Windows multimedia (sin autenticación)"}}

    def tool_hints(self) -> tuple[str, ...]:
        return ("multimedia", "volumen", "silenciar", "silencio", "reproductor", "pausa", "pausar")

    def fast_intent(self, text: str):
        low = text.strip().lower().rstrip("?.! ")
        low = re.sub(r"^(?:oye\s+sora|hey\s+sora|sora)[\s,]+", "", low)
        if re.fullmatch(r"(?:sube(?:r)?\s+el\s+volumen|subir\s+volumen)", low):
            return ("control_multimedia", {"accion": "subir_volumen"}, "asentir")
        if re.fullmatch(r"(?:baja(?:r)?\s+el\s+volumen|bajar\s+volumen)", low):
            return ("control_multimedia", {"accion": "bajar_volumen"}, "asentir")
        if re.fullmatch(r"(?:silencia|silenciar|quita\s+el\s+sonido)", low):
            return ("control_multimedia", {"accion": "silenciar"}, "asentir")
        if re.fullmatch(
            r"(?:pausa|pausar|pausa\s+la\s+m[uú]sica|pausa\s+la\s+canci[oó]n|pausa\s+spotify)",
            low,
        ):
            return ("control_multimedia", {"accion": "reproducir_pausa"}, "asentir")
        if re.fullmatch(r"(?:reanuda|reanudar|sigue|contin[uú]a)(?:\s+la\s+m[uú]sica)?", low):
            return ("control_multimedia", {"accion": "reproducir_pausa"}, "alegre")
        if re.fullmatch(
            r"(?:siguiente\s+canci[oó]n|siguiente\s+tema|pasa\s+(?:la\s+|de\s+)?canci[oó]n|"
            r"cambia\s+(?:la\s+|de\s+)?canci[oó]n)",
            low,
        ):
            return ("control_multimedia", {"accion": "siguiente"}, "asentir")
        if re.fullmatch(
            r"(?:canci[oó]n\s+anterior|regresa\s+(?:la\s+)?canci[oó]n|vuelve\s+a\s+la\s+canci[oó]n\s+anterior)",
            low,
        ):
            return ("control_multimedia", {"accion": "anterior"}, "asentir")
        return None
