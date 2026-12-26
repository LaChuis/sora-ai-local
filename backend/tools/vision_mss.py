"""Superpoder Visión (Fase 4): captura de pantalla con mss y análisis local en Ollama."""

from __future__ import annotations

import base64
import io
import logging

import httpx
import mss
from PIL import Image

from brain.model_runtime import ModelRuntime

logger = logging.getLogger(__name__)


async def capturar_y_analizar_pantalla(
    pregunta: str,
    ollama_base_url: str,
    vision_model: str,
    monitor_id: int = 1,
    runtime: ModelRuntime | None = None,
) -> str:
    """Captura el monitor indicado con mss y lo analiza con el modelo de visión local."""
    img: Image.Image | None = None
    try:
        with mss.mss() as sct:
            monitors = sct.monitors
            idx = monitor_id if 0 <= monitor_id < len(monitors) else 1
            shot = sct.grab(monitors[idx])
            img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Fallo captura MSS (%s); intentando ImageGrab...", exc)
        from PIL import ImageGrab

        try:
            img = ImageGrab.grab()
        except Exception as exc2:  # noqa: BLE001
            return f"No se pudo capturar la pantalla: {exc2}"

    if img is None:
        return "No se pudo obtener imagen del monitor."

    # Redimensionar si es muy grande para acelerar inferencia en VRAM
    img.thumbnail((1280, 720))
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    b64_img = base64.b64encode(buf.getvalue()).decode("ascii")

    prompt = (
        f"{pregunta.strip()}\n"
        "Responde en español de forma clara y breve (máximo 3 frases sin markdown)."
    )

    url = f"{ollama_base_url.rstrip('/')}/api/chat"
    payload = {
        "model": vision_model,
        "stream": False,
        "keep_alive": "2m",
        "messages": [
            {
                "role": "user",
                "content": prompt,
                "images": [b64_img],
            }
        ],
    }

    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0)) as client:
        try:
            if runtime is None:
                resp = await client.post(url, json=payload)
                if resp.status_code == 404:
                    return (
                        f"El modelo de visión '{vision_model}' no está descargado aún. "
                        f"Ejecuta: ollama pull {vision_model}"
                    )
                resp.raise_for_status()
                return (resp.json().get("message", {}).get("content") or "").strip()
            async with runtime.lease(vision_model):
                resp = await client.post(url, json=payload)
                if resp.status_code == 404:
                    return (
                        f"El modelo de visión '{vision_model}' no está descargado aún. "
                        f"Ejecuta: ollama pull {vision_model}"
                    )
                resp.raise_for_status()
                return (resp.json().get("message", {}).get("content") or "").strip()
        except httpx.HTTPError as exc:
            logger.warning("Error en visión local (%s): %s", vision_model, exc)
            return f"No pude analizar la pantalla con '{vision_model}': {exc}"

