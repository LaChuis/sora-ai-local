"""Pruebas focalizadas del ciclo de vida de Soras: DB, inmutabilidad, fallback TTS, prompts y evolución."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from starlette.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from audio.tts import PiperTTSEngine
from brain.evolution_worker import EvolutionWorker
from brain.personality_catalog import compile_core_dna
from brain.sora_prompt_assembler import assemble_sora_messages, strip_emotion_tag
from config import config
from memory.sora_store import ImmutableSoraError, SoraStore
from server.http_api import create_sora_api_app


class _FakeDriver:
    def __init__(self, name: str, should_fail: bool = False) -> None:
        self.name = name
        self.should_fail = should_fail

    def synthesize_pcm_sync(self, text: str) -> tuple[bytes, int, int, int]:
        if self.should_fail:
            raise RuntimeError(f"Error HTTP simulado en {self.name}")
        return b"\x00\x00" * 1600, 2, 1, 16000


class TestSoraLifecycle(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.user_data = Path(self.tmp.name)
        self.src_vrm = self.user_data / "origin_miku.vrm"
        self.src_vrm.write_bytes(b"glTF_fake_vrm_binary")
        self.store = SoraStore(self.user_data)
        self.tts = PiperTTSEngine(config.tts)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_1_creation_copy_vrm_immutability_403_and_cascade_delete(self) -> None:
        app = create_sora_api_app(self.store, self.tts)
        client = TestClient(app)

        cat = client.get("/soras/catalog")
        self.assertEqual(cat.status_code, 200)
        cat_data = cat.json()
        self.assertEqual(len(cat_data["archetypes"]), 6)
        self.assertEqual(len(cat_data["modifiers"]), 5)
        self.assertIn("flags", cat_data)

        resp = client.post(
            "/soras",
            json={
                "name": "Akane",
                "user_nickname": "Leo",
                "archetype_card": "tsundere",
                "modifier_cards": ["celosa", "sarcastica"],
                "vrm_path": str(self.src_vrm),
                "voice_provider": "fish_audio",
                "voice_id": "ref_123",
                "fallback_voice_provider": "piper",
                "fallback_voice_id": "es_MX-claude-high|0",
            },
        )
        self.assertEqual(resp.status_code, 201)
        sora = resp.json()["sora"]
        self.assertEqual(sora["locked"], 1)

        copied_vrm = Path(sora["vrm_path"])
        self.assertTrue(copied_vrm.is_file())
        self.assertIn("soras", str(copied_vrm))

        # Borrar archivo original NO rompe la copia sellada
        self.src_vrm.unlink()
        self.assertTrue(copied_vrm.is_file())

        # Intentos de editar campos sellados devuelven 403
        for field, val in [
            ("archetype_card", "empalagosa"),
            ("vrm_path", "/otro.vrm"),
            ("voice_provider", "piper"),
            ("voice_id", "otro"),
            ("core_dna_json", "{}"),
        ]:
            patch_resp = client.patch(f"/soras/{sora['id']}", json={field: val})
            self.assertEqual(patch_resp.status_code, 403)
            with self.assertRaises(ImmutableSoraError):
                self.store.update_sora(sora["id"], {field: val})

        # Cascade delete limpia SQLite y carpeta
        del_resp = client.delete(f"/soras/{sora['id']}")
        self.assertEqual(del_resp.status_code, 200)
        self.assertFalse(copied_vrm.parent.exists())
        self.assertIsNone(self.store.get_sora(sora["id"]))

    def test_2_preview_voice_and_greeting_fish_fallback(self) -> None:
        sora = self.store.create_sora(
            name="Kuro",
            user_nickname="Leo",
            archetype_card="burlona",
            source_vrm_path=str(self.src_vrm),
            voice_provider="fish_audio",
            voice_id="bad_ref",
            fallback_voice_provider="piper",
            fallback_voice_id="es_MX-claude-high|0",
        )
        app = create_sora_api_app(self.store, self.tts)
        client = TestClient(app)

        def fake_builder(provider: str, voice_id: str, fish_api_key: str = ""):
            if provider == "fish_audio":
                return _FakeDriver("fish_audio", should_fail=True)
            return _FakeDriver(provider, should_fail=False)

        with patch.object(self.tts, "_build_ephemeral_driver", side_effect=fake_builder):
            # preview-voice con Piper funciona
            prev_ok = client.post(
                "/soras/preview-voice",
                json={"voice_provider": "piper", "voice_id": "es_MX-claude-high|0", "archetype_card": "burlona"},
            )
            self.assertEqual(prev_ok.status_code, 200)
            self.assertTrue(len(prev_ok.json()["audio_base64"]) > 20)

            # preview-voice con Fish Audio fallido reporta error limpio sin fallback
            prev_fail = client.post(
                "/soras/preview-voice",
                json={"voice_provider": "fish_audio", "voice_id": "bad_ref", "fish_api_key": "bad"},
            )
            self.assertGreaterEqual(prev_fail.status_code, 400)
            self.assertFalse(prev_fail.json()["ok"])

            # greeting cae automáticamente a voz local de respaldo si Fish Audio falla
            greet = client.post(f"/soras/{sora['id']}/greeting")
            self.assertEqual(greet.status_code, 200)
            body = greet.json()
            self.assertTrue(body["used_fallback"])
            self.assertEqual(body["active_provider"], "piper")
            self.assertTrue(body["emotion_tag"].startswith("["))
            self.assertTrue(len(body["audio_base64"]) > 20)

    def test_3_prompt_assembler_preserves_dna_and_strips_emotion_tag(self) -> None:
        dna = compile_core_dna("Miku", "Leo", "tsundere", ["dramatica"])
        sora = self.store.create_sora(
            name="Miku",
            user_nickname="Leo",
            archetype_card="tsundere",
            modifier_cards=["dramatica"],
            source_vrm_path=str(self.src_vrm),
            voice_provider="piper",
            voice_id="es_MX-claude-high|0",
        )
        history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"msg_{i}"} for i in range(14)]
        msgs = assemble_sora_messages(
            sora,
            sora["evolution"],
            history,
            "Último mensaje",
            max_history_messages=6,
        )
        self.assertEqual(msgs[0]["role"], "system")
        self.assertIn("Miku", msgs[0]["content"])
        self.assertIn("Leo", msgs[0]["content"])
        # Few-shot intacto tras system
        few_shot_len = len(dna["base_few_shot"])
        self.assertEqual(msgs[1 : 1 + few_shot_len], dna["base_few_shot"])
        # Historial recortado al medio conserva inicio y final + nota efímera + último user
        self.assertEqual(msgs[-2]["role"], "system")
        self.assertEqual(msgs[-1], {"role": "user", "content": "Último mensaje"})

        tag, clean = strip_emotion_tag("  [annoyed] ¡No me mires así! ")
        self.assertEqual(tag, "[annoyed]")
        self.assertEqual(clean, "¡No me mires así!")

    def test_4_evolution_worker_clamps_inertia_and_rule_limits(self) -> None:
        sora = self.store.create_sora(
            name="Sora",
            user_nickname="Leo",
            archetype_card="tsundere",
            source_vrm_path=str(self.src_vrm),
            voice_provider="piper",
            voice_id="es_MX-claude-high|0",
        )
        worker = EvolutionWorker(
            self.store,
            ollama_base_url="http://127.0.0.1:11434",
            model="qwen3:4b",
            num_ctx=4096,
        )

        async def run_evals() -> None:
            initial_aff = sora["evolution"]["axes"]["affection"]
            # Inferido: máximo +-3 aunque LLM pida +40
            ev1 = await worker.evaluate_once(
                sora["id"],
                is_explicit=False,
                llm_override={"trait_deltas": {"affection": 40}},
            )
            self.assertEqual(ev1["axes"]["affection"], min(100, initial_aff + 3))

            # Explícito: máximo +-15 aunque LLM pida -40
            ev2 = await worker.evaluate_once(
                sora["id"],
                is_explicit=True,
                llm_override={"trait_deltas": {"affection": -40}},
            )
            self.assertEqual(ev2["axes"]["affection"], max(0, ev1["axes"]["affection"] - 15))

            # Tope estricto de 8 reglas aprendidas y 4 golden few-shot
            for idx in range(10):
                await worker.evaluate_once(
                    sora["id"],
                    is_explicit=False,
                    llm_override={
                        "new_rule": {"rule": f"Regla {idx}", "confidence": 0.5 + idx * 0.04},
                        "promote_turn_to_few_shot": {"user": f"u{idx}", "assistant": f"[happy] a{idx}"},
                    },
                )
            final_evo = self.store.get_evolution(sora["id"])
            self.assertEqual(len(final_evo["learned_rules"]), 8)
            self.assertEqual(len(final_evo["golden_few_shot"]), 4)
            await worker.close()

        asyncio.run(run_evals())

    def test_5_user_profile_facts_draft_editing_and_seal(self) -> None:
        app = create_sora_api_app(self.store, self.tts)
        client = TestClient(app)

        # Perfil global mutable
        prof_put = client.put(
            "/user-profile",
            json={
                "pronouns": "ella",
                "routine": "Programo por las noches",
                "interests": ["anime", "rust", "café"],
                "avoid_topics": ["spoilers"],
            },
        )
        self.assertEqual(prof_put.status_code, 200)
        self.assertEqual(prof_put.json()["profile"]["pronouns"], "ella")

        # Tope de 15 user_facts con deduplicación
        for i in range(18):
            r = client.post("/user-facts", json={"fact": f"Hecho personal numero {i}"})
            self.assertEqual(r.status_code, 201)
        client.post("/user-facts", json={"fact": "hecho personal numero 17"})  # duplicado case-insensitive
        facts = client.get("/user-facts").json()["facts"]
        self.assertEqual(len(facts), 15)

        # Creación como borrador operable (locked=0) + slider teasing independiente + blueprint
        created = client.post(
            "/soras",
            json={
                "name": "Rin",
                "user_nickname": "Alex",
                "archetype_card": "custom",
                "locked": 0,
                "relationship_role": "Rival hacker",
                "shared_lore": "Compiten por arreglar bugs primero.",
                "response_length": "expressive",
                "custom_persona": {
                    "role_label": "Rival hacker",
                    "speaking_style": "Irónica y veloz",
                    "edginess": "spicy",
                    "energy": "balanced",
                    "axes": {"affection": 55, "teasing": 88, "sarcasm": 20, "patience": 40, "boldness": 75},
                },
                "character_blueprint": {
                    "essence": "Hacker tsundere amante del café.",
                    "speech_quirks": {"catchphrases": ["obvio", "novato"], "allow_roleplay_actions": False},
                    "emotion_triggers": {"[smug]": "Cuando supera tu código"},
                },
                "vrm_path": str(self.src_vrm),
                "voice_provider": "piper",
                "voice_id": "es_MX-claude-high|0",
            },
        )
        self.assertEqual(created.status_code, 201)
        sora = created.json()["sora"]
        self.assertEqual(sora["locked"], 0)
        self.assertEqual(sora["core_dna"]["axes_initial"]["sarcasm"], 20)
        self.assertGreaterEqual(sora["core_dna"]["axes_initial"]["teasing"], 80)

        # Editar borrador mientras locked=0 funciona
        patched = client.patch(
            f"/soras/{sora['id']}",
            json={
                "shared_lore": "Nuevo lore actualizado.",
                "response_length": "normal",
                "axes": {"affection": 77, "teasing": 91},
            },
        )
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(patched.json()["sora"]["core_dna"]["shared_lore"], "Nuevo lore actualizado.")
        self.assertEqual(patched.json()["sora"]["evolution"]["axes"]["teasing"], 91)

        # Ensamblador inyecta [Usuario: ...] y contexto situacional sin roleplay *acciones*
        now = datetime(2026, 12, 13, 22, 15, 0)
        prev = (now - timedelta(minutes=12)).isoformat(timespec="seconds")
        msgs = assemble_sora_messages(
            patched.json()["sora"],
            patched.json()["sora"]["evolution"],
            [{"role": "user", "content": "hola", "created_at": prev}],
            "¿Seguimos?",
            user_profile=self.store.get_user_profile(),
            user_facts=self.store.list_user_facts(limit=10),
            now_dt=now,
        )
        self.assertIn("[Usuario:", msgs[0]["content"])
        self.assertIn("pronombres=ella", msgs[0]["content"])
        self.assertIn("Omitir acciones", msgs[0]["content"])
        self.assertIn("hace 12 min", msgs[-2]["content"])
        self.assertIn("noche", msgs[-2]["content"])

        # EvolutionWorker extrae hechos personales sin pasar el tope de 15
        worker = EvolutionWorker(self.store, "http://127.0.0.1:11434", "qwen3:4b", 4096)
        async def run_fact_eval() -> None:
            await worker.evaluate_once(
                sora["id"],
                llm_override={"new_user_facts": ["Prefiere té verde de noche"]},
            )
            await worker.close()
        asyncio.run(run_fact_eval())
        self.assertTrue(any("Prefiere té verde de noche" in f["fact"] for f in self.store.list_user_facts()))

        # Sellar definitivamente bloquea posteriores PATCH (403)
        sealed = client.post(f"/soras/{sora['id']}/seal")
        self.assertEqual(sealed.status_code, 200)
        self.assertEqual(sealed.json()["sora"]["locked"], 1)
        blocked = client.patch(f"/soras/{sora['id']}", json={"shared_lore": "No debe pasar"})
        self.assertEqual(blocked.status_code, 403)

    def test_6_export_import_privacy_signing_and_tamper_422(self) -> None:
        self.store.update_user_profile(
            {
                "pronouns": "el",
                "routine": "Trabajo en Proyecto Secreto Apollo",
                "interests": ["Criptografía"],
                "avoid_topics": ["Deudas personales"],
            }
        )
        self.store.add_user_fact("Vive en Monterrey cerca de Valle Oriente")
        sora = self.store.create_sora(
            name="Kasumi",
            user_nickname="Rodrigo",
            archetype_card="burlona",
            source_vrm_path=str(self.src_vrm),
            voice_provider="piper",
            voice_id="voz_inexistente|0",
            fallback_voice_provider="piper",
            fallback_voice_id="es_MX-claude-high|0",
            shared_lore="Ayuda a Rodrigo con correo rodrigo@ejemplo.com en C:\\privado\\proyecto",
        )
        self.store.append_chat_message(sora["id"], "user", "SECRETO DEL CHAT QUE NO DEBE EXPORTARSE")
        self.store.apply_evolution_update(
            sora["id"],
            {
                "new_rule": {"rule": "Cuando Rodrigo hable de Proyecto Secreto Apollo bromea", "confidence": 0.9},
                "promote_turn_to_few_shot": {
                    "user": "Rodrigo regresó de Monterrey",
                    "assistant": "[smug] ¿Ya terminaste Proyecto Secreto Apollo, Rodrigo?",
                },
            },
            is_explicit_feedback=True,
        )

        app = create_sora_api_app(self.store, self.tts)
        client = TestClient(app)

        # Autocomplete funciona incluso sin Ollama levantado (respaldo offline estructurado)
        ac = client.post("/soras/autocomplete-persona", json={"description": "Tsundere amante del café"})
        self.assertEqual(ac.status_code, 200)
        self.assertIn("essence", ac.json()["blueprint"])

        # Preparar exportación: nunca filtra chats, correos, rutas ni datos privados
        prep = client.post(f"/soras/{sora['id']}/prepare-export")
        self.assertEqual(prep.status_code, 200)
        dumped_prep = json.dumps(prep.json()["payload"], ensure_ascii=False)
        self.assertNotIn("SECRETO DEL CHAT", dumped_prep)
        self.assertNotIn("rodrigo@ejemplo.com", dumped_prep)
        self.assertNotIn("Proyecto Secreto Apollo", dumped_prep)
        self.assertNotIn("Monterrey", dumped_prep)
        self.assertNotIn("C:\\\\privado", dumped_prep)
        self.assertIn("{{user}}", dumped_prep)

        # Firmar .sora.json y verificar rechazo 422 si se manipula fuera de Sora
        sora_json_path = self.user_data / "kasumi.sora.json"
        sign_res = client.post(
            f"/soras/{sora['id']}/export-sign",
            json={"format": "sora.json", "payload": prep.json()["payload"], "output_path": str(sora_json_path)},
        )
        self.assertEqual(sign_res.status_code, 200)
        self.assertTrue(sora_json_path.is_file())

        # Import preview OK sobre archivo intacto (nota voz inexistente detectada -> fallback)
        imp_ok = client.post("/soras/import-preview", json={"file_path": str(sora_json_path)})
        self.assertEqual(imp_ok.status_code, 200)
        self.assertTrue(imp_ok.json()["resolved_voice"]["used_voice_fallback"])

        # Alterar 1 byte lógico en .sora.json -> HTTP 422 obligatorio
        tampered = json.loads(sora_json_path.read_text(encoding="utf-8"))
        tampered["persona"]["name"] = "EvilHacker"
        tampered_path = self.user_data / "tampered.sora.json"
        tampered_path.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
        imp_bad = client.post("/soras/import-preview", json={"file_path": str(tampered_path)})
        self.assertEqual(imp_bad.status_code, 422)

        # Exportar e importar paquete completo .sorapack ZIP y comprobar rechazo 422 si se altera ZIP
        pack_path = self.user_data / "kasumi.sorapack"
        pack_res = client.post(
            f"/soras/{sora['id']}/export-sign",
            json={"format": "sorapack", "payload": prep.json()["payload"], "output_path": str(pack_path)},
        )
        self.assertEqual(pack_res.status_code, 200)
        self.assertTrue(pack_path.is_file())

        # Confirmar importación sustituye {{user}} por nuevo apodo y usa fallback local
        imp_confirm = client.post(
            "/soras/import-confirm",
            json={"file_path": str(pack_path), "user_nickname": "Sofía", "locked": 0},
        )
        self.assertEqual(imp_confirm.status_code, 201)
        imported_sora = imp_confirm.json()["sora"]
        self.assertEqual(imported_sora["user_nickname"], "Sofía")
        self.assertTrue(imp_confirm.json()["used_voice_fallback"])
        self.assertIn("Sofía", json.dumps(imported_sora["evolution"]["golden_few_shot"], ensure_ascii=False))

        # Alterar manifest/contenido del .sorapack -> 422 antes de extraer
        tampered_pack = self.user_data / "tampered.sorapack"
        with zipfile.ZipFile(pack_path, "r") as zin, zipfile.ZipFile(tampered_pack, "w") as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "model/avatar.vrm":
                    data = b"CORRUPTED_MODEL_BYTES"
                zout.writestr(item.filename, data)
        imp_pack_bad = client.post("/soras/import-preview", json={"file_path": str(tampered_pack)})
        self.assertEqual(imp_pack_bad.status_code, 422)

    def test_7_system_flags_and_arcade_bridge(self) -> None:
        flags_file = self.user_data / "feature_flags.json"
        sora = self.store.create_sora(
            name="Miku",
            user_nickname="Leo",
            archetype_card="burlona",
            source_vrm_path=str(self.src_vrm),
            voice_provider="piper",
            voice_id="es_MX-claude-high|0",
        )
        app = create_sora_api_app(self.store, self.tts, system_flags_path=flags_file)
        client = TestClient(app)

        # Flags iniciales
        fl = client.get("/system/flags")
        self.assertEqual(fl.status_code, 200)
        self.assertTrue(fl.json()["sections"]["minijuegos"])
        self.assertTrue(fl.json()["games"]["minesweeper"])
        self.assertTrue(fl.json()["games"]["poker"])

        # Apagar un juego individual (poker=false) devuelve 403 FEATURE_DISABLED sin afectar los demás
        client.put("/system/flags", json={"games": {"poker": False}})
        poker_blocked = client.post(
            f"/soras/{sora['id']}/game-react",
            json={"game_id": "poker", "event": "game_start", "skip_audio": True},
        )
        self.assertEqual(poker_blocked.status_code, 403)
        self.assertEqual(poker_blocked.json()["code"], "FEATURE_DISABLED")

        # Juego activo (minesweeper=true) reacciona y guarda marcador
        react_ok = client.post(
            f"/soras/{sora['id']}/game-react",
            json={
                "game_id": "minesweeper",
                "event": "mine_exploded",
                "detail": "Pisó mina en clic 2.",
                "skip_audio": True,
            },
        )
        self.assertEqual(react_ok.status_code, 200)
        self.assertTrue(react_ok.json()["text"])
        self.assertTrue(react_ok.json()["emotion_tag"].startswith("["))

        sc = client.post(
            "/games/minesweeper/score",
            json={"sora_id": sora["id"], "winner": "player", "score": 180},
        )
        self.assertEqual(sc.status_code, 200)
        self.assertEqual(sc.json()["scores"]["minesweeper"]["player_wins"], 1)
        self.assertEqual(sc.json()["scores"]["minesweeper"]["best_score"], 180)

        # Apagar toda la sección minijuegos bloquea todas sus rutas con 403
        upd = client.put("/system/flags", json={"sections": {"minijuegos": False}})
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(client.get(f"/games/scores?sora_id={sora['id']}").status_code, 403)
        self.assertEqual(
            client.post(
                f"/soras/{sora['id']}/game-react",
                json={"game_id": "minesweeper", "event": "game_start", "skip_audio": True},
            ).status_code,
            403,
        )

    def test_8_arcade_voice_api_with_offline_rvc_anime_fallback(self) -> None:
        flags_file = self.user_data / "feature_flags_voice.json"
        sora = self.store.create_sora(
            name="Miku",
            user_nickname="Leo",
            archetype_card="burlona",
            source_vrm_path=str(self.src_vrm),
            voice_provider="fish_audio",
            voice_id="anime_ref_01",
            fallback_voice_provider="piper",
            fallback_voice_id="es_MX-claude-high|0",
        )
        app = create_sora_api_app(self.store, self.tts, system_flags_path=flags_file)
        client = TestClient(app)

        # Caso 1: API online funciona
        with patch.object(self.tts, "_build_ephemeral_driver", return_value=_FakeDriver("fish_audio", should_fail=False)):
            ok_api = client.post(
                f"/soras/{sora['id']}/game-react",
                json={"game_id": "minesweeper", "event": "game_start"},
            )
            self.assertEqual(ok_api.status_code, 200)
            self.assertFalse(ok_api.json()["used_fallback"])
            self.assertEqual(ok_api.json()["active_provider"], "fish_audio")
            self.assertTrue(len(ok_api.json()["audio_base64"]) > 20)

        # Caso 2: Sin internet / fallo de Fish Audio -> cae a voz local y pasa por RVC anime si está activo
        rvc_calls: list[bool] = []

        def fake_builder(provider: str, voice_id: str, fish_api_key: str = ""):
            if provider == "fish_audio":
                return _FakeDriver("fish_audio", should_fail=True)
            return _FakeDriver(provider, should_fail=False)

        def fake_rvc(pcm: bytes, sample_rate: int = 22050, channels: int = 1, sampwidth: int = 2):
            rvc_calls.append(True)
            return pcm, sampwidth, channels, sample_rate

        with (
            patch.object(self.tts, "_build_ephemeral_driver", side_effect=fake_builder),
            patch.object(type(self.tts._rvc), "is_active", new_callable=lambda: property(lambda _self: True)),
            patch.object(self.tts._rvc, "convert_pcm", side_effect=fake_rvc),
        ):
            fb_res = client.post(
                f"/soras/{sora['id']}/game-react",
                json={"game_id": "minesweeper", "event": "mine_exploded"},
            )
            self.assertEqual(fb_res.status_code, 200)
            self.assertTrue(fb_res.json()["used_fallback"])
            self.assertEqual(fb_res.json()["active_provider"], "piper")
            self.assertTrue(fb_res.json()["rvc_active"])
            self.assertEqual(len(rvc_calls), 1)
            self.assertTrue(len(fb_res.json()["audio_base64"]) > 20)

    # MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
    # def test_9_multi_sora_room_distinct_voices_converse_and_flag(self) -> None:
    #     flags_file = self.user_data / "feature_flags_room.json"
    #     # Crear 3 Soras con EXACTAMENTE la misma voz configurada para probar asignación distinta
    #     s1 = self.store.create_sora(
    #         name="Miku",
    #         user_nickname="Leo",
    #         archetype_card="burlona",
    #         source_vrm_path=str(self.src_vrm),
    #         voice_provider="piper",
    #         voice_id="es_MX-claude-high|0",
    #         fallback_voice_provider="piper",
    #         fallback_voice_id="es_MX-claude-high|0",
    #     )
    #     s2 = self.store.create_sora(
    #         name="Akane",
    #         user_nickname="Leo",
    #         archetype_card="tsundere",
    #         source_vrm_path=str(self.src_vrm),
    #         voice_provider="piper",
    #         voice_id="es_MX-claude-high|0",
    #         fallback_voice_provider="piper",
    #         fallback_voice_id="es_MX-claude-high|0",
    #     )
    #     s3 = self.store.create_sora(
    #         name="Roxy",
    #         user_nickname="Leo",
    #         archetype_card="timida",
    #         source_vrm_path=str(self.src_vrm),
    #         voice_provider="piper",
    #         voice_id="es_MX-claude-high|0",
    #         fallback_voice_provider="piper",
    #         fallback_voice_id="es_MX-claude-high|0",
    #     )
    #
    #     app = create_sora_api_app(self.store, self.tts, system_flags_path=flags_file)
    #     client = TestClient(app)
    #
    #     opened = client.post("/room/open", json={"sora_ids": [s1["id"], s2["id"], s3["id"]]})
    #     self.assertEqual(opened.status_code, 200)
    #     members = opened.json()["room"]["members"]
    #     self.assertEqual(len(members), 3)
    #
    #     # Todas las voces asignadas (principal y respaldo offline) deben ser distintas entre sí
    #     pri_voices = {(m["voice"]["voice_provider"], m["voice"]["voice_id"]) for m in members}
    #     off_voices = {(m["voice"]["fallback_voice_provider"], m["voice"]["fallback_voice_id"]) for m in members}
    #     self.assertEqual(len(pri_voices), 3)
    #     self.assertEqual(len(off_voices), 3)
    #
    #     with patch.object(self.tts, "_build_ephemeral_driver", side_effect=lambda prov, vid, fish_api_key="": _FakeDriver(prov)):
    #         chat_res = client.post(
    #             "/room/chat",
    #             json={"text": "Hola Akane, ¿qué opinas?", "max_replies": 1},
    #         )
    #         self.assertEqual(chat_res.status_code, 200)
    #         turns = chat_res.json()["turns"]
    #         self.assertEqual(len(turns), 2)
    #         self.assertEqual(turns[0]["sora_name"], "Akane")
    #         self.assertNotEqual(turns[0]["sora_id"], turns[1]["sora_id"])
    #         self.assertNotEqual(
    #             (turns[0]["voice_provider"], turns[0]["voice_id"]),
    #             (turns[1]["voice_provider"], turns[1]["voice_id"]),
    #         )
    #         self.assertTrue(len(turns[0]["audio_base64"]) > 20)
    #         self.assertTrue(len(turns[1]["audio_base64"]) > 20)
    #
    #         conv_res = client.post("/room/converse", json={"topic": "videojuegos", "turns": 3})
    #         self.assertEqual(conv_res.status_code, 200)
    #         conv_turns = conv_res.json()["turns"]
    #         self.assertEqual(len(conv_turns), 3)
    #
    #     # Feature flag modo_sala apagada bloquea endpoints de sala con 403
    #     client.put("/system/flags", json={"sections": {"modo_sala": False}})
    #     blocked = client.post("/room/open", json={"sora_ids": [s1["id"], s2["id"]]})
    #     self.assertEqual(blocked.status_code, 403)
    #     self.assertEqual(blocked.json()["code"], "FEATURE_DISABLED")

    def test_10_pmx_pmd_and_multi_3d_formats_supported(self) -> None:
        pack_dir = self.user_data / "mmd_miku"
        (pack_dir / "tex").mkdir(parents=True, exist_ok=True)
        (pack_dir / "tex" / "body.bmp").write_bytes(b"BM_fake")
        for idx, ext in enumerate([".pmx", ".pmd", ".gltf", ".dae", ".obj"]):
            src = pack_dir / f"model_{idx}{ext}"
            src.write_bytes(b"PMX \x00\x00\x80?")
            created = self.store.create_sora(
                name=f"Miku{idx}",
                user_nickname="Leo",
                archetype_card="burlona",
                source_vrm_path=str(src),
                voice_provider="piper",
                voice_id="es_MX-claude-high|0",
                fallback_voice_provider="piper",
                fallback_voice_id="es_MX-claude-high|0",
            )
            copied = Path(created["vrm_path"])
            self.assertTrue(copied.is_file())
            self.assertEqual(copied.suffix.lower(), ext)
            # Verifica que la subcarpeta de texturas se preservó junto al modelo
            self.assertTrue((copied.parent / "tex" / "body.bmp").is_file())


if __name__ == "__main__":
    unittest.main()
