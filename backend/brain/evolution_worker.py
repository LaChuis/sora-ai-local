"""Worker asíncrono de evolución orgánica de Soras (inactividad, turnos y corrección explícita)."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any, Callable, Awaitable

import httpx

from brain.model_runtime import ModelRuntime
from memory.sora_store import SoraStore

logger = logging.getLogger(__name__)

_EXPLICIT_CORRECTION_RE = re.compile(
    r"\b(no\s+me\s+hables\s+as[ií]|s[eé]\s+m[aá]s|m[aá]s\s+(?:dulce|amable|seria|directa|sarc[aá]stica|cariñosa)|"
    r"menos\s+(?:sarc[aá]stica|fr[ií]a|burlona|ruda)|deja\s+de\s+ser|cambia\s+el\s+tono|h[aá]blame\s+m[aá]s)\b",
    re.IGNORECASE,
)

_EVOLUTION_SYSTEM_PROMPT = (
    "Analizas una conversación reciente de un personaje de compañía con su usuario. "
    "Devuelve EXCLUSIVAMENTE un JSON válido con las claves exactas:\n"
    '- "trait_deltas": objeto con deltas enteros para affection, teasing, sarcasm, patience, boldness.\n'
    '- "new_rule": null o {"rule": "cuando X -> haz Y", "confidence": 0.8} si detectas preferencia clara.\n'
    '- "prune_rule_id": null o id de una regla existente que ya no aplique.\n'
    '- "promote_turn_to_few_shot": null o {"user": "...", "assistant": "[tag] ..."} si hubo un turno ejemplar.\n'
    '- "new_user_facts": lista de 0 a 2 hechos personales breves y duraderos del usuario (máx 80 caracteres cada uno, sin duplicar los ya guardados).'
)


def is_explicit_tone_correction(user_text: str) -> bool:
    return bool(_EXPLICIT_CORRECTION_RE.search(user_text or ""))


class EvolutionWorker:
    """Evalúa evolución en segundo plano sin bloquear nunca la respuesta ni la voz."""

    def __init__(
        self,
        store: SoraStore,
        ollama_base_url: str,
        model: str,
        num_ctx: int,
        keep_alive: str = "5m",
        inactivity_seconds: float = 35.0,
        turn_interval: int = 6,
        on_evolved: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None,
        runtime: ModelRuntime | None = None,
    ) -> None:
        self.store = store
        self.ollama_base_url = ollama_base_url.rstrip("/")
        self.model = model
        self.num_ctx = int(num_ctx)
        self.keep_alive = keep_alive
        self.inactivity_seconds = float(inactivity_seconds)
        self.turn_interval = int(turn_interval)
        self.on_evolved = on_evolved
        self.runtime = runtime
        self._turn_counts: dict[str, int] = {}
        self._idle_timers: dict[str, asyncio.Task[None]] = {}
        self._running_tasks: set[asyncio.Task[None]] = set()
        self._client = httpx.AsyncClient(base_url=self.ollama_base_url, timeout=httpx.Timeout(30.0))

    async def close(self) -> None:
        for task in list(self._idle_timers.values()):
            task.cancel()
        self._idle_timers.clear()
        for task in list(self._running_tasks):
            task.cancel()
        self._running_tasks.clear()
        await self._client.aclose()

    def notify_turn(self, sora_id: str, user_text: str) -> None:
        """Registra un turno sin bloquear la respuesta; programa evaluación asíncrona."""
        if not sora_id:
            return
        self._turn_counts[sora_id] = self._turn_counts.get(sora_id, 0) + 1
        explicit = is_explicit_tone_correction(user_text)

        prev_timer = self._idle_timers.pop(sora_id, None)
        if prev_timer is not None and not prev_timer.done():
            prev_timer.cancel()

        if explicit:
            self._spawn_eval(sora_id, is_explicit=True)
            return

        if self._turn_counts[sora_id] % self.turn_interval == 0:
            self._spawn_eval(sora_id, is_explicit=False)
            return

        async def _after_idle() -> None:
            try:
                await asyncio.sleep(self.inactivity_seconds)
                await self.evaluate_once(sora_id, is_explicit=False)
            except asyncio.CancelledError:
                pass

        self._idle_timers[sora_id] = asyncio.create_task(_after_idle())

    def _spawn_eval(self, sora_id: str, is_explicit: bool) -> None:
        async def _runner() -> None:
            try:
                await self.evaluate_once(sora_id, is_explicit=is_explicit)
            except asyncio.CancelledError:
                pass

        t = asyncio.create_task(_runner())
        self._running_tasks.add(t)
        t.add_done_callback(self._running_tasks.discard)

    async def evaluate_once(
        self,
        sora_id: str,
        is_explicit: bool = False,
        llm_override: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        sora = self.store.get_sora(sora_id)
        if sora is None:
            return None
        evo = sora.get("evolution") or {}
        messages = self.store.get_recent_messages(sora_id, limit=12)
        if not messages and llm_override is None:
            return evo

        if llm_override is not None:
            parsed = llm_override
        else:
            parsed = await self._query_llm(sora, evo, messages, is_explicit)
            if not parsed:
                return evo

        updated = self.store.apply_evolution_update(
            sora_id,
            parsed,
            is_explicit_feedback=is_explicit,
        )
        raw_facts = parsed.get("new_user_facts")
        if isinstance(raw_facts, list):
            for fact_item in raw_facts[:3]:
                if isinstance(fact_item, str) and fact_item.strip():
                    self.store.add_user_fact(fact_item, source_sora_id=sora_id)

        if updated and self.on_evolved is not None:
            try:
                await self.on_evolved(sora_id, updated)
            except Exception as exc:  # noqa: BLE001
                logger.debug("Callback on_evolved falló: %s", exc)
        return updated

    async def _query_llm(
        self,
        sora: dict[str, Any],
        evo: dict[str, Any],
        messages: list[dict[str, Any]],
        is_explicit: bool,
    ) -> dict[str, Any]:
        convo = "\n".join(f"{m['role']}: {m['emotion_tag']} {m['content']}".strip() for m in messages[-8:])
        existing_facts = [f["fact"] for f in self.store.list_user_facts(limit=15)]
        prompt = (
            f"Personaje: {sora['name']} ({sora['archetype_card']})\n"
            f"Corrección explícita del usuario: {'sí' if is_explicit else 'no'}\n"
            f"Ejes actuales: {json.dumps(evo.get('axes', {}))}\n"
            f"Reglas actuales: {json.dumps(evo.get('learned_rules', []), ensure_ascii=False)}\n"
            f"Hechos ya guardados del usuario: {json.dumps(existing_facts, ensure_ascii=False)}\n\n"
            f"Conversación:\n{convo}"
        )
        payload = {
            "model": self.model,
            "stream": False,
            "format": "json",
            "keep_alive": self.keep_alive,
            "options": {"num_ctx": self.num_ctx, "temperature": 0.2},
            "messages": [
                {"role": "system", "content": _EVOLUTION_SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
        }
        if "qwen3" in self.model.lower():
            payload["think"] = False
        try:
            if self.runtime is None:
                resp = await self._client.post("/api/chat", json=payload)
                resp.raise_for_status()
                raw = resp.json().get("message", {}).get("content", "{}")
            else:
                async with self.runtime.lease(self.model):
                    resp = await self._client.post("/api/chat", json=payload)
                    resp.raise_for_status()
                    raw = resp.json().get("message", {}).get("content", "{}")
            data = json.loads(raw)
            return data if isinstance(data, dict) else {}
        except Exception as exc:  # noqa: BLE001
            logger.debug("EvolutionWorker omitido (Ollama no disponible o JSON inválido): %s", exc)
            return {}
