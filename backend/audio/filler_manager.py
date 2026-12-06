"""Gestor de muletillas sonoras instantáneas (Fillers) para enmascarar latencia en tareas pesadas."""

from __future__ import annotations

import logging
import random
import wave
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from audio.tts import PiperTTSEngine

logger = logging.getLogger(__name__)

FILLERS_SPEC: dict[str, list[tuple[str, str]]] = {
    "pensando": [
        ("pensando_1", "Mmm, déjame ver..."),
        ("pensando_2", "Un segundito, estoy revisando eso..."),
        ("pensando_3", "A ver, a ver..."),
        ("pensando_4", "Mmm, déjame pensar un momento..."),
    ],
    "programando": [
        ("programando_1", "Dame un momento, lo estoy procesando..."),
        ("programando_2", "Enseguida me encargo de esto..."),
        ("programando_3", "Estoy ejecutando la tarea en el sistema..."),
        ("programando_4", "Revisando y preparando todo, dame un segundo..."),
    ],
}


class FillerManager:
    """Administra y pre-sintetiza los 8 audios cortos en assets/fillers/."""

    def __init__(self, base_dir: Path) -> None:
        self.fillers_dir = base_dir / "assets" / "fillers"
        self.fillers_dir.mkdir(parents=True, exist_ok=True)

    def ensure_fillers(self, tts: PiperTTSEngine) -> None:
        """Verifica que los 8 archivos .wav existan; si no, los sintetiza con Piper en segundo plano."""
        for cat, items in FILLERS_SPEC.items():
            for filename, phrase in items:
                wav_path = self.fillers_dir / f"{filename}.wav"
                if not wav_path.exists():
                    try:
                        pcm, sampwidth, channels, rate = tts._synthesize_pcm_sync(phrase)
                        with wave.open(str(wav_path), "wb") as wf:
                            wf.setnchannels(channels)
                            wf.setsampwidth(sampwidth)
                            wf.setframerate(rate)
                            wf.writeframes(pcm)
                        logger.info("Filler generado: %s -> '%s'", wav_path.name, phrase)
                    except Exception as exc:
                        logger.warning("No se pudo generar filler '%s': %s", phrase, exc)

    def get_filler_path(self, category: str = "pensando") -> Path | None:
        cat_key = "programando" if "program" in category or "web" in category else "pensando"
        items = FILLERS_SPEC.get(cat_key, FILLERS_SPEC["pensando"])
        chosen_id, _ = random.choice(items)
        wav_path = self.fillers_dir / f"{chosen_id}.wav"
        if wav_path.exists():
            return wav_path
        # Fallback si no está el archivo puntual
        existing = list(self.fillers_dir.glob("*.wav"))
        return random.choice(existing) if existing else None

