"""Gestor del estado sentimental persistente y memoria de compañera virtual (Sora Companion)."""

from __future__ import annotations

import atexit
import json
import logging
import time
from datetime import datetime
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_COMPANION_STATE: dict[str, Any] = {
    "affection": 50,
    "mood": "alegre",
    "energy": 90,
    "lastInteraction": "",
    "userMemories": [],
}


class CompanionStore:
    """Administra el afecto, humor, energía y recuerdos clave con persistencia local."""

    def __init__(self, memory_dir: Path) -> None:
        self.file_path = memory_dir / "companion_state.json"
        self._state: dict[str, Any] = dict(DEFAULT_COMPANION_STATE)
        self._last_save = 0.0
        self._save_interval = 30.0
        self._dirty = False
        self.load()
        atexit.register(self.flush)

    def load(self) -> None:
        if self.file_path.exists():
            try:
                data = json.loads(self.file_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self._state.update(data)
                    logger.info(
                        "Estado sentimental cargado: afecto=%d, humor=%s, energía=%d",
                        self._state.get("affection", 50),
                        self._state.get("mood", "alegre"),
                        self._state.get("energy", 90),
                    )
                    return
            except Exception as exc:
                logger.warning("No se pudo cargar companion_state.json: %s", exc)
        self.save()

    def save(self, force: bool = False) -> None:
        """Persiste con debounce para no escribir el JSON en cada turno (P1-7)."""
        now = time.monotonic()
        if not force and now - self._last_save < self._save_interval:
            self._dirty = True
            return
        try:
            self.file_path.parent.mkdir(parents=True, exist_ok=True)
            self.file_path.write_text(
                json.dumps(self._state, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            self._last_save = now
            self._dirty = False
        except Exception as exc:
            logger.error("Error guardando companion_state.json: %s", exc)

    def flush(self) -> None:
        """Fuerza la escritura pendiente (cierre de app o tests)."""
        if self._dirty or self._last_save == 0.0:
            self.save(force=True)

    @property
    def affection(self) -> int:
        return int(self._state.get("affection", 50))

    @property
    def mood(self) -> str:
        return str(self._state.get("mood", "alegre"))

    @property
    def energy(self) -> int:
        return int(self._state.get("energy", 90))

    @property
    def memories(self) -> list[str]:
        m = self._state.get("userMemories", [])
        return list(m) if isinstance(m, list) else []

    def record_interaction(self) -> None:
        self._state["lastInteraction"] = datetime.now().isoformat()
        # Recuperar algo de energía tras interacción positiva
        self._state["energy"] = min(100, self.energy + 2)
        self.save()

    def adjust_affection(self, delta: int, reason: str = "") -> int:
        new_aff = max(0, min(100, self.affection + delta))
        self._state["affection"] = new_aff
        self._state["lastInteraction"] = datetime.now().isoformat()

        if delta > 0:
            if new_aff >= 80:
                self._state["mood"] = "mimada"
            elif new_aff >= 55:
                self._state["mood"] = "alegre"
            else:
                self._state["mood"] = "atenta"
        elif delta < 0:
            if reason == "arrastre_brusco":
                self._state["mood"] = "molesta"
            else:
                self._state["mood"] = "triste"

        logger.info(
            "Afecto modificado (%+d por '%s'): nuevo afecto=%d, humor=%s",
            delta,
            reason,
            new_aff,
            self._state["mood"],
        )
        self.save()
        return new_aff

    def add_user_memory(self, memory_text: str) -> None:
        clean = memory_text.strip()
        if not clean:
            return
        m = self.memories
        if clean not in m:
            m.append(clean)
            if len(m) > 20:
                m = m[-20:]
            self._state["userMemories"] = m
            self.save()
            logger.info("Nuevo recuerdo clave guardado: %s", clean)

    def remove_user_memory(self, memory_text: str) -> None:
        clean = memory_text.strip()
        if not clean:
            return
        m = [item for item in self.memories if item != clean]
        if len(m) != len(self.memories):
            self._state["userMemories"] = m
            self.save()
            logger.info("Recuerdo clave eliminado: %s", clean)

    def set_companion_stats(
        self,
        *,
        affection: int | None = None,
        mood: str | None = None,
        energy: int | None = None,
    ) -> dict[str, Any]:
        if affection is not None:
            self._state["affection"] = max(0, min(100, int(affection)))
        if mood is not None and str(mood).strip():
            self._state["mood"] = str(mood).strip().lower()
        if energy is not None:
            self._state["energy"] = max(0, min(100, int(energy)))
        self._state["lastInteraction"] = datetime.now().isoformat()
        self.save()
        return {
            "affection": self.affection,
            "mood": self.mood,
            "energy": self.energy,
        }

    def get_affection_label(self) -> str:
        aff = self.affection
        if aff >= 80:
            return "Muy apegada / Mimada"
        if aff >= 60:
            return "Cariñosa / Alegre"
        if aff >= 35:
            return "Amigable / Receptiva"
        return "Reservada / Tímida"

    def build_prompt_injection(self) -> str:
        now = datetime.now()
        is_night = now.hour >= 23 or now.hour < 6

        energy_desc = f"{self.energy}/100"
        if is_night and self.energy < 50:
            energy_desc += " (Baja, es de madrugada)"
        elif self.energy > 80:
            energy_desc += " (Alta, muy animada)"

        mem_summary = "; ".join(self.memories) if self.memories else "Ninguno todavía"

        return (
            f"Contexto interno de Sora: [Nivel de afecto: {self.affection}/100 ({self.get_affection_label()}). "
            f"Humor actual: {self.mood.capitalize()}. Energía: {energy_desc}. Recuerdos clave: {mem_summary}]."
        )

    def check_heartbeat_initiative(self, active_window_title: str = "") -> tuple[str, str] | None:
        """Evalúa los 3 disparadores contextuales para tomar iniciativa propia cada 15 min."""
        now = datetime.now()
        last_str = self._state.get("lastInteraction")
        minutes_since_interaction = 999.0
        if last_str:
            try:
                last_dt = datetime.fromisoformat(last_str)
                minutes_since_interaction = (now - last_dt).total_seconds() / 60.0
            except Exception:
                pass

        if minutes_since_interaction < 14.0:
            return None

        # 1. Reloj del Sistema: pasada la 1:00 AM y poca energía
        if (now.hour >= 1 and now.hour < 6) and self.energy < 60:
            self._state["lastInteraction"] = now.isoformat()
            self._state["energy"] = max(10, self.energy - 5)
            self.save()
            return (
                "timida",
                "Oye... ya es bastante tarde, ¿no crees que deberíamos descansar un poquito? Ya son más de la una.",
            )

        # 2. Ventana activa: programación o juegos
        lower_win = (active_window_title or "").lower()
        if any(w in lower_win for w in ("code", "visual studio", "sublime", "pycharm")):
            self._state["lastInteraction"] = now.isoformat()
            self.save()
            return (
                "alegre",
                "Te veo muy concentrado programando. Recuerda tomar un sorbo de agua y estirar la espalda.",
            )
        if any(w in lower_win for w in ("steam", "minecraft", "roblox", "game", "genshin")):
            self._state["lastInteraction"] = now.isoformat()
            self.save()
            return (
                "celebrando",
                "¡Mucho éxito en la partida! Aquí estoy haciéndote compañía.",
            )

        # 3. Inactividad prolongada (> 180 min)
        if minutes_since_interaction > 180.0:
            self._state["lastInteraction"] = now.isoformat()
            self._state["mood"] = "aburrida"
            self.save()
            return (
                "dormida",
                "Zzz... Me quedé un ratito descansando. Avísame si necesitas algo.",
            )

        return None

