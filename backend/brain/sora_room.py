"""[DESACTIVADO POR EL MOMENTO — RESERVADO A FUTURO]
Orquestador Multi-Sora ("Modo Sala"): asigna voces distintas y coordina diálogos secuenciales sin saturar VRAM.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable

import httpx

from audio.tts import PiperTTSEngine
from brain.model_runtime import ModelRuntime
from brain.sora_prompt_assembler import TAG_TO_VISUAL_STATE, assemble_sora_messages, strip_emotion_tag
from memory.sora_store import SoraStore

logger = logging.getLogger(__name__)

MAX_ROOM_SORAS = 3
MAX_ROOM_HISTORY = 10
_KOKORO_DISTINCT_VOICES = ("ef_dora", "af_heart", "af_bella", "af_sky", "bf_emma")
_DISTINCT_PITCH_OFFSETS = (0.0, 3.5, -2.5, 5.0)


def _norm_voice(prov: str, vid: str) -> tuple[str, str]:
    p = (prov or "piper").strip().lower()
    v = (vid or "").strip()
    if p == "piper" and "|" in v:
        stem, raw_pitch = v.split("|", 1)
        try:
            pitch = round(float(raw_pitch), 1)
        except ValueError:
            pitch = 0.0
        v = f"{stem.strip()}|{pitch:g}"
    return p, v


def assign_distinct_room_voices(
    soras: list[dict[str, Any]],
    installed_voices: list[dict[str, Any]],
    *,
    kokoro_installed: bool = False,
    fish_api_key_configured: bool = False,
) -> dict[str, dict[str, Any]]:
    """Garantiza que cada Sora en la sala tenga una voz audible distinta (tanto online como en respaldo offline)."""
    piper_stems = sorted(
        {
            str(v.get("voice_id") or v.get("id") or "").split("|")[0].strip()
            for v in installed_voices
            if str(v.get("voice_id") or v.get("id") or "").strip()
        }
    )
    if not piper_stems:
        piper_stems = ["es_MX-claude-high"]

    used_primary: set[tuple[str, str]] = set()
    used_offline: set[tuple[str, str]] = set()
    assigned: dict[str, dict[str, Any]] = {}

    def _pick_distinct_local(pref_prov: str, pref_id: str, idx: int, taken: set[tuple[str, str]]) -> tuple[str, str, bool]:
        cand = _norm_voice(pref_prov or "piper", pref_id or f"{piper_stems[0]}|0")
        if cand[0] == "piper" and cand[1].split("|")[0] in piper_stems and cand not in taken:
            taken.add(cand)
            return cand[0], cand[1], False
        if cand[0] == "kokoro" and kokoro_installed and cand not in taken:
            taken.add(cand)
            return cand[0], cand[1], False

        # 1. Intentar otro modelo Piper instalado distinto
        for stem in piper_stems:
            alt = _norm_voice("piper", f"{stem}|0")
            if alt not in taken:
                taken.add(alt)
                return alt[0], alt[1], True

        # 2. Intentar otra voz Kokoro si hay pesos
        if kokoro_installed:
            for k_voice in _KOKORO_DISTINCT_VOICES:
                alt = ("kokoro", k_voice)
                if alt not in taken:
                    taken.add(alt)
                    return alt[0], alt[1], True

        # 3. Misma voz base pero con desplazamiento claro de tono para distinguir hablantes
        base_stem = cand[1].split("|")[0] if cand[0] == "piper" and cand[1] else piper_stems[0]
        if base_stem not in piper_stems:
            base_stem = piper_stems[0]
        for offset in _DISTINCT_PITCH_OFFSETS[idx:] + _DISTINCT_PITCH_OFFSETS:
            alt = _norm_voice("piper", f"{base_stem}|{offset:g}")
            if alt not in taken:
                taken.add(alt)
                return alt[0], alt[1], True
        return "piper", f"{base_stem}|{idx * 3:g}", True

    for idx, sora in enumerate(soras):
        sid = str(sora["id"])
        req_prov = str(sora.get("voice_provider") or "piper").strip().lower()
        req_id = str(sora.get("voice_id") or "").strip()
        fb_prov = str(sora.get("fallback_voice_provider") or "piper").strip().lower()
        fb_id = str(sora.get("fallback_voice_id") or f"{piper_stems[0]}|0").strip()

        off_p, off_id, _ = _pick_distinct_local(fb_prov, fb_id, idx, used_offline)

        reassigned = False
        if req_prov == "fish_audio" and fish_api_key_configured and req_id and ("fish_audio", req_id) not in used_primary:
            pri_p, pri_id = "fish_audio", req_id
            used_primary.add((pri_p, pri_id))
        else:
            pri_p, pri_id, reassigned = _pick_distinct_local(
                req_prov if req_prov != "fish_audio" else off_p,
                req_id if req_prov != "fish_audio" else off_id,
                idx,
                used_primary,
            )
            if pri_p in ("piper", "kokoro"):
                used_offline.add((pri_p, pri_id))

        assigned[sid] = {
            "voice_provider": pri_p,
            "voice_id": pri_id,
            "fallback_voice_provider": off_p,
            "fallback_voice_id": off_id,
            "reassigned": reassigned,
        }
    return assigned


class SoraRoomEngine:
    """Coordina una sala compartida de 2 a 3 Soras usando un solo LLM y voces distintas."""

    def __init__(
        self,
        store: SoraStore,
        tts: PiperTTSEngine,
        *,
        ollama_base_url: str = "http://127.0.0.1:11434",
        ollama_model: str = "qwen3:4b",
        num_ctx: int = 4096,
        fish_key_getter: Callable[[], str] | None = None,
        runtime: ModelRuntime | None = None,
    ) -> None:
        self.store = store
        self.tts = tts
        self.ollama_base_url = ollama_base_url.rstrip("/")
        self.ollama_model = ollama_model
        self.num_ctx = int(num_ctx)
        self._fish_key_getter = fish_key_getter or (lambda: "")
        self.runtime = runtime
        self.lock = asyncio.Lock()

        self.active_ids: list[str] = []
        self.voice_map: dict[str, dict[str, Any]] = {}
        self.history: list[dict[str, str]] = []
        self._last_speaker_idx = -1

    def open_room(
        self,
        sora_ids: list[str],
        installed_voices: list[dict[str, Any]],
        *,
        kokoro_installed: bool = False,
        fish_api_key_configured: bool = False,
    ) -> dict[str, Any]:
        unique_ids: list[str] = []
        for sid in sora_ids:
            clean = str(sid or "").strip()
            if clean and clean not in unique_ids:
                unique_ids.append(clean)
            if len(unique_ids) >= MAX_ROOM_SORAS:
                break

        if len(unique_ids) < 2:
            raise ValueError("Selecciona al menos 2 Soras distintas para abrir el Modo Sala.")

        soras: list[dict[str, Any]] = []
        for sid in unique_ids:
            s = self.store.get_sora(sid)
            if s is None:
                raise KeyError(f"Sora no encontrado: {sid}")
            soras.append(s)

        self.active_ids = unique_ids
        self.voice_map = assign_distinct_room_voices(
            soras,
            installed_voices,
            kokoro_installed=kokoro_installed,
            fish_api_key_configured=fish_api_key_configured,
        )
        self.history = []
        self._last_speaker_idx = -1
        return self.get_state()

    def close_room(self) -> dict[str, Any]:
        self.active_ids = []
        self.voice_map = {}
        self.history = []
        self._last_speaker_idx = -1
        return self.get_state()

    def get_state(self) -> dict[str, Any]:
        members: list[dict[str, Any]] = []
        for sid in self.active_ids:
            s = self.store.get_sora(sid)
            if s is None:
                continue
            vm = self.voice_map.get(sid, {})
            members.append(
                {
                    "id": s["id"],
                    "name": s["name"],
                    "archetype_card": s["archetype_card"],
                    "archetype_label": (s.get("core_dna") or {}).get("archetype_label", s["archetype_card"]),
                    "vrm_path": s["vrm_path"],
                    "voice": vm,
                }
            )
        return {
            "active": len(members) >= 2,
            "members": members,
            "history": list(self.history[-MAX_ROOM_HISTORY:]),
        }

    def _choose_speaker_sequence(
        self,
        members: list[dict[str, Any]],
        *,
        user_text: str = "",
        target_sora_id: str = "",
        max_replies: int = 1,
    ) -> list[dict[str, Any]]:
        if not members:
            return []

        first_idx: int | None = None
        if target_sora_id:
            for idx, m in enumerate(members):
                if m["id"] == target_sora_id:
                    first_idx = idx
                    break
        if first_idx is None and user_text:
            low = user_text.lower()
            for idx, m in enumerate(members):
                if m["name"].lower() in low:
                    first_idx = idx
                    break
        if first_idx is None:
            first_idx = (self._last_speaker_idx + 1) % len(members)

        seq = [members[first_idx]]
        total_turns = 1 + max(0, min(2, int(max_replies)))
        cur = first_idx
        while len(seq) < total_turns and len(members) > 1:
            cur = (cur + 1) % len(members)
            seq.append(members[cur])
        self._last_speaker_idx = cur
        return seq

    async def _generate_turn(
        self,
        speaker: dict[str, Any],
        other_names: list[str],
        prompt_cue: str,
        *,
        skip_audio: bool = False,
    ) -> dict[str, Any]:
        history_msgs = [
            {"role": "assistant" if h["speaker_id"] == speaker["id"] else "user", "content": f"{h['speaker_name']}: {h['text']}"}
            for h in self.history[-6:]
        ]
        group_instruction = (
            f"[Charla grupal en vivo junto a {', '.join(other_names)} y {speaker.get('user_nickname', 'tú')}. "
            f"{prompt_cue} Responde en máximo 1 o 2 frases cortas fieles a tu carácter e inicia con tu [emotion_tag].]"
        )
        messages = assemble_sora_messages(
            speaker,
            speaker.get("evolution"),
            history_msgs,
            group_instruction,
            max_history_messages=6,
            user_profile=self.store.get_user_profile(),
            user_facts=self.store.list_user_facts(limit=8),
        )
        payload: dict[str, Any] = {
            "model": self.ollama_model,
            "stream": False,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": (speaker.get("core_dna") or {}).get("llm_params", {}).get("temperature", 0.72),
                "repeat_penalty": (speaker.get("core_dna") or {}).get("llm_params", {}).get("repeat_penalty", 1.05),
            },
            "messages": messages,
        }
        if "qwen3" in self.ollama_model.lower():
            payload["think"] = False

        raw_reply = ""
        try:
            async with httpx.AsyncClient(base_url=self.ollama_base_url, timeout=httpx.Timeout(7.5)) as client:
                if self.runtime is None:
                    resp = await client.post("/api/chat", json=payload)
                    resp.raise_for_status()
                    raw_reply = (resp.json().get("message", {}).get("content") or "").strip()
                else:
                    async with self.runtime.lease(self.ollama_model):
                        resp = await client.post("/api/chat", json=payload)
                        resp.raise_for_status()
                        raw_reply = (resp.json().get("message", {}).get("content") or "").strip()
        except Exception:
            raw_reply = ""

        if not raw_reply:
            peer = other_names[0] if other_names else speaker.get("user_nickname", "tú")
            raw_reply = f"[smug] Oye {peer}, me toca opinar aquí y creo que tengo la razón."

        emotion_tag, clean_text = strip_emotion_tag(raw_reply)
        vm = self.voice_map.get(speaker["id"], {})
        req_prov = vm.get("voice_provider", speaker["voice_provider"])
        req_id = vm.get("voice_id", speaker["voice_id"])
        fb_prov = vm.get("fallback_voice_provider", speaker.get("fallback_voice_provider", "piper"))
        fb_id = vm.get("fallback_voice_id", speaker.get("fallback_voice_id", "es_MX-claude-high|0"))

        audio_b64 = ""
        used_fallback = False
        active_provider = req_prov
        active_voice_id = req_id
        if not skip_audio:
            try:
                pcm, sw, ch, rate, used_fallback, active_provider = await asyncio.to_thread(
                    self.tts.synthesize_with_profile,
                    clean_text,
                    provider=req_prov,
                    voice_id=req_id,
                    fallback_provider=fb_prov,
                    fallback_voice_id=fb_id,
                    fish_api_key=self._fish_key_getter(),
                    allow_fallback=True,
                    apply_rvc_on_fallback=True,
                )
                audio_b64 = self.tts.pcm_to_wav_base64(pcm, sw, ch, rate)
                if used_fallback:
                    active_voice_id = fb_id
            except Exception as exc:  # noqa: BLE001
                logger.warning("TTS falló en Modo Sala para %s: %s", speaker["name"], exc)

        self.history.append({"speaker_id": speaker["id"], "speaker_name": speaker["name"], "text": clean_text})
        if len(self.history) > MAX_ROOM_HISTORY:
            self.history = self.history[-MAX_ROOM_HISTORY:]
        self.store.append_chat_message(speaker["id"], "assistant", clean_text, emotion_tag=emotion_tag)
        self.store.touch_last_active(speaker["id"])

        raw_key = emotion_tag.strip("[]").lower()
        return {
            "sora_id": speaker["id"],
            "sora_name": speaker["name"],
            "text": clean_text,
            "emotion_tag": emotion_tag,
            "visual_state": TAG_TO_VISUAL_STATE.get(raw_key, "hablando"),
            "audio_base64": audio_b64,
            "voice_provider": active_provider,
            "voice_id": active_voice_id,
            "used_fallback": used_fallback,
        }

    async def handle_user_chat(
        self,
        user_text: str,
        *,
        target_sora_id: str = "",
        max_replies: int = 1,
        skip_audio: bool = False,
    ) -> list[dict[str, Any]]:
        async with self.lock:
            members = [m for sid in self.active_ids if (m := self.store.get_sora(sid)) is not None]
            if len(members) < 2:
                raise ValueError("Modo Sala requiere al menos 2 Soras activas.")

            clean_user = (user_text or "").strip()
            self.history.append({"speaker_id": "user", "speaker_name": "Usuario", "text": clean_user})
            if len(self.history) > MAX_ROOM_HISTORY:
                self.history = self.history[-MAX_ROOM_HISTORY:]

            seq = self._choose_speaker_sequence(
                members,
                user_text=clean_user,
                target_sora_id=target_sora_id,
                max_replies=max_replies,
            )

            turns: list[dict[str, Any]] = []
            for idx, sp in enumerate(seq):
                others = [m["name"] for m in members if m["id"] != sp["id"]]
                if idx == 0:
                    cue = f"El usuario acaba de decir: \"{clean_user}\". Respóndele directo."
                else:
                    prev = turns[-1]
                    cue = (
                        f"El usuario dijo \"{clean_user}\" y {prev['sora_name']} acaba de responder: \"{prev['text']}\". "
                        f"Reacciona o contéstale a {prev['sora_name']} desde tu personalidad."
                    )
                turn = await self._generate_turn(sp, others, cue, skip_audio=skip_audio)
                turns.append(turn)
            return turns

    async def converse_between_soras(
        self,
        *,
        topic: str = "",
        turns_count: int = 2,
        skip_audio: bool = False,
    ) -> list[dict[str, Any]]:
        async with self.lock:
            members = [m for sid in self.active_ids if (m := self.store.get_sora(sid)) is not None]
            if len(members) < 2:
                raise ValueError("Modo Sala requiere al menos 2 Soras activas.")

            count = max(2, min(4, int(turns_count)))
            clean_topic = (topic or "").strip()
            turns: list[dict[str, Any]] = []
            start_idx = (self._last_speaker_idx + 1) % len(members)

            for step in range(count):
                sp = members[(start_idx + step) % len(members)]
                others = [m["name"] for m in members if m["id"] != sp["id"]]
                if step == 0:
                    cue = (
                        f"Inicia una charla espontánea con {others[0]} sobre: {clean_topic}."
                        if clean_topic
                        else f"Inicia una charla espontánea o broma ligera dirigida directamente a {others[0]}."
                    )
                else:
                    prev = turns[-1]
                    cue = f"{prev['sora_name']} acaba de decirte: \"{prev['text']}\". Respóndele directo en personaje."
                turn = await self._generate_turn(sp, others, cue, skip_audio=skip_audio)
                turns.append(turn)
            self._last_speaker_idx = (start_idx + count - 1) % len(members)
            return turns
