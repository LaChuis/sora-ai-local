"""Pruebas para PersonalityStore, integración con MemoryStore/CompanionStore y aplicación de sora_pack."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from memory.memory_store import MemoryStore


class TestPersonalityAndHubPack(unittest.TestCase):
    def test_personality_presets_and_live_system_prompt(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            mem = MemoryStore(Path(tmp))
            st = mem.personality.get_state()
            self.assertEqual(st["assistant_name"], "Sora")
            self.assertEqual(st["archetype"], "cute")

            # Cambiar a tsundere y personalizar nombre/estilo
            updated = mem.personality.update(
                {
                    "preset": "tsundere",
                    "assistant_name": "Miku",
                    "response_style": "corta",
                    "allow_proactive": False,
                }
            )
            self.assertEqual(updated["assistant_name"], "Miku")
            self.assertEqual(updated["archetype"], "tsundere")
            self.assertFalse(updated["allow_proactive"])

            prompt = mem.build_system_prompt("", "hola")
            self.assertIn("Tu nombre es Miku", prompt)
            self.assertIn("arquetipo activo: tsundere", prompt)
            self.assertIn("1 o 2 frases cortas", prompt)

            # Verificar persistencia en disco
            mem2 = MemoryStore(Path(tmp))
            self.assertEqual(mem2.personality.get_state()["assistant_name"], "Miku")
            self.assertEqual(mem2.personality.get_state()["archetype"], "tsundere")

    def test_apply_sora_hub_character_card_v3_pack(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            mem = MemoryStore(Path(tmp))
            manifest = {
                "manifest_version": "1.0",
                "pack_id": "11111111-1111-4111-8111-111111111111",
                "slug": "jarvis-hogar",
                "title": "Jarvis Hogar",
                "semver": "1.2.0",
                "mod_type": "sora_pack",
                "card": {
                    "spec": "chara_card_v3",
                    "spec_version": "3.0",
                    "data": {
                        "name": "Jarvis",
                        "description": "Asistente preciso para tu casa y código.",
                        "personality": "Analítico, sereno, confiable.",
                        "scenario": "Estación de trabajo en Windows.",
                        "first_mes": "Sistemas en línea. ¿Qué necesitas?",
                        "system_prompt": "Eres Jarvis, asistente técnico ultra claro.",
                        "extensions": {"sora_archetype": "custom"},
                    },
                },
            }
            res = mem.personality.apply_sora_pack(manifest)
            self.assertEqual(res["assistant_name"], "Jarvis")
            self.assertEqual(res["archetype"], "custom")
            self.assertEqual(res["source_pack"]["slug"], "jarvis-hogar")
            prompt = mem.build_system_prompt("", "abre consola")
            self.assertIn("Jarvis", prompt)

    def test_companion_memory_removal_and_direct_mood_update(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            mem = MemoryStore(Path(tmp))
            mem.companion.add_user_memory("Le gusta el té verde")
            mem.companion.add_user_memory("Usa RTX 2060")
            self.assertEqual(len(mem.companion.memories), 2)

            mem.companion.remove_user_memory("Le gusta el té verde")
            self.assertEqual(mem.companion.memories, ["Usa RTX 2060"])

            stats = mem.companion.set_companion_stats(affection=85, mood="mimada", energy=70)
            self.assertEqual(stats, {"affection": 85, "mood": "mimada", "energy": 70})


if __name__ == "__main__":
    unittest.main()
