"""Orquestador cognitivo jerárquico (Niveles 0, 1, 2 y 3) con fillers paralelos y estado sentimental."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

from audio.filler_manager import FillerManager
from core.telemetry import current as current_turn
from memory.companion_store import CompanionStore
from tools.fast_router import try_fast_intent
from tools.local_tools import LocalTools

from brain.architect_client import ArchitectBrain
from brain.ollama_client import OllamaClient, OllamaError
from brain.semantic_router import RoutingDecision, SemanticRouter

logger = logging.getLogger(__name__)

StatePublisher = Callable[[str, str | None], Awaitable[None]]
SpeakFn = Callable[[str], Awaitable[None]]

_EMOTION_REGEX = re.compile(r"^\s*\[([a-zA-Z0-9_]+)\]\s*")

_VALID_EMOTIONS: dict[str, str] = {
    "alegre": "celebrando",
    "celebrando": "celebrando",
    "victoria": "celebrando",
    "feliz": "celebrando",
    "festejo_paz": "festejo_paz",
    "saludo": "saludo",
    "pensando": "pensando",
    "pensando_arquitectura": "pensando_arquitectura",
    "timida": "timida",
    "tímida": "timida",
    "apenada": "timida",
    "explicando": "explicando",
    "senalar": "explicando",
    "señalar": "explicando",
    "confundido": "confundido",
    "confundida": "confundido",
    "asentir": "asentir",
    "negar": "negar",
    "smug": "smug",
    "niyari": "smug",
    "tsundere": "tsundere",
    "puchero": "puchero",
    "tehepero": "tehepero",
    "deredere": "deredere",
    "enamorada": "deredere",
    "shock_anime": "shock_anime",
    "nani": "shock_anime",
    "nya_cat": "nya_cat",
    "nya": "nya_cat",
    "llorar": "llorar",
    "berrinche": "llorar",
    "mareado": "mareado",
    "bostezo": "bostezo",
    "estirarse": "estirarse",
    "hablando": "hablando",
    "programando": "programando",
    "navegando_web": "navegando_web",
    "alerta_sistema": "alerta_sistema",
    "dormida": "modo_gaming_dormida",
    "modo_gaming_dormida": "modo_gaming_dormida",
    "neutral": "hablando",
}


class CognitiveOrchestrator:
    """Coordina Fast-Router -> Nivel 0 Triage -> Nivel 1/2/3 con muletillas y estado sentimental."""

    def __init__(
        self,
        router: SemanticRouter,
        fast_brain: OllamaClient,
        architect: ArchitectBrain,
        tools: LocalTools,
        companion: CompanionStore | None = None,
        base_dir: Path | None = None,
    ) -> None:
        self.router = router
        self.fast_brain = fast_brain
        self.architect = architect
        self.tools = tools
        self.companion = companion
        base = base_dir or Path(__file__).resolve().parent.parent
        self.filler_manager = FillerManager(base)

    async def close(self) -> None:
        await self.router.close()
        await self.fast_brain.close()
        await self.architect.close()
        if self.companion is not None:
            self.companion.flush()

    def _infer_conversational_gesture(self, user_text: str, reply_text: str) -> str:
        low_r = reply_text.lower()
        low_u = user_text.lower()
        if any(w in low_u for w in ("linda", "hermosa", "te quiero", "te amo", "guapa", "bonita")):
            return "timida"
        if low_r.rstrip().endswith("?") and len(low_r) < 110:
            return "confundido"
        if re.match(r"^(s[ií]|claro|por supuesto|exacto|totalmente|de acuerdo|hecho)\b", low_r):
            return "asentir"
        if re.match(r"^(no|tampoco|para nada|imposible|negativo)\b", low_r):
            return "negar"
        if any(w in low_r for w in ("jeje", "jajaja", "obvio", "fácil", "soy la mejor", "claro que sí")):
            return "smug"
        if any(w in low_r for w in ("oops", "ups", "perdón", "se me pasó", "descuid")):
            return "tehepero"
        if any(w in low_r for w in ("¡listo", "genial", "excelente", "logrado", "perfecto", "¡felicidades")):
            return "celebrando"
        if len(low_r) > 75 or any(w in low_r for w in ("porque", "primero", "entonces", "significa", "puedes")):
            return "explicando"
        return "hablando"

    def _parse_emotion(self, text: str, user_text: str = "") -> tuple[str, str]:
        match = _EMOTION_REGEX.match(text)
        if match:
            raw_tag = match.group(1).lower()
            visual_state = _VALID_EMOTIONS.get(raw_tag, "hablando")
            clean_text = text[match.end() :].strip()
            if visual_state == "hablando" and clean_text:
                visual_state = self._infer_conversational_gesture(user_text, clean_text)
            return visual_state, clean_text
        clean_text = text.strip()
        return self._infer_conversational_gesture(user_text, clean_text), clean_text

    def _update_companion_affection(self, user_text: str, reply: str) -> None:
        if not self.companion:
            return
        self.companion.record_interaction()
        lowered = user_text.lower()
        if any(
            c in lowered
            for c in (
                "gracias",
                "te quiero",
                "linda",
                "hermosa",
                "buen trabajo",
                "excelente",
                "te amo",
                "eres genial",
                "genial",
            )
        ):
            self.companion.adjust_affection(3, "cumplido")
        else:
            self.companion.adjust_affection(1, "conversacion")

    async def handle_turn(
        self,
        user_text: str,
        publish_state: StatePublisher,
        speak_text: SpeakFn,
        speak_stream: Callable[[], Awaitable[str]] | None = None,
        play_wav: Callable[[Path], Awaitable[None]] | None = None,
    ) -> str:
        """Procesa un turno completo minimizando silencios > 1s."""
        t0 = time.perf_counter()
        metrics = current_turn()

        # 0. Atajo determinista (<5 ms)
        fast_reply = try_fast_intent(user_text, self.tools)
        if fast_reply is not None:
            logger.info("FastRouter (%.2fs): %s", time.perf_counter() - t0, fast_reply)
            visual_state, clean_fast = self._parse_emotion(fast_reply, user_text)
            if metrics is not None:
                metrics.route = "FAST"
                metrics.router_source = "fast_intent"
                metrics.router_ms = (time.perf_counter() - t0) * 1000.0
                metrics.emotion = visual_state
            self._update_companion_affection(user_text, clean_fast)
            await publish_state(visual_state, clean_fast)
            await speak_text(clean_fast)
            return clean_fast

        # 1. Nivel 0: Corteza Prefrontal (Router Semántico JSON)
        t_router = time.perf_counter()
        decision: RoutingDecision = await self.router.classify(user_text)
        router_ms = (time.perf_counter() - t_router) * 1000.0
        if metrics is not None:
            metrics.route = decision.ruta_seleccionada
            metrics.router_source = decision.origen
            metrics.router_ms = router_ms
            metrics.extra["tool_domains"] = decision.requiere_herramientas
        logger.info(
            "[PERF] Router Nivel 0 (%.0fms) -> %s (complejidad=%d, tools=%s)",
            router_ms,
            decision.ruta_seleccionada,
            decision.complejidad_logica,
            decision.requiere_herramientas,
        )

        # 2. Nivel 1: Charla rápida o herramientas simples (streaming directo)
        if decision.ruta_seleccionada == "NIVEL_1_RAPIDO":
            router_wants_tools = any(t and t != "none" for t in decision.requiere_herramientas)
            use_tools_n1 = router_wants_tools and self.fast_brain.needs_tools(user_text)
            streamed = False
            if speak_stream is not None and not use_tools_n1:
                # La conversación simple puede empezar a hablar mientras Ollama genera.
                raw_reply = await speak_stream()
                streamed = bool(raw_reply.strip())
                if not raw_reply.strip():
                    raw_reply = await self.fast_brain.chat(user_text, tool_domains=decision.requiere_herramientas)
            elif use_tools_n1:
                raw_reply = await self.fast_brain.chat(user_text, tool_domains=decision.requiere_herramientas)
                low_res = raw_reply.lower()
                if "traceback" in low_res or "código de salida: 1" in low_res or "error al ejecutar " in low_res:
                    raw_reply = await self.architect.escalate(user_text, raw_reply)
            else:
                raw_reply = await self.fast_brain.chat(user_text, tool_domains=decision.requiere_herramientas)

            visual_state, clean_reply = self._parse_emotion(raw_reply, user_text)
            if metrics is not None:
                metrics.emotion = visual_state
            self._update_companion_affection(user_text, clean_reply)
            # Publicar estado visual inmediato (< 50ms)
            await publish_state(visual_state, clean_reply)
            if not streamed:
                await speak_text(clean_reply)
            logger.info(
                "[PERF] Turno NIVEL_1_RAPIDO total=%.0fms (router=%.0fms, streamed=%s)",
                (time.perf_counter() - t0) * 1000.0,
                router_ms,
                streamed,
            )
            return clean_reply

        # 3. Nivel 2 (Operativo) o Nivel 3 (Arquitecto): disparar filler instantáneo
        cat = (
            "programando"
            if (
                "browser_use" in decision.requiere_herramientas
                or "filesystem_code" in decision.requiere_herramientas
                or self.fast_brain.needs_tools(user_text)
            )
            else "pensando"
        )
        visual_state = (
            "pensando_arquitectura"
            if decision.ruta_seleccionada == "NIVEL_3_ARQUITECTO"
            else ("navegando_web" if "browser_use" in decision.requiere_herramientas else "programando")
        )
        await publish_state(visual_state, decision.respuesta_filler)

        # Reproducir muletilla de audio al milisegundo 0 para ocultar el retraso de computación
        filler_wav = self.filler_manager.get_filler_path(cat)
        filler_task: asyncio.Task[None] | None = None
        if filler_wav and play_wav is not None:
            filler_task = asyncio.create_task(play_wav(filler_wav))
        elif decision.respuesta_filler:
            filler_task = asyncio.create_task(speak_text(decision.respuesta_filler))

        async def run_heavy() -> str:
            if decision.ruta_seleccionada == "NIVEL_3_ARQUITECTO":
                # En Nivel 3 siempre mantenemos acceso real a herramientas
                if (
                    any(
                        t in decision.requiere_herramientas
                        for t in (
                            "filesystem_code",
                            "terminal_runner",
                            "os_control",
                            "browser_use",
                            "vision_screen",
                            "documents",
                            "app_control",
                            "task_planner",
                        )
                    )
                    or self.fast_brain.needs_tools(user_text)
                    or self.architect.cfg.mode == "local_ollama"
                ):
                    if "browser_use" in decision.requiere_herramientas:
                        await publish_state("navegando_web", None)
                    else:
                        await publish_state("programando", None)
                    res = await self.fast_brain.chat(
                        user_text,
                        force_tools=True,
                        model_override=self.architect.cfg.local_model,
                        max_steps=8,
                        tool_domains=decision.requiere_herramientas,
                    )
                    low_res = res.lower()
                    if "código de salida: 1" in low_res or "traceback" in low_res:
                        return await self.architect.escalate(user_text, res)
                    return res
                return await self.architect.solve(user_text)

            # Nivel 2 Operativo: herramientas filtradas por dominio para máxima precisión
            try:
                res = await self.fast_brain.chat(
                    user_text,
                    force_tools=True,
                    max_steps=8,
                    tool_domains=decision.requiere_herramientas,
                )
                low_res = res.lower()
                if "traceback" in low_res or "código de salida: 1" in low_res or "error al ejecutar " in low_res:
                    return await self.architect.escalate(user_text, res)
                return res
            except OllamaError as exc:
                return await self.architect.escalate(user_text, str(exc))

        heavy_task = asyncio.create_task(run_heavy())
        raw_final_reply = await heavy_task

        if filler_task is not None and not filler_task.done():
            # Esperar pacíficamente que el audio de la muletilla concluya
            await asyncio.gather(filler_task, return_exceptions=True)

        visual_state, clean_final = self._parse_emotion(raw_final_reply, user_text)
        if metrics is not None:
            metrics.emotion = visual_state
        self._update_companion_affection(user_text, clean_final)
        logger.info(
            "Respuesta %s (%.2fs) [Emoción: %s]: %s",
            decision.ruta_seleccionada,
            time.perf_counter() - t0,
            visual_state,
            clean_final,
        )
        await publish_state(visual_state, clean_final)
        await speak_text(clean_final)
        return clean_final
