"""Orquestador Sora: Router Jerárquico 3 Niveles + STT + Piper Lip-Sync + WebSocket."""

from __future__ import annotations

import asyncio
import logging
import multiprocessing
import os
import re
from dataclasses import replace
from typing import Any

from audio.chime import ensure_wake_chime_wav
from audio.stt import SpeechToTextListener
from audio.tts import PiperTTSEngine
from brain.architect_client import ArchitectBrain
from brain.evolution_worker import EvolutionWorker
from brain.model_providers import ModelProviderClient, ProviderError
from brain.model_runtime import get_model_runtime
from brain.ollama_client import OllamaClient, OllamaError
from brain.orchestrator import CognitiveOrchestrator
from brain.semantic_router import SemanticRouter
from brain.sora_prompt_assembler import TAG_TO_VISUAL_STATE, assemble_sora_messages, strip_emotion_tag
from brain.vram_manager import unload_all_models
from config import BASE_DIR, config
from core.win_hardening import attach_self_to_kill_on_close_job
from integrations.alexa import AlexaIntegration
from integrations.events import EventBus
from integrations.external import (
    BlePresenceIntegration,
    BroadlinkIrIntegration,
    SerialBridgeIntegration,
)
from integrations.inbound import InboundChannel
from integrations.media_keys import MediaKeysIntegration
from integrations.policy import reset_remote_mode, set_remote_mode
from integrations.registry import IntegrationRegistry
from integrations.secrets import SecretStore
from integrations.spotify import SpotifyIntegration
from integrations.tuya import TuyaIntegration
from memory.memory_store import MemoryStore
from memory.reminder_manager import ReminderManager
from memory.sora_store import SoraStore, resolve_user_data_dir
from os_adapters.audio_ducking import AudioDucker
from server.feature_flags import is_flag_enabled
from server.http_api import create_sora_api_app, start_uvicorn_task
from server.local_auth import get_or_create_api_token
from server.ws_server import PetWebSocketServer
from tools.confirmation_manager import ConfirmationManager
from tools.hardware_profiler import HardwareAlert, HardwareProfiler, HardwareSnapshot
from tools.local_tools import LocalTools
from tools.system_guardian import SystemGuardian

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
# Silenciar trazas de sondeo TCP vacío (checkWsServerUp) sobre el puerto WebSocket
logging.getLogger("websockets.server").setLevel(logging.CRITICAL)
logger = logging.getLogger("sora")


def get_active_window_title() -> str:
    """Obtiene el título de la ventana activa en Windows sin dependencias externas."""
    try:
        import ctypes
        hwnd = ctypes.windll.user32.GetForegroundWindow()
        if hwnd:
            length = ctypes.windll.user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buff = ctypes.create_unicode_buffer(length + 1)
                ctypes.windll.user32.GetWindowTextW(hwnd, buff, length + 1)
                return buff.value
    except Exception:
        pass
    return ""


def extract_wake_command(text: str, wake_words: tuple[str, ...]) -> tuple[bool, str]:
    """Detecta si el texto incluye el nombre 'Sora' y devuelve el comando limpio."""
    lowered = text.lower().strip()
    names = "|".join(re.escape(w) for w in sorted(wake_words, key=len, reverse=True))
    pattern = rf"(?:^|[\s¡¿,.:;!?-]+)(?:(?:oye|hey|hola)[\s,.:;!?¡¿-]+)?(?:{names})\b[\s,.:;!?¡¿-]*"
    match = re.search(pattern, lowered)
    if match:
        cleaned = (text[: match.start()] + " " + text[match.end() :]).strip(" ,.:;!?¡¿-")
        return True, cleaned
    return False, text


async def run_assistant() -> None:
    loop = asyncio.get_running_loop()

    memory = MemoryStore(config.memory.memory_dir)
    sora_store = SoraStore(resolve_user_data_dir(config.memory.memory_dir))
    active_sora_id: str | None = None

    def provide_sora_messages(user_text: str) -> tuple[list[dict[str, str]], dict[str, Any]] | None:
        if not active_sora_id:
            return None
        sora = sora_store.get_sora(active_sora_id)
        if sora is None:
            return None
        history = sora_store.get_recent_messages(active_sora_id, limit=12)
        msgs = assemble_sora_messages(
            sora,
            sora.get("evolution"),
            history,
            user_text,
            max_history_messages=config.ollama.max_history_messages,
            user_profile=sora_store.get_user_profile(),
            user_facts=sora_store.list_user_facts(limit=10),
        )
        return msgs, sora["core_dna"].get("llm_params", {})

    reminders = ReminderManager(config.memory.memory_dir)
    confirmations = ConfirmationManager(default_timeout=30.0)
    integration_events = EventBus()
    integration_inbound = InboundChannel()
    integration_registry = IntegrationRegistry(
        secrets=SecretStore(),
        confirmations=confirmations,
        event_bus=integration_events,
        inbound=integration_inbound,
    )
    # Spotify queda listo pero desactivado por defecto (requiere cuenta Premium para controlar reproducción).
    if is_flag_enabled("integrations", "spotify"):
        integration_registry.register(
            SpotifyIntegration(
                config=integration_registry.config,
                secrets=integration_registry.secrets,
                api_port=int(os.environ.get("SORA_API_PORT", "8766")),
            )
        )
    integration_registry.register(MediaKeysIntegration())
    # Alexa queda lista pero desactivada por defecto hasta publicar la skill y el túnel/relay.
    alexa_integration: AlexaIntegration | None = None
    if is_flag_enabled("integrations", "alexa"):
        alexa_integration = AlexaIntegration(
            config=integration_registry.config,
            secrets=integration_registry.secrets,
        )
        integration_registry.register(alexa_integration)
    integration_registry.register(
        TuyaIntegration(
            config=integration_registry.config,
            secrets=integration_registry.secrets,
        )
    )
    integration_registry.register(
        BroadlinkIrIntegration(
            config=integration_registry.config,
            secrets=integration_registry.secrets,
        )
    )
    integration_registry.register(
        SerialBridgeIntegration(
            config=integration_registry.config,
            secrets=integration_registry.secrets,
        )
    )
    integration_registry.register(
        BlePresenceIntegration(
            config=integration_registry.config,
            secrets=integration_registry.secrets,
        )
    )
    routing = config.model_routing
    model_runtime = get_model_runtime(
        config.ollama.base_url,
        (
            config.ollama.model,
            config.ollama.router_model,
            config.ollama.heavy_model,
            config.ollama.vision_model,
            routing.reasoning_model if routing.reasoning_provider == "ollama" else "",
            routing.fallback_model if routing.fallback_provider == "ollama" else "",
        ),
    )
    provider_client = ModelProviderClient()
    cloud_target = {
        "provider": routing.reasoning_provider,
        "model": routing.reasoning_model,
        "base_url": routing.reasoning_base_url,
    }
    cloud_fallback = {
        "provider": routing.fallback_provider,
        "model": routing.fallback_model,
        "base_url": routing.fallback_base_url,
    }
    logger.info(
        "Enrutador de modelos: modo=%s fast_local=%s reasoning=%s/%s respaldo=%s/%s",
        routing.mode,
        routing.fast_model,
        routing.reasoning_provider or "local degradado",
        routing.reasoning_model or config.ollama.model,
        routing.fallback_provider or "desactivado",
        routing.fallback_model or "",
    )
    architect_cfg = config.architect
    if routing.reasoning_provider == "ollama" and routing.reasoning_model:
        architect_cfg = replace(architect_cfg, local_model=routing.reasoning_model)
    elif routing.reasoning_provider in ("openai", "anthropic", "gemini", "openrouter"):
        architect_cfg = replace(architect_cfg, local_model=config.ollama.model, mode="external_api")
    else:
        architect_cfg = replace(architect_cfg, local_model=config.ollama.model, mode="local_ollama")
    architect = ArchitectBrain(
        cfg=architect_cfg,
        ollama_base_url=config.ollama.base_url,
        workspace_dir=config.tools.workspace_dir,
        routing=routing,
        provider_client=provider_client,
        runtime=model_runtime,
    )
    tools = LocalTools(
        memory=memory,
        workspace_dir=config.tools.workspace_dir,
        ollama_base_url=config.ollama.base_url,
        ollama_model=config.ollama.model,
        vision_model=config.ollama.vision_model,
        architect=architect,
        reminders=reminders,
        confirmations=confirmations,
        preferred_browser=config.browser.preferred,
        enabled_features={
            "terminal": config.features.terminal,
            "gui_control": config.features.gui_control,
            "web_agent": config.features.web_agent,
            "vision": config.features.vision,
            "documents": config.features.documents,
        },
        integrations=integration_registry,
        model_runtime=model_runtime,
    )
    fast_brain = OllamaClient(
        cfg=config.ollama,
        tools=tools.schemas,
        tool_executor=tools.execute_async,
        system_prompt_provider=memory.build_system_prompt,
        tool_schema_provider=tools.get_schemas,
        sora_messages_provider=provide_sora_messages,
        extra_tool_hint=integration_registry.tool_hints(),
        runtime=model_runtime,
        provider_client=provider_client,
        cloud_target=cloud_target,
        cloud_fallback=cloud_fallback,
        cloud_mode=routing.mode == "cloud",
        routing_mode=routing.mode,
    )
    router = SemanticRouter(
        base_url=config.ollama.base_url,
        model=config.ollama.router_model,
        keep_alive=config.ollama.keep_alive,
        domains_provider=tools.known_domains,
        runtime=model_runtime,
        provider_client=provider_client,
        cloud_target=cloud_target,
        cloud_fallback=cloud_fallback,
        cloud_mode=routing.mode == "cloud",
    )
    orchestrator = CognitiveOrchestrator(
        router=router,
        fast_brain=fast_brain,
        architect=architect,
        tools=tools,
        companion=memory.companion,
    )

    wake_word_enabled = config.stt.wake_word_enabled
    awaiting_command = False
    speech_started_in_window = False
    mic_muted = False
    restore_mute_after_turn = False
    gaming_mode = False
    coworker_continuous_mic = False
    headphones_mode = config.stt.headphones_mode
    ducker = AudioDucker(enabled=config.tts.audio_ducking)
    wake_chime_path = ensure_wake_chime_wav(BASE_DIR / "assets" / "wake_chime.wav")
    stt: SpeechToTextListener | None = None
    awaiting_timeout_task: asyncio.Task[None] | None = None

    def cancel_awaiting_timer() -> None:
        nonlocal awaiting_timeout_task
        if awaiting_timeout_task is not None and not awaiting_timeout_task.done():
            awaiting_timeout_task.cancel()
        awaiting_timeout_task = None

    def start_awaiting_timer() -> None:
        nonlocal awaiting_timeout_task
        cancel_awaiting_timer()

        async def _timeout_watcher() -> None:
            nonlocal awaiting_command, speech_started_in_window, coworker_continuous_mic
            try:
                await asyncio.sleep(config.stt.followup_window_seconds)
                # Si está en modo compañero continuo con Alt+S, NUNCA se agota la escucha
                if awaiting_command and not speech_started_in_window and not coworker_continuous_mic:
                    logger.info("Ventana de escucha agotada sin petición; volviendo a reposo.")
                    awaiting_command = False
                    if stt is not None and stt.is_listening:
                        await asyncio.to_thread(stt.abort_wait)
                    await ws_server.broadcast_state("idle")
            except asyncio.CancelledError:
                pass

        awaiting_timeout_task = asyncio.create_task(_timeout_watcher())

    async def broadcast_companion_state() -> None:
        await ws_server.broadcast_state(
            "companion_state",
            afecto=memory.companion.affection,
            humor=memory.companion.mood,
            energia=memory.companion.energy,
            etiqueta=memory.companion.get_affection_label(),
            recuerdos=memory.companion.memories,
        )

    last_text_turn: tuple[str, float] = ("", 0.0)

    async def on_client_command(data: dict[str, Any]) -> None:
        nonlocal wake_word_enabled, awaiting_command, speech_started_in_window
        nonlocal mic_muted, restore_mute_after_turn, gaming_mode, coworker_continuous_mic, last_text_turn
        action = data.get("accion")
        if action == "activar":
            # Toggle Alt+S: Si ya está en modo continuo, lo apaga; si está apagado, lo abre permanentemente
            coworker_continuous_mic = not coworker_continuous_mic
            if coworker_continuous_mic:
                cancel_awaiting_timer()
                mic_muted = False
                awaiting_command = True
                speech_started_in_window = True
                if stt is not None:
                    stt.set_microphone(True)
                    stt.clear_queue()
                    await asyncio.to_thread(stt.force_start)
                logger.info("Modo Compañero / Micrófono Abierto ACTIVADO con Alt+S.")
                await ws_server.broadcast_state(
                    "escuchando",
                    texto="🎙️ Micrófono abierto continuo (Modo Compañero). Habla cuando quieras o pulsa Alt+S para silenciar.",
                )
            else:
                cancel_awaiting_timer()
                awaiting_command = False
                speech_started_in_window = False
                if stt is not None and stt.is_recording:
                    await asyncio.to_thread(stt.force_stop)
                mic_muted = True
                if stt is not None:
                    stt.set_microphone(False)
                logger.info("Modo Compañero / Micrófono DESACTIVADO con Alt+S.")
                await ws_server.broadcast_state("idle", texto="Micrófono silenciado (Alt+S para hablar).")
        elif action == "mic":
            enabled = bool(data.get("activo", True))
            mic_muted = not enabled
            restore_mute_after_turn = False
            if not enabled:
                cancel_awaiting_timer()
                awaiting_command = False
            if stt is not None:
                stt.set_microphone(enabled)
            logger.info("Micrófono %s.", "activado" if enabled else "silenciado")
            await ws_server.broadcast_state("idle")
        elif action == "wake_word":
            wake_word_enabled = bool(data.get("activo", True))
            cancel_awaiting_timer()
            awaiting_command = False
            logger.info(
                "Activación por nombre ('Hey Sora' / 'Sora'): %s.",
                "ACTIVA" if wake_word_enabled else "DESACTIVADA (micrófono continuo)",
            )
        elif action == "cambiar_voz":
            voice_spec = str(data.get("voz", "")).strip()
            if voice_spec:
                try:
                    loaded_name = await asyncio.to_thread(tts.reload_voice, voice_spec)
                    logger.info("Voz actualizada en caliente: %s", loaded_name)
                except Exception as exc:  # noqa: BLE001
                    logger.warning("No se pudo cambiar la voz a '%s': %s", voice_spec, exc)
        elif action == "cambiar_motor_tts":
            motor = str(data.get("motor", "piper")).strip().lower()
            active_engine = await asyncio.to_thread(tts.set_engine, motor)
            logger.info("Motor TTS activo: %s (solicitado=%s)", active_engine, motor)
            await ws_server.broadcast_state("idle", texto=f"Motor de voz: {active_engine}")
        elif action == "configurar_tts":
            cfg_payload = data.get("config") if isinstance(data.get("config"), dict) else data
            status = await asyncio.to_thread(tts.configure_hot, cfg_payload)
            rvc_tag = f" + RVC ({status['rvc_mode']})" if status.get("rvc_active") else ""
            logger.info(
                "TTS actualizado en vivo: activo=%s (solicitado=%s)%s",
                status["active_engine"],
                status["requested_engine"],
                rvc_tag,
            )
            await ws_server.broadcast_extra(tts_status=status)
        elif action == "modo_audifonos":
            headphones_mode = bool(data.get("activo", False))
            logger.info("Modo Audífonos (barge-in por voz): %s", "ACTIVO" if headphones_mode else "DESACTIVADO")
        elif action == "probar_voz":
            sample = str(data.get("texto", "Hola, así suena mi voz actual. ¿Qué te parece?")).strip()
            if sample:
                asyncio.create_task(play_voice_preview(sample))
        elif action == "gaming":
            gaming_mode = bool(data.get("activo", False))
            if gaming_mode:
                cancel_awaiting_timer()
                awaiting_command = False
                freed = await unload_all_models(config.ollama.base_url, model_runtime)
                logger.info("Modo Gaming activado. VRAM liberada: %s", freed or "ninguna")
                await ws_server.broadcast_state("modo_gaming_dormida")
            else:
                logger.info("Modo Gaming desactivado.")
                await ws_server.broadcast_state("idle")
        elif action == "activar_sora":
            sid = str(data.get("sora_id", "")).strip()
            if sid:
                await activate_sora_session(sid)
        elif action in ("enviar_texto", "chat"):
            raw_text = str(data.get("texto", "")).strip()
            if raw_text:
                import time as _time
                now_ts = _time.monotonic()
                if raw_text == last_text_turn[0] and (now_ts - last_text_turn[1]) < 0.85:
                    logger.info("Texto duplicado inmediato ignorado (%d caracteres).", len(raw_text))
                    return
                last_text_turn = (raw_text, now_ts)
                logger.info("Texto recibido desde interfaz (%d caracteres).", len(raw_text))
                await ws_server.broadcast_state("chat_usuario", texto=raw_text)
                handled, _approved = confirmations.try_resolve_from_text(raw_text)
                if handled:
                    return
                asyncio.create_task(process_user_turn(raw_text, source="texto"))
        elif action == "confirmar_accion":
            req_id = data.get("id")
            aprobado = bool(data.get("aprobado", False))
            resolved = confirmations.resolve(aprobado, str(req_id) if req_id else None)
            logger.info("Confirmación recibida por WebSocket (id=%s, aprobado=%s, resuelta=%s)", req_id, aprobado, resolved)
        elif action == "afecto_evento":
            puntos = int(data.get("puntos", 0))
            tipo = str(data.get("tipo", "evento"))
            nuevo = memory.companion.adjust_affection(puntos, tipo)
            logger.info("Evento de afecto recibido de Electron: %+d por '%s' (total: %d)", puntos, tipo, nuevo)
            await broadcast_companion_state()
        elif action == "interaccion_anatomica":
            zona = str(data.get("zona", "cuerpo"))
            reaccion = str(data.get("reaccion", "contacto"))
            puntos = int(data.get("puntos", 0))
            if puntos != 0:
                nuevo = memory.companion.adjust_affection(puntos, f"tacto_{zona}_{reaccion}")
                logger.info("Interacción anatómica en '%s' (%s): %+d (afecto total: %d)", zona, reaccion, puntos, nuevo)
            else:
                logger.info("Interacción anatómica en '%s' (%s)", zona, reaccion)
            await broadcast_companion_state()
        elif action == "obtener_estado_waifu":
            await broadcast_companion_state()
        elif action == "guardar_recuerdo_waifu":
            rec_texto = str(data.get("texto", "")).strip()
            if rec_texto:
                memory.companion.add_user_memory(rec_texto)
                await broadcast_companion_state()
        elif action == "eliminar_recuerdo_waifu":
            rec_texto = str(data.get("texto", "")).strip()
            if rec_texto:
                memory.companion.remove_user_memory(rec_texto)
                await broadcast_companion_state()
        elif action == "modificar_companera":
            memory.companion.set_companion_stats(
                affection=data.get("afecto"),
                mood=data.get("humor"),
                energy=data.get("energia"),
            )
            await broadcast_companion_state()
        elif action == "obtener_personalidad":
            await ws_server.broadcast_extra(personalidad=memory.personality.get_state())
            await broadcast_companion_state()
        elif action == "integracion_estado":
            await ws_server.broadcast_extra(integraciones=integration_registry.estado())
        elif action == "actualizar_personalidad":
            patch = data.get("personalidad") if isinstance(data.get("personalidad"), dict) else data
            updated = memory.personality.update(patch)
            if data.get("reset_chat", True):
                fast_brain._history.clear()
            await ws_server.broadcast_extra(personalidad=updated)
            if data.get("saludar") and updated.get("first_mes"):
                greeting = str(updated["first_mes"])
                await ws_server.broadcast_state("saludo", texto=greeting)
                await ws_server.broadcast_state("chat_respuesta", texto=greeting)
                asyncio.create_task(tts.speak(greeting))
        elif action == "aplicar_pack_hub":
            manifest = data.get("manifest")
            if isinstance(manifest, dict):
                try:
                    updated = memory.personality.apply_sora_pack(manifest)
                    card_data = (manifest.get("card") or {}).get("data") or manifest.get("data") or {}
                    ext = card_data.get("extensions") if isinstance(card_data.get("extensions"), dict) else {}
                    tama = ext.get("sora_tamagotchi")
                    if isinstance(tama, dict) and isinstance(tama.get("initial_stats"), dict):
                        st = tama["initial_stats"]
                        memory.companion.set_companion_stats(
                            affection=st.get("bond"),
                            energy=st.get("energy"),
                        )
                    svoice = ext.get("sora_voice")
                    if isinstance(svoice, dict) and svoice.get("engine") in ("piper", "kokoro"):
                        vcfg: dict[str, Any] = {"engine": svoice["engine"]}
                        if svoice["engine"] == "kokoro" and svoice.get("preset_id"):
                            vcfg["kokoro_voice"] = svoice["preset_id"]
                        await asyncio.to_thread(tts.configure_hot, vcfg)
                    fast_brain._history.clear()
                    await ws_server.broadcast_extra(personalidad=updated)
                    await broadcast_companion_state()
                    greeting = str(updated.get("first_mes") or "").strip()
                    if greeting:
                        await ws_server.broadcast_state("saludo", texto=greeting)
                        await ws_server.broadcast_state("chat_respuesta", texto=greeting)
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Error aplicando sora_pack de Sora Hub: %s", exc)

    ws_server = PetWebSocketServer(config.ws, on_client_command=on_client_command)

    async def on_audio_level(level: float, onset: bool = False) -> None:
        await ws_server.broadcast_extra(
            nivel=round(level, 3),
            onset=bool(onset),
            tts_active=level > 0.01,
        )

    tts = PiperTTSEngine(config.tts, loop=loop, on_audio_level=on_audio_level)

    async def publish_state(estado: str, texto: str | None) -> None:
        if texto is not None:
            await ws_server.broadcast_state(estado, texto=texto)
        else:
            await ws_server.broadcast_state(estado)

    tools.publish_state = publish_state

    turn_lock = asyncio.Lock()

    async def play_voice_preview(sample: str) -> None:
        async with turn_lock:
            await ws_server.broadcast_state("hablando")
            try:
                await tts.speak(sample)
            finally:
                await ws_server.broadcast_state("idle")

    async def on_stream_emotion_tag(raw_tag: str) -> None:
        from brain.orchestrator import _VALID_EMOTIONS

        key = raw_tag.strip().lower()
        visual = TAG_TO_VISUAL_STATE.get(key) or _VALID_EMOTIONS.get(key, "hablando")
        await ws_server.broadcast_extra(emotion_tag=f"[{key}]")
        await publish_state(visual, None)

    async def on_sora_evolved(sid: str, evolution: dict[str, Any]) -> None:
        if sid == active_sora_id:
            await ws_server.broadcast_extra(sora_evolution=evolution, sora_id=sid)

    evolution_worker = EvolutionWorker(
        store=sora_store,
        ollama_base_url=config.ollama.base_url,
        model=config.ollama.model,
        num_ctx=config.ollama.num_ctx,
        keep_alive=config.ollama.keep_alive,
        on_evolved=on_sora_evolved,
        runtime=model_runtime,
    )

    async def activate_sora_session(sid: str) -> None:
        nonlocal active_sora_id
        sora = sora_store.get_sora(sid)
        if sora is None:
            return
        active_sora_id = sid
        fast_brain._history.clear()
        v_updates: dict[str, object] = {"engine": sora["voice_provider"]}
        if sora["voice_provider"] == "piper":
            v_updates["voice"] = sora["voice_id"]
        elif sora["voice_provider"] == "kokoro":
            v_updates["kokoro_voice"] = sora["voice_id"]
        elif sora["voice_provider"] == "fish_audio":
            v_updates["fish_voice_id"] = sora["voice_id"]
            if sora["fallback_voice_provider"] == "piper":
                v_updates["voice"] = sora["fallback_voice_id"]
        await asyncio.to_thread(tts.configure_hot, v_updates)
        await ws_server.broadcast_extra(sora_activated=sora)

    async def on_sora_deleted(sid: str) -> None:
        nonlocal active_sora_id
        if active_sora_id == sid:
            active_sora_id = None
            fast_brain._history.clear()

    sora_api_app = create_sora_api_app(
        sora_store,
        tts,
        ollama_base_url=config.ollama.base_url,
        ollama_model=config.ollama.model,
        num_ctx=config.ollama.num_ctx,
        on_activate=activate_sora_session,
        on_deleted=on_sora_deleted,
        integration_registry=integration_registry,
        local_api_token=get_or_create_api_token(config.memory.memory_dir / "integrations" / "api.token"),
        model_runtime=model_runtime,
    )
    api_server: Any = None
    api_task: asyncio.Task[None] | None = None

    async def process_user_turn(user_text: str, source: str = "voz", speak: bool = True) -> str:
        nonlocal awaiting_command, speech_started_in_window, mic_muted, restore_mute_after_turn, coworker_continuous_mic
        async with turn_lock:
            cancel_awaiting_timer()
            logger.info("[TURNO %s] Petición recibida (%d caracteres).", source.upper(), len(user_text))
            await ws_server.broadcast_state("pensando", user_message=user_text)
            ducker.duck()

            if stt is not None and not coworker_continuous_mic:
                stt.set_microphone(False)

            turn_sora_id = active_sora_id
            reply_result = ""

            async def _silent_speak(_text: str) -> None:
                return None

            speak_text_fn = tts.speak if speak else _silent_speak
            speak_stream_fn = (
                (lambda: tts.speak_stream(fast_brain.chat_stream(user_text, on_emotion_tag=on_stream_emotion_tag)))
                if speak
                else None
            )
            play_wav_fn = tts.play_wav_file if speak else None

            try:
                reply_result = await orchestrator.handle_turn(
                    user_text=user_text,
                    publish_state=publish_state,
                    speak_text=speak_text_fn,
                    speak_stream=speak_stream_fn,
                    play_wav=play_wav_fn,
                )
                await ws_server.broadcast_state("chat_respuesta", texto=reply_result)
                if turn_sora_id:
                    tag, clean = strip_emotion_tag(reply_result)
                    sora_store.append_chat_message(turn_sora_id, "user", user_text)
                    sora_store.append_chat_message(turn_sora_id, "assistant", clean, emotion_tag=tag)
                    sora_store.touch_last_active(turn_sora_id)
                    evolution_worker.notify_turn(turn_sora_id, user_text)
            except OllamaError as exc:
                logger.error("Fallo del cerebro local: %s", exc)
                reply_result = "No pude comunicarme bien con el modelo local de Ollama."
                await ws_server.broadcast_state("confundido", texto=reply_result, es_error=True)
                await asyncio.sleep(2.0)
            except ProviderError as exc:
                logger.warning("Proveedor de modelos no disponible (%s).", exc.code)
                reply_result = "No pude usar el proveedor configurado. Revisa la conexión, la cuota o el respaldo."
                await ws_server.broadcast_state("confundido", texto=reply_result, es_error=True)
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error procesando turno del usuario")
                reply_result = f"Ocurrió un error inesperado: {exc}"
                await ws_server.broadcast_state("confundido", texto=reply_result, es_error=True)
            finally:
                ducker.restore()
                cancel_awaiting_timer()
                speech_started_in_window = False
                await broadcast_companion_state()
                if coworker_continuous_mic:
                    # El micrófono se queda abierto para seguir hablando mientras trabaja
                    awaiting_command = True
                    mic_muted = False
                    if stt is not None:
                        stt.clear_queue()
                        stt.set_microphone(True)
                    logger.info("[ESTADO] -> escuchando (Modo Compañero activo)")
                    await ws_server.broadcast_state("escuchando", texto="Micrófono abierto")
                else:
                    awaiting_command = False
                    if restore_mute_after_turn:
                        mic_muted = True
                        restore_mute_after_turn = False
                    if stt is not None:
                        stt.clear_queue()
                        if not mic_muted and not gaming_mode:
                            stt.set_microphone(True)
                    logger.info("[ESTADO] -> idle")
                    await ws_server.broadcast_state("idle")
            return reply_result

    async def handle_inbound_request(texto: str, origen: str, hablar: bool) -> str:
        token = set_remote_mode(True)
        try:
            return await process_user_turn(texto, source=f"integracion:{origen}", speak=hablar)
        finally:
            reset_remote_mode(token)

    integration_inbound.set_handler(handle_inbound_request)
    if alexa_integration is not None:
        alexa_integration.set_submitter(handle_inbound_request)

    async def on_listening() -> None:
        nonlocal speech_started_in_window
        # Barge-in seguro: solo interrumpe por voz si el usuario usa audífonos (evita auto-eco con altavoces)
        if tts.is_speaking:
            if headphones_mode:
                logger.info("[BARGE-IN] Interrupción de voz detectada; deteniendo síntesis de audio.")
                tts.interrupt()
                await ws_server.broadcast_state("escuchando")
            return

        if not gaming_mode and (not wake_word_enabled or awaiting_command):
            if awaiting_command:
                speech_started_in_window = True
                cancel_awaiting_timer()
            logger.info("[ESTADO] -> escuchando")
            await ws_server.broadcast_state("escuchando")

    async def on_thinking() -> None:
        if not gaming_mode and (not wake_word_enabled or awaiting_command):
            logger.info("[ESTADO] -> pensando")
            await ws_server.broadcast_state("pensando")

    async def on_user_audio_level(level: float) -> None:
        """Nivel de voz del usuario: permite que el avatar asienta al escuchar."""
        await ws_server.broadcast_extra(nivel_usuario=round(level, 3))

    stt = SpeechToTextListener(
        cfg=config.stt,
        loop=loop,
        on_speech_start=on_listening,
        on_speech_end=on_thinking,
        on_audio_level=on_user_audio_level,
    )

    async def on_gaming_change(is_gaming: bool) -> None:
        nonlocal gaming_mode
        gaming_mode = is_gaming
        if stt is not None:
            stt.set_microphone(False if is_gaming else not mic_muted)
        await ws_server.broadcast_state("modo_gaming_dormida" if is_gaming else "idle")

    async def on_ram_alert(ram_pct: float) -> None:
        if gaming_mode:
            return
        aviso = f"Alerta del sistema: el uso de memoria RAM subió a {ram_pct:.0f} por ciento."
        logger.warning(aviso)
        await ws_server.broadcast_state("alerta_sistema", texto=aviso)
        if stt is not None:
            stt.set_microphone(False)
        try:
            await tts.speak(aviso)
        finally:
            if stt is not None and not mic_muted and not gaming_mode:
                stt.set_microphone(True)
            await ws_server.broadcast_state("idle")

    async def on_hardware_snapshot(snapshot: HardwareSnapshot) -> None:
        await ws_server.broadcast_extra(hardware_snapshot=snapshot.to_dict())

    async def on_hardware_alert(alert: HardwareAlert) -> None:
        logger.warning("Alerta de hardware: %s", alert.message)
        await ws_server.broadcast_extra(hardware_alert=alert.to_dict())

    hardware_profiler = HardwareProfiler(
        ollama_base_url=config.ollama.base_url,
        active_interval=config.hardware_profiler.active_interval,
        idle_interval=config.hardware_profiler.idle_interval,
        gpu_refresh_interval=config.hardware_profiler.gpu_refresh_interval,
        report_interval=config.hardware_profiler.report_interval,
        ollama_timeout=config.hardware_profiler.ollama_timeout,
        command_timeout=config.hardware_profiler.command_timeout,
        alert_cooldown=config.hardware_profiler.alert_cooldown,
        error_backoff=config.hardware_profiler.error_backoff,
        max_interval=config.hardware_profiler.max_interval,
        error_backoff_threshold=config.hardware_profiler.error_backoff_threshold,
        on_snapshot=on_hardware_snapshot,
        on_alert=on_hardware_alert,
    )
    guardian = SystemGuardian(
        ollama_base_url=config.ollama.base_url,
        on_gaming_change=on_gaming_change,
        on_ram_alert=on_ram_alert,
        ram_threshold=config.guardian.ram_threshold,
        poll_interval=config.guardian.poll_interval,
        extra_ides=config.guardian.extra_ides,
        extra_games=config.guardian.extra_games,
        runtime=model_runtime,
    )
    guardian_task: asyncio.Task[None] | None = None
    hardware_task: asyncio.Task[None] | None = None
    heartbeat_task: asyncio.Task[None] | None = None

    async def companion_heartbeat_loop() -> None:
        """Verifica cada 15 min si Sora debe tomar iniciativa propia proactiva."""
        while True:
            try:
                await asyncio.sleep(900)  # Cada 15 minutos
                if gaming_mode or mic_muted:
                    continue
                if not memory.personality.get_state().get("allow_proactive", True):
                    continue
                active_title = await asyncio.to_thread(get_active_window_title)
                initiative = memory.companion.check_heartbeat_initiative(active_title)
                if initiative:
                    estado, frase = initiative
                    logger.info("[HEARTBEAT] Iniciativa proactiva de Sora (%s): %s", estado, frase)
                    await ws_server.broadcast_state(estado, texto=frase)
                    await ws_server.broadcast_state("chat_respuesta", texto=frase)
                    if stt is not None:
                        stt.set_microphone(False)
                    try:
                        await tts.speak(frase)
                    finally:
                        if stt is not None and not mic_muted and not gaming_mode:
                            stt.set_microphone(True)
                        await ws_server.broadcast_state("idle")
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error en bucle de iniciativa de compañera: %s", exc)

    async def on_confirmation_prompt(payload: dict[str, Any]) -> None:
        resumen = payload.get("resumen", "acción crítica")
        detalles = payload.get("detalles", "")
        aviso = f"Necesito tu confirmación para {resumen}. Responde sí o no."
        texto_chat = f"⚠️ Confirmación requerida: {resumen}\n{detalles}\nResponde 'sí' para aprobar o 'no' para cancelar."
        await ws_server.broadcast_state("alerta_sistema", texto=texto_chat, confirmacion=payload)
        await ws_server.broadcast_state("chat_respuesta", texto=texto_chat)
        if not gaming_mode:
            if stt is not None:
                stt.set_microphone(False)
            try:
                await tts.speak(aviso)
            finally:
                if stt is not None and not mic_muted and not gaming_mode:
                    stt.set_microphone(True)
                await ws_server.broadcast_state("idle")

    confirmations.on_prompt = on_confirmation_prompt

    async def on_reminder_due(item: dict[str, Any]) -> None:
        estado, frase = ReminderManager.format_due_announcement(item)
        await ws_server.broadcast_state(estado, texto=frase)
        await ws_server.broadcast_state("chat_respuesta", texto=frase)
        if gaming_mode:
            return
        if stt is not None:
            stt.set_microphone(False)
        try:
            await tts.speak(frase)
        finally:
            if stt is not None and not mic_muted and not gaming_mode:
                stt.set_microphone(True)
            await ws_server.broadcast_state("idle")

    async def on_integration_event(event: Any) -> None:
        payload = event.to_dict() if hasattr(event, "to_dict") else dict(event)
        await ws_server.broadcast_extra(integracion_evento=payload)
        if not getattr(event, "requiere_voz", False):
            return
        frase = str(getattr(event, "texto_voz", "") or "").strip()
        if not frase or gaming_mode:
            return
        async with turn_lock:
            await ws_server.broadcast_state("chat_respuesta", texto=frase)
            if stt is not None:
                stt.set_microphone(False)
            try:
                await tts.speak(frase)
            finally:
                if stt is not None and not mic_muted and not gaming_mode:
                    stt.set_microphone(True)
                await ws_server.broadcast_state("idle")

    integration_events.set_handler(on_integration_event)

    reminder_task: asyncio.Task[None] | None = None
    integrations_task: asyncio.Task[None] | None = None

    def _report_boot_stage(stage: str, pct: int, message: str) -> None:
        print(f"SORA_BOOT_STAGE:{stage}:{pct}:{message}", flush=True)

    try:
        _report_boot_stage("ws", 28, "Abriendo canal neuronal WebSocket...")
        await ws_server.start()
        api_port = int(os.environ.get("SORA_API_PORT", "8766"))
        api_host = os.environ.get("SORA_HTTP_HOST", config.ws.host)
        api_server, api_task = start_uvicorn_task(sora_api_app, host=api_host, port=api_port)
        _report_boot_stage("ollama", 45, "Verificando ruta de modelos...")
        await ws_server.broadcast_extra(boot_stage="ollama", boot_progress=45, boot_message="Verificando ruta de modelos...")
        await fast_brain.health_check()
        _report_boot_stage("tts", 65, "Cargando motor de voz de Sora...")
        await ws_server.broadcast_extra(boot_stage="tts", boot_progress=65, boot_message="Cargando motor de voz de Sora...")
        await asyncio.to_thread(tts.load)
        initial_sora_id = os.environ.get("SORA_ACTIVE_ID", "").strip()
        if initial_sora_id:
            await activate_sora_session(initial_sora_id)
        # Pre-generar muletillas de voz en segundo plano para latencia 0 en tareas pesadas
        asyncio.create_task(asyncio.to_thread(orchestrator.filler_manager.ensure_fillers, tts))
        _report_boot_stage("stt", 85, "Calibrando escucha y reconocimiento de voz...")
        await ws_server.broadcast_extra(boot_stage="stt", boot_progress=85, boot_message="Calibrando escucha y reconocimiento de voz...")
        await stt.start()
        guardian_task = asyncio.create_task(guardian.monitor_loop())
        hardware_task = asyncio.create_task(hardware_profiler.monitor_loop())
        heartbeat_task = asyncio.create_task(companion_heartbeat_loop())
        reminder_task = asyncio.create_task(reminders.monitor_loop(on_reminder_due))
        integrations_task = asyncio.create_task(integration_registry.start_all())
        _report_boot_stage("ready", 100, "Sora lista para acompañarte")
        await ws_server.broadcast_state("idle", ready=True, boot_stage="ready", boot_progress=100, boot_message="Sora lista para acompañarte")

        logger.info(
            "Modo de escucha -> activacion_por_nombre=%s | ventana_espera=%.0fs",
            "ACTIVA" if wake_word_enabled else "DESACTIVADA",
            config.stt.followup_window_seconds,
        )
        if wake_word_enabled:
            logger.info("Sora lista en reposo (di 'Hey Sora' / 'Sora' o pulsa Alt+S para hablarle).")
        else:
            logger.info("Sora lista en micrófono continuo (Ctrl+C para salir).")

        while True:
            if gaming_mode:
                await ws_server.broadcast_state("modo_gaming_dormida")
                await asyncio.sleep(2.0)
                continue

            user_text = await stt.listen_once()
            if not user_text:
                await ws_server.broadcast_state("idle")
                continue

            if confirmations.has_pending():
                handled, approved = confirmations.try_resolve_from_text(user_text)
                if handled:
                    logger.info("Confirmación resuelta por voz: %s", "APROBADA" if approved else "CANCELADA")
                    await ws_server.broadcast_state("chat_usuario", texto=user_text)
                    continue

            if wake_word_enabled:
                triggered, command_text = extract_wake_command(user_text, config.stt.wake_words)
                if not triggered and not awaiting_command:
                    logger.info("Ignorado por falta de palabra de activación (%d caracteres).", len(user_text))
                    await ws_server.broadcast_state("idle")
                    continue

                if triggered and not command_text:
                    logger.info("Sora activada por voz ('Hey Sora'): chime + escucha inmediata.")
                    cancel_awaiting_timer()
                    stt.set_microphone(False)
                    stt.clear_queue()
                    ducker.duck()
                    await ws_server.broadcast_state("wake_detected", texto="Te escucho...")
                    try:
                        await tts.play_wav_file(wake_chime_path)
                    finally:
                        stt.clear_queue()
                        awaiting_command = True
                        speech_started_in_window = False
                        if not mic_muted and not gaming_mode:
                            stt.set_microphone(True)
                        await ws_server.broadcast_state("escuchando", texto="Te escucho...")
                        start_awaiting_timer()
                    continue

                if triggered:
                    user_text = command_text

            cancel_awaiting_timer()
            await ws_server.broadcast_state("chat_usuario", texto=user_text)
            await process_user_turn(user_text, source="voz")

    except KeyboardInterrupt:
        logger.info("Deteniendo a Sora por solicitud del usuario...")
    finally:
        cancel_awaiting_timer()
        if guardian_task is not None:
            guardian_task.cancel()
            await asyncio.gather(guardian_task, return_exceptions=True)
        if hardware_task is not None:
            hardware_task.cancel()
            await asyncio.gather(hardware_task, return_exceptions=True)
        await hardware_profiler.aclose()
        if heartbeat_task is not None:
            heartbeat_task.cancel()
            await asyncio.gather(heartbeat_task, return_exceptions=True)
        if reminder_task is not None:
            reminder_task.cancel()
            await asyncio.gather(reminder_task, return_exceptions=True)
        if integrations_task is not None:
            integrations_task.cancel()
            await asyncio.gather(integrations_task, return_exceptions=True)
        try:
            await integration_registry.stop_all()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Error deteniendo integraciones: %s", exc)
        stt.shutdown()
        if api_server is not None:
            api_server.should_exit = True
        if api_task is not None:
            await asyncio.gather(api_task, return_exceptions=True)
        await evolution_worker.close()
        await orchestrator.close()
        await provider_client.close()
        await model_runtime.close()
        await ws_server.stop()


if __name__ == "__main__":
    # Obligatorio en Windows para multiprocessing interno de RealtimeSTT + limpieza atómica
    multiprocessing.freeze_support()
    try:
        attach_self_to_kill_on_close_job()
    except Exception as exc:  # noqa: BLE001
        logger.debug("No se pudo adjuntar Job Object: %s", exc)
    asyncio.run(run_assistant())
