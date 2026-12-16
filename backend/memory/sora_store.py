"""Almacén SQLite inmutable de Soras, su evolución orgánica y su historial de chat."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

from brain.personality_catalog import compile_core_dna, merge_core_dna_patch

SEALED_SORA_FIELDS = frozenset(
    {
        "core_dna",
        "core_dna_json",
        "archetype_card",
        "modifier_cards",
        "modifier_cards_json",
        "vrm_path",
        "voice_provider",
        "voice_id",
    }
)

MAX_LEARNED_RULES = 8
MAX_GOLDEN_FEW_SHOT = 4
MAX_USER_FACTS = 15
VALID_PRONOUNS = frozenset({"el", "ella", "elle"})
SUPPORTED_AVATAR_EXTS = frozenset({
    ".vrm", ".glb", ".gltf", ".fbx", ".blend", ".pmx", ".pmd", ".dae", ".obj",
    ".json", ".png", ".webp", ".gif", ".jpg", ".jpeg",
})


class ImmutableSoraError(PermissionError):
    """Se lanza cuando se intenta modificar un campo sellado de un Sora bloqueado."""


def resolve_user_data_dir(default_base: Path) -> Path:
    raw = os.environ.get("SORA_USER_DATA_DIR", "").strip()
    if raw:
        return Path(raw)
    return default_base


class SoraStore:
    """Gestiona soras, sora_evolution y chat_messages con integridad referencial e inmutabilidad."""

    def __init__(self, user_data_dir: Path) -> None:
        self.user_data_dir = Path(user_data_dir)
        self.user_data_dir.mkdir(parents=True, exist_ok=True)
        self.soras_dir = self.user_data_dir / "soras"
        self.soras_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.user_data_dir / "soras.db"
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_schema(self) -> None:
        with closing(self._connect()) as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS soras (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    user_nickname TEXT NOT NULL,
                    archetype_card TEXT NOT NULL,
                    modifier_cards_json TEXT NOT NULL DEFAULT '[]',
                    core_dna_json TEXT NOT NULL,
                    vrm_path TEXT NOT NULL,
                    thumbnail_path TEXT DEFAULT '',
                    voice_provider TEXT NOT NULL,
                    voice_id TEXT NOT NULL,
                    fallback_voice_provider TEXT DEFAULT 'piper',
                    fallback_voice_id TEXT DEFAULT 'es_MX-claude-high|0',
                    locked INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    last_active_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sora_evolution (
                    sora_id TEXT PRIMARY KEY,
                    axes_json TEXT NOT NULL,
                    learned_rules_json TEXT NOT NULL DEFAULT '[]',
                    golden_few_shot_json TEXT NOT NULL DEFAULT '[]',
                    author_note TEXT DEFAULT '',
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (sora_id) REFERENCES soras(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sora_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    emotion_tag TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (sora_id) REFERENCES soras(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_chat_messages_sora_id
                ON chat_messages(sora_id, id DESC);

                CREATE TABLE IF NOT EXISTS user_profile (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    pronouns TEXT NOT NULL DEFAULT 'el',
                    routine TEXT NOT NULL DEFAULT '',
                    interests_json TEXT NOT NULL DEFAULT '[]',
                    avoid_topics_json TEXT NOT NULL DEFAULT '[]',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_facts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    fact TEXT NOT NULL,
                    source_sora_id TEXT DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS game_scores (
                    sora_id TEXT NOT NULL,
                    game_id TEXT NOT NULL,
                    player_wins INTEGER NOT NULL DEFAULT 0,
                    sora_wins INTEGER NOT NULL DEFAULT 0,
                    best_score INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (sora_id, game_id),
                    FOREIGN KEY (sora_id) REFERENCES soras(id) ON DELETE CASCADE
                );
                """
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO user_profile (
                    id, pronouns, routine, interests_json, avoid_topics_json, updated_at
                ) VALUES (1, 'el', '', '[]', '[]', ?)
                """,
                (self._now(),),
            )
            conn.commit()

    def _now(self) -> str:
        return datetime.now().isoformat(timespec="seconds")

    def _row_to_sora(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "user_nickname": row["user_nickname"],
            "archetype_card": row["archetype_card"],
            "modifier_cards": json.loads(row["modifier_cards_json"] or "[]"),
            "core_dna": json.loads(row["core_dna_json"]),
            "vrm_path": row["vrm_path"],
            "thumbnail_path": row["thumbnail_path"] or "",
            "voice_provider": row["voice_provider"],
            "voice_id": row["voice_id"],
            "fallback_voice_provider": row["fallback_voice_provider"] or "piper",
            "fallback_voice_id": row["fallback_voice_id"] or "es_MX-claude-high|0",
            "locked": int(row["locked"]),
            "created_at": row["created_at"],
            "last_active_at": row["last_active_at"],
        }

    def _row_to_evolution(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "sora_id": row["sora_id"],
            "axes": json.loads(row["axes_json"]),
            "learned_rules": json.loads(row["learned_rules_json"] or "[]"),
            "golden_few_shot": json.loads(row["golden_few_shot_json"] or "[]"),
            "author_note": row["author_note"] or "",
            "updated_at": row["updated_at"],
        }

    def create_sora(
        self,
        *,
        name: str,
        user_nickname: str,
        archetype_card: str,
        modifier_cards: list[str] | tuple[str, ...] = (),
        source_vrm_path: str,
        voice_provider: str,
        voice_id: str,
        fallback_voice_provider: str = "piper",
        fallback_voice_id: str = "es_MX-claude-high|0",
        thumbnail_path: str = "",
        sora_id: str | None = None,
        custom_persona: dict[str, Any] | None = None,
        locked: int = 1,
        relationship_role: str = "",
        shared_lore: str = "",
        response_length: str = "concise",
        character_blueprint: dict[str, Any] | None = None,
        axes_override: dict[str, Any] | None = None,
        learned_rules_seed: list[dict[str, Any]] | None = None,
        golden_few_shot_seed: list[dict[str, str]] | None = None,
    ) -> dict[str, Any]:
        src_vrm = Path(str(source_vrm_path or "").strip())
        ext = src_vrm.suffix.lower()
        if ext not in SUPPORTED_AVATAR_EXTS or not src_vrm.is_file():
            raise ValueError("Debes elegir un modelo válido (.vrm, .pmx, .pmd, .glb, .gltf, .fbx, .dae, .obj, Live2D .model3.json o 2D).")

        provider = (voice_provider or "").strip().lower()
        if provider not in ("piper", "kokoro", "fish_audio"):
            raise ValueError(f"Proveedor de voz no soportado: {voice_provider}")

        clean_voice_id = (voice_id or "").strip()
        if not clean_voice_id:
            raise ValueError("Debes seleccionar un ID o voz válida.")

        fb_provider = (fallback_voice_provider or "piper").strip().lower()
        if fb_provider not in ("piper", "kokoro"):
            raise ValueError("El respaldo offline debe ser piper o kokoro.")
        fb_voice = (fallback_voice_id or "").strip()
        if not fb_voice:
            raise ValueError("Debes asignar una voz local de respaldo.")

        core_dna = compile_core_dna(
            name,
            user_nickname,
            archetype_card,
            modifier_cards,
            custom_persona=custom_persona,
            relationship_role=relationship_role,
            shared_lore=shared_lore,
            response_length=response_length,
            character_blueprint=character_blueprint,
            axes_override=axes_override,
        )
        lock_flag = 1 if int(locked) else 0
        seed_rules = list(learned_rules_seed or [])[:MAX_LEARNED_RULES]
        seed_few_shot = list(golden_few_shot_seed or [])[:MAX_GOLDEN_FEW_SHOT]
        sid = sora_id or f"sora_{uuid.uuid4().hex[:12]}"
        target_dir = self.soras_dir / sid
        target_dir.mkdir(parents=True, exist_ok=True)
        # Copiar carpeta completa si es modelo Live2D o multi-archivo (ej. texturas/moc3); archivo único si es .vrm autocontenido
        if ext == ".vrm":
            dest_vrm = target_dir / "avatar.vrm"
            shutil.copy2(src_vrm, dest_vrm)
        else:
            model_dir = target_dir / "model"
            shutil.copytree(src_vrm.parent, model_dir, dirs_exist_ok=True)
            dest_vrm = model_dir / src_vrm.name

        now = self._now()
        try:
            with closing(self._connect()) as conn:
                conn.execute(
                    """
                    INSERT INTO soras (
                        id, name, user_nickname, archetype_card, modifier_cards_json,
                        core_dna_json, vrm_path, thumbnail_path,
                        voice_provider, voice_id, fallback_voice_provider, fallback_voice_id,
                        locked, created_at, last_active_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        sid,
                        core_dna["name"],
                        core_dna["user_nickname"],
                        core_dna["archetype"],
                        json.dumps(core_dna["modifiers"], ensure_ascii=False),
                        json.dumps(core_dna, ensure_ascii=False),
                        str(dest_vrm),
                        thumbnail_path,
                        provider,
                        clean_voice_id,
                        fb_provider,
                        fb_voice,
                        lock_flag,
                        now,
                        now,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO sora_evolution (
                        sora_id, axes_json, learned_rules_json, golden_few_shot_json, author_note, updated_at
                    ) VALUES (?, ?, ?, ?, '', ?)
                    """,
                    (
                        sid,
                        json.dumps(core_dna["axes_initial"], ensure_ascii=False),
                        json.dumps(seed_rules, ensure_ascii=False),
                        json.dumps(seed_few_shot, ensure_ascii=False),
                        now,
                    ),
                )
                conn.commit()
        except Exception:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise

        return self.get_sora(sid)  # type: ignore[return-value]

    def list_soras(self) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT * FROM soras ORDER BY last_active_at DESC, created_at DESC"
            ).fetchall()
            return [self._row_to_sora(r) for r in rows]

    def get_sora(self, sora_id: str) -> dict[str, Any] | None:
        with closing(self._connect()) as conn:
            s_row = conn.execute("SELECT * FROM soras WHERE id = ?", (sora_id,)).fetchone()
            if s_row is None:
                return None
            e_row = conn.execute("SELECT * FROM sora_evolution WHERE sora_id = ?", (sora_id,)).fetchone()
            sora = self._row_to_sora(s_row)
            sora["evolution"] = self._row_to_evolution(e_row) if e_row else None
            return sora

    def touch_last_active(self, sora_id: str) -> None:
        with closing(self._connect()) as conn:
            conn.execute("UPDATE soras SET last_active_at = ? WHERE id = ?", (self._now(), sora_id))
            conn.commit()

    def seal_sora(self, sora_id: str) -> dict[str, Any] | None:
        if self.get_sora(sora_id) is None:
            return None
        with closing(self._connect()) as conn:
            conn.execute("UPDATE soras SET locked = 1 WHERE id = ?", (sora_id,))
            conn.commit()
        return self.get_sora(sora_id)

    def clone_sora_editable(
        self,
        sora_id: str,
        *,
        new_name: str | None = None,
        user_nickname: str | None = None,
    ) -> dict[str, Any] | None:
        src = self.get_sora(sora_id)
        if src is None:
            return None
        core = src.get("core_dna") or {}
        evo = src.get("evolution") or {}
        return self.create_sora(
            name=(new_name or f"{src['name']} (Copia)").strip()[:40],
            user_nickname=(user_nickname or src["user_nickname"]).strip()[:40],
            archetype_card=src["archetype_card"],
            modifier_cards=src.get("modifier_cards") or [],
            source_vrm_path=src["vrm_path"],
            voice_provider=src["voice_provider"],
            voice_id=src["voice_id"],
            fallback_voice_provider=src.get("fallback_voice_provider", "piper"),
            fallback_voice_id=src.get("fallback_voice_id", "es_MX-claude-high|0"),
            thumbnail_path=src.get("thumbnail_path", ""),
            locked=0,
            relationship_role=str(core.get("relationship_role", "")),
            shared_lore=str(core.get("shared_lore", "")),
            response_length=str(core.get("response_length", "concise")),
            character_blueprint=core.get("character_blueprint"),
            axes_override=evo.get("axes") or core.get("axes_initial"),
            learned_rules_seed=evo.get("learned_rules") or [],
            golden_few_shot_seed=evo.get("golden_few_shot") or [],
        )

    def update_sora(self, sora_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        existing = self.get_sora(sora_id)
        if existing is None:
            raise KeyError(f"Sora no encontrado: {sora_id}")

        dna_keys = {
            "name",
            "user_nickname",
            "archetype_card",
            "modifier_cards",
            "relationship_role",
            "shared_lore",
            "response_length",
            "edginess",
            "speaking_style",
            "energy",
            "character_blueprint",
            "custom_persona",
            "axes_initial",
            "axes",
            "core_dna",
            "core_dna_json",
        }
        is_locked = int(existing.get("locked", 1)) == 1
        if is_locked:
            attempted = (SEALED_SORA_FIELDS | dna_keys).intersection(set(patch.keys()))
            if attempted:
                raise ImmutableSoraError(
                    f"Campos sellados e inmutables: {', '.join(sorted(attempted))}"
                )

        allowed_mutable = {"thumbnail_path", "fallback_voice_provider", "fallback_voice_id"}
        updates: dict[str, Any] = {k: v for k, v in patch.items() if k in allowed_mutable}
        new_axes_for_evo: dict[str, Any] | None = None

        if not is_locked:
            if "voice_provider" in patch:
                vp = str(patch["voice_provider"] or "").strip().lower()
                if vp not in ("piper", "kokoro", "fish_audio"):
                    raise ValueError(f"Proveedor de voz no soportado: {vp}")
                updates["voice_provider"] = vp
            if "voice_id" in patch:
                vid = str(patch["voice_id"] or "").strip()
                if not vid:
                    raise ValueError("Debes seleccionar un ID o voz válida.")
                updates["voice_id"] = vid

            if "vrm_path" in patch and str(patch["vrm_path"] or "").strip():
                src_vrm = Path(str(patch["vrm_path"]).strip())
                ext = src_vrm.suffix.lower()
                if ext not in SUPPORTED_AVATAR_EXTS or not src_vrm.is_file():
                    raise ValueError("Debes elegir un modelo válido (.vrm, .glb, .fbx, Live2D .model3.json o 2D).")
                target_dir = self.soras_dir / sora_id
                target_dir.mkdir(parents=True, exist_ok=True)
                if ext == ".vrm":
                    dest_vrm = target_dir / "avatar.vrm"
                    if src_vrm.resolve() != dest_vrm.resolve():
                        shutil.copy2(src_vrm, dest_vrm)
                else:
                    model_dir = target_dir / "model"
                    if src_vrm.parent.resolve() != model_dir.resolve():
                        shutil.copytree(src_vrm.parent, model_dir, dirs_exist_ok=True)
                    dest_vrm = model_dir / src_vrm.name
                updates["vrm_path"] = str(dest_vrm)

            if dna_keys.intersection(set(patch.keys())):
                merged_dna = merge_core_dna_patch(existing["core_dna"], patch)
                updates["name"] = merged_dna["name"]
                updates["user_nickname"] = merged_dna["user_nickname"]
                updates["archetype_card"] = merged_dna["archetype"]
                updates["modifier_cards_json"] = json.dumps(merged_dna["modifiers"], ensure_ascii=False)
                updates["core_dna_json"] = json.dumps(merged_dna, ensure_ascii=False)
                if isinstance(patch.get("axes"), dict) or isinstance(patch.get("axes_initial"), dict):
                    new_axes_for_evo = merged_dna["axes_initial"]

        if updates:
            cols = ", ".join(f"{k} = ?" for k in updates)
            vals = [*updates.values(), sora_id]
            with closing(self._connect()) as conn:
                conn.execute(f"UPDATE soras SET {cols} WHERE id = ?", vals)
                if new_axes_for_evo is not None:
                    conn.execute(
                        "UPDATE sora_evolution SET axes_json = ?, updated_at = ? WHERE sora_id = ?",
                        (json.dumps(new_axes_for_evo, ensure_ascii=False), self._now(), sora_id),
                    )
                conn.commit()
        return self.get_sora(sora_id)  # type: ignore[return-value]

    def delete_sora(self, sora_id: str) -> bool:
        with closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM soras WHERE id = ?", (sora_id,))
            conn.commit()
            deleted = cur.rowcount > 0
        shutil.rmtree(self.soras_dir / sora_id, ignore_errors=True)
        return deleted

    def get_evolution(self, sora_id: str) -> dict[str, Any] | None:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT * FROM sora_evolution WHERE sora_id = ?", (sora_id,)).fetchone()
            return self._row_to_evolution(row) if row else None

    def delete_learned_rule(self, sora_id: str, rule_id: str) -> dict[str, Any] | None:
        evo = self.get_evolution(sora_id)
        if evo is None:
            return None
        filtered = [r for r in evo["learned_rules"] if str(r.get("id")) != str(rule_id)]
        with closing(self._connect()) as conn:
            conn.execute(
                "UPDATE sora_evolution SET learned_rules_json = ?, updated_at = ? WHERE sora_id = ?",
                (json.dumps(filtered, ensure_ascii=False), self._now(), sora_id),
            )
            conn.commit()
        return self.get_evolution(sora_id)

    def reset_evolution(self, sora_id: str) -> dict[str, Any] | None:
        sora = self.get_sora(sora_id)
        if sora is None:
            return None
        initial_axes = dict(sora["core_dna"].get("axes_initial", {}))
        with closing(self._connect()) as conn:
            conn.execute(
                """
                UPDATE sora_evolution
                SET axes_json = ?, learned_rules_json = '[]', golden_few_shot_json = '[]',
                    author_note = '', updated_at = ?
                WHERE sora_id = ?
                """,
                (json.dumps(initial_axes, ensure_ascii=False), self._now(), sora_id),
            )
            conn.commit()
        return self.get_evolution(sora_id)

    def apply_evolution_update(
        self,
        sora_id: str,
        payload: dict[str, Any],
        is_explicit_feedback: bool = False,
    ) -> dict[str, Any] | None:
        evo = self.get_evolution(sora_id)
        if evo is None:
            return None

        max_step = 15 if is_explicit_feedback else 3
        axes = dict(evo["axes"])
        deltas = payload.get("trait_deltas") or {}
        if isinstance(deltas, dict):
            for k, raw_d in deltas.items():
                if k in axes:
                    try:
                        d = int(round(float(raw_d)))
                    except (TypeError, ValueError):
                        continue
                    clamped_d = max(-max_step, min(max_step, d))
                    axes[k] = max(0, min(100, int(axes[k]) + clamped_d))

        rules: list[dict[str, Any]] = list(evo["learned_rules"])
        prune_id = payload.get("prune_rule_id")
        if prune_id:
            rules = [r for r in rules if str(r.get("id")) != str(prune_id)]

        new_rule = payload.get("new_rule")
        if isinstance(new_rule, str):
            new_rule = {"rule": new_rule.strip(), "confidence": 0.7}
        if isinstance(new_rule, dict) and str(new_rule.get("rule", "")).strip():
            rule_text = str(new_rule["rule"]).strip()[:200]
            rules.append(
                {
                    "id": str(new_rule.get("id") or f"r_{uuid.uuid4().hex[:8]}"),
                    "rule": rule_text,
                    "confidence": round(max(0.1, min(1.0, float(new_rule.get("confidence", 0.75)))), 2),
                    "last_triggered": self._now(),
                }
            )

        if len(rules) > MAX_LEARNED_RULES:
            rules.sort(key=lambda r: float(r.get("confidence", 0.5)), reverse=True)
            rules = rules[:MAX_LEARNED_RULES]

        golden: list[dict[str, str]] = list(evo["golden_few_shot"])
        promoted = payload.get("promote_turn_to_few_shot")
        if isinstance(promoted, dict) and promoted.get("user") and promoted.get("assistant"):
            golden.append(
                {
                    "user": str(promoted["user"]).strip()[:260],
                    "assistant": str(promoted["assistant"]).strip()[:260],
                }
            )
            if len(golden) > MAX_GOLDEN_FEW_SHOT:
                golden = golden[-MAX_GOLDEN_FEW_SHOT:]

        author_note = evo["author_note"]
        if isinstance(payload.get("author_note"), str):
            author_note = payload["author_note"].strip()[:220]

        with closing(self._connect()) as conn:
            conn.execute(
                """
                UPDATE sora_evolution
                SET axes_json = ?, learned_rules_json = ?, golden_few_shot_json = ?,
                    author_note = ?, updated_at = ?
                WHERE sora_id = ?
                """,
                (
                    json.dumps(axes, ensure_ascii=False),
                    json.dumps(rules, ensure_ascii=False),
                    json.dumps(golden, ensure_ascii=False),
                    author_note,
                    self._now(),
                    sora_id,
                ),
            )
            conn.commit()
        return self.get_evolution(sora_id)

    def append_chat_message(
        self,
        sora_id: str,
        role: str,
        content: str,
        emotion_tag: str = "",
    ) -> int:
        with closing(self._connect()) as conn:
            cur = conn.execute(
                """
                INSERT INTO chat_messages (sora_id, role, content, emotion_tag, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (sora_id, role, content, emotion_tag, self._now()),
            )
            conn.commit()
            return int(cur.lastrowid or 0)

    def get_recent_messages(self, sora_id: str, limit: int = 16) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                """
                SELECT id, role, content, emotion_tag, created_at
                FROM chat_messages
                WHERE sora_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (sora_id, limit),
            ).fetchall()
            items = [
                {
                    "id": r["id"],
                    "role": r["role"],
                    "content": r["content"],
                    "emotion_tag": r["emotion_tag"] or "",
                    "created_at": r["created_at"],
                }
                for r in reversed(rows)
            ]
            return items

    def get_last_message_timestamp(self, sora_id: str) -> str | None:
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT created_at FROM chat_messages WHERE sora_id = ? ORDER BY id DESC LIMIT 1",
                (sora_id,),
            ).fetchone()
            return str(row["created_at"]) if row and row["created_at"] else None

    @staticmethod
    def _clean_str_list(raw: Any, *, max_items: int, max_len: int) -> list[str]:
        if isinstance(raw, list):
            items = [str(x).strip()[:max_len] for x in raw if str(x).strip()]
        else:
            items = [p.strip()[:max_len] for p in str(raw or "").replace(";", ",").split(",") if p.strip()]
        out: list[str] = []
        seen: set[str] = set()
        for item in items:
            key = item.lower()
            if key not in seen:
                seen.add(key)
                out.append(item)
            if len(out) >= max_items:
                break
        return out

    def get_user_profile(self) -> dict[str, Any]:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT * FROM user_profile WHERE id = 1").fetchone()
            if row is None:
                return {"pronouns": "el", "routine": "", "interests": [], "avoid_topics": [], "updated_at": self._now()}
            return {
                "pronouns": row["pronouns"] if row["pronouns"] in VALID_PRONOUNS else "el",
                "routine": row["routine"] or "",
                "interests": json.loads(row["interests_json"] or "[]"),
                "avoid_topics": json.loads(row["avoid_topics_json"] or "[]"),
                "updated_at": row["updated_at"],
            }

    def update_user_profile(self, patch: dict[str, Any]) -> dict[str, Any]:
        current = self.get_user_profile()
        pronouns = str(patch.get("pronouns", current["pronouns"]) or "el").strip().lower()
        if pronouns not in VALID_PRONOUNS:
            raise ValueError("Pronombres inválidos; usa 'el', 'ella' o 'elle'.")
        routine = str(patch.get("routine", current["routine"]) or "").strip()[:240]
        interests = (
            self._clean_str_list(patch["interests"], max_items=20, max_len=45)
            if "interests" in patch
            else current["interests"]
        )
        avoid_topics = (
            self._clean_str_list(patch["avoid_topics"], max_items=20, max_len=60)
            if "avoid_topics" in patch
            else current["avoid_topics"]
        )
        now = self._now()
        with closing(self._connect()) as conn:
            conn.execute(
                """
                UPDATE user_profile
                SET pronouns = ?, routine = ?, interests_json = ?, avoid_topics_json = ?, updated_at = ?
                WHERE id = 1
                """,
                (
                    pronouns,
                    routine,
                    json.dumps(interests, ensure_ascii=False),
                    json.dumps(avoid_topics, ensure_ascii=False),
                    now,
                ),
            )
            conn.commit()
        return self.get_user_profile()

    def list_user_facts(self, limit: int = MAX_USER_FACTS) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT id, fact, source_sora_id, updated_at FROM user_facts ORDER BY updated_at DESC, id DESC LIMIT ?",
                (max(1, min(MAX_USER_FACTS, int(limit))),),
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "fact": r["fact"],
                    "source_sora_id": r["source_sora_id"] or "",
                    "updated_at": r["updated_at"],
                }
                for r in rows
            ]

    def add_user_fact(self, fact: str, source_sora_id: str = "") -> dict[str, Any] | None:
        clean = " ".join(str(fact or "").split()).strip(" .,-•")[:80]
        if len(clean) < 3:
            return None
        norm = clean.lower()
        now = self._now()
        with closing(self._connect()) as conn:
            existing = conn.execute("SELECT id, fact FROM user_facts").fetchall()
            for row in existing:
                old = str(row["fact"]).strip().lower()
                if old == norm or norm in old or old in norm:
                    conn.execute(
                        "UPDATE user_facts SET fact = ?, source_sora_id = ?, updated_at = ? WHERE id = ?",
                        (clean if len(clean) >= len(old) else row["fact"], source_sora_id, now, row["id"]),
                    )
                    conn.commit()
                    updated = conn.execute(
                        "SELECT id, fact, source_sora_id, updated_at FROM user_facts WHERE id = ?",
                        (row["id"],),
                    ).fetchone()
                    return dict(updated) if updated else None

            cur = conn.execute(
                "INSERT INTO user_facts (fact, source_sora_id, updated_at) VALUES (?, ?, ?)",
                (clean, source_sora_id, now),
            )
            new_id = int(cur.lastrowid or 0)
            all_ids = [
                int(r["id"])
                for r in conn.execute("SELECT id FROM user_facts ORDER BY updated_at DESC, id DESC").fetchall()
            ]
            if len(all_ids) > MAX_USER_FACTS:
                to_drop = all_ids[MAX_USER_FACTS:]
                conn.executemany("DELETE FROM user_facts WHERE id = ?", [(fid,) for fid in to_drop])
            conn.commit()
            row = conn.execute(
                "SELECT id, fact, source_sora_id, updated_at FROM user_facts WHERE id = ?",
                (new_id,),
            ).fetchone()
            return dict(row) if row else None

    def update_user_fact(self, fact_id: int, new_fact: str) -> dict[str, Any] | None:
        clean = " ".join(str(new_fact or "").split()).strip(" .,-•")[:80]
        if len(clean) < 3:
            raise ValueError("El hecho debe tener al menos 3 caracteres.")
        with closing(self._connect()) as conn:
            cur = conn.execute(
                "UPDATE user_facts SET fact = ?, updated_at = ? WHERE id = ?",
                (clean, self._now(), int(fact_id)),
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT id, fact, source_sora_id, updated_at FROM user_facts WHERE id = ?",
                (int(fact_id),),
            ).fetchone()
            return dict(row) if row else None

    def delete_user_fact(self, fact_id: int) -> bool:
        with closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM user_facts WHERE id = ?", (int(fact_id),))
            conn.commit()
            return cur.rowcount > 0

    def get_game_scores(self, sora_id: str) -> dict[str, dict[str, int]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT game_id, player_wins, sora_wins, best_score FROM game_scores WHERE sora_id = ?",
                (sora_id,),
            ).fetchall()
            return {
                str(r["game_id"]): {
                    "player_wins": int(r["player_wins"]),
                    "sora_wins": int(r["sora_wins"]),
                    "best_score": int(r["best_score"]),
                }
                for r in rows
            }

    def record_game_result(
        self,
        sora_id: str,
        game_id: str,
        *,
        winner: str = "",
        score: int = 0,
    ) -> dict[str, int]:
        if self.get_sora(sora_id) is None:
            raise KeyError(f"Sora no encontrado: {sora_id}")
        clean_gid = str(game_id or "").strip().lower()[:40]
        now = self._now()
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT player_wins, sora_wins, best_score FROM game_scores WHERE sora_id = ? AND game_id = ?",
                (sora_id, clean_gid),
            ).fetchone()
            pw = int(row["player_wins"]) if row else 0
            sw = int(row["sora_wins"]) if row else 0
            best = int(row["best_score"]) if row else 0
            if winner == "player":
                pw += 1
            elif winner == "sora":
                sw += 1
            best = max(best, int(score or 0))
            conn.execute(
                """
                INSERT INTO game_scores (sora_id, game_id, player_wins, sora_wins, best_score, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(sora_id, game_id) DO UPDATE SET
                    player_wins = excluded.player_wins,
                    sora_wins = excluded.sora_wins,
                    best_score = excluded.best_score,
                    updated_at = excluded.updated_at
                """,
                (sora_id, clean_gid, pw, sw, best, now),
            )
            conn.commit()
        return {"player_wins": pw, "sora_wins": sw, "best_score": best}
