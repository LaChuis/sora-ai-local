"""Sonda de turnos reales contra Ollama, con telemetría y perfilado cProfile.

No usa micrófono ni altavoces: sustituye STT/TTS por callbacks que solo miden
tiempos. El pipeline cognitivo (router, LLM, tool calling, memoria, arquitecto)
es el de producción. Los prompts son seguros: no abren apps ni ejecutan comandos.
"""

from __future__ import annotations

import asyncio
import cProfile
import io
import pstats
import time
from pathlib import Path
from typing import Any

from dynamic.common import (
    PROFILE_DIR,
    TMP_DIR,
    clean_dir,
    ensure_paths,
    environment,
    summarize_latencies,
    write_json,
)

PROMPTS: list[dict[str, str]] = [
    {
        "id": "n1_charla_cold",
        "texto": "Hola Sora, ¿cómo estás?",
        "esperado": "NIVEL_1_RAPIDO sin herramientas",
    },
    {
        "id": "n1_charla_warm",
        "texto": "Cuéntame un dato curioso corto.",
        "esperado": "NIVEL_1_RAPIDO sin herramientas",
    },
    {
        "id": "n1_memoria",
        "texto": "Busca en mis recuerdos mi color favorito.",
        "esperado": "NIVEL_1_RAPIDO con buscar_recuerdos",
    },
    {
        "id": "n1_sistema",
        "texto": "¿Cuánta memoria RAM está usando el sistema?",
        "esperado": "NIVEL_1_RAPIDO con estado_sistema_y_puertos",
    },
    {
        "id": "n3_arquitectura",
        "texto": "Diseña la arquitectura de una API REST con FastAPI y SQLite.",
        "esperado": "NIVEL_3_ARQUITECTO",
    },
]


async def run_turns_probe() -> dict[str, Any]:
    ensure_paths()
    from audio.filler_manager import FillerManager  # noqa: F401  (import temprano como producción)
    from brain.architect_client import ArchitectBrain
    from brain.ollama_client import OllamaClient
    from brain.orchestrator import CognitiveOrchestrator
    from brain.semantic_router import SemanticRouter
    from config import config
    from core import telemetry
    from memory.memory_store import MemoryStore
    from memory.reminder_manager import ReminderManager
    from tools.confirmation_manager import ConfirmationManager
    from tools.local_tools import LocalTools

    started = time.perf_counter()
    base = clean_dir(TMP_DIR / "turns")
    result: dict[str, Any] = {
        "probe": "real_turns",
        "prompts": PROMPTS,
        "tmp_dir": str(base),
        "turns": [],
    }
    orchestrator = None
    profiler: cProfile.Profile | None = None
    try:
        memory = MemoryStore(base / "memory")
        memory.add_memory("preferencias", "mi color favorito es el azul")
        memory.update_profile("nombre", "Ana")
        tools = LocalTools(
            memory=memory,
            workspace_dir=base / "workspace",
            ollama_base_url=config.ollama.base_url,
            ollama_model=config.ollama.heavy_model,
            vision_model=config.ollama.vision_model,
            reminders=ReminderManager(memory.memory_dir),
            confirmations=ConfirmationManager(default_timeout=5.0),
            preferred_browser=config.browser.preferred,
            enabled_features={
                "terminal": config.features.terminal,
                "gui_control": config.features.gui_control,
                "web_agent": config.features.web_agent,
                "vision": config.features.vision,
                "documents": config.features.documents,
            },
        )
        fast_brain = OllamaClient(
            cfg=config.ollama,
            tools=tools.schemas,
            tool_executor=tools.execute_async,
            system_prompt_provider=memory.build_system_prompt,
            tool_schema_provider=tools.get_schemas,
        )
        router = SemanticRouter(
            base_url=config.ollama.base_url,
            model=config.ollama.router_model,
            keep_alive=config.ollama.keep_alive,
        )
        architect = ArchitectBrain(
            cfg=config.architect,
            ollama_base_url=config.ollama.base_url,
            workspace_dir=base / "workspace",
        )
        orchestrator = CognitiveOrchestrator(
            router=router,
            fast_brain=fast_brain,
            architect=architect,
            tools=tools,
            companion=memory.companion,
        )

        health_started = time.perf_counter()
        await fast_brain.health_check()
        result["health_check_ms"] = round((time.perf_counter() - health_started) * 1000.0, 3)
        result["telemetry_path"] = str(telemetry.metrics_path())

        for prompt in PROMPTS:
            turn_started = time.perf_counter()
            first_speak_ms: float | None = None
            states: list[dict[str, Any]] = []
            current_text = prompt["texto"]

            def elapsed() -> float:
                return round((time.perf_counter() - turn_started) * 1000.0, 3)

            async def publish_state(estado: str, texto: str | None) -> None:
                states.append(
                    {
                        "state": estado,
                        "text_chars": len(texto or ""),
                        "ms": elapsed(),
                    }
                )

            async def speak_text(text: str) -> None:
                nonlocal first_speak_ms
                if first_speak_ms is None:
                    first_speak_ms = elapsed()
                await asyncio.sleep(0.01)

            async def speak_stream() -> str:
                nonlocal first_speak_ms
                chunks: list[str] = []
                async for sentence in fast_brain.chat_stream(current_text):
                    if first_speak_ms is None:
                        first_speak_ms = elapsed()
                    chunks.append(sentence)
                    await asyncio.sleep(0)
                return " ".join(chunks)

            async def play_wav(_path: Path) -> None:
                return None

            recorder = telemetry.start_turn(source=f"audit:{prompt['id']}")
            profiler = cProfile.Profile()
            profiler.enable()
            error: str | None = None
            reply = ""
            try:
                reply = await asyncio.wait_for(
                    orchestrator.handle_turn(
                        user_text=current_text,
                        publish_state=publish_state,
                        speak_text=speak_text,
                        speak_stream=speak_stream,
                        play_wav=play_wav,
                    ),
                    timeout=180.0,
                )
            except Exception as exc:  # noqa: BLE001
                error = f"{type(exc).__name__}: {exc}"
                recorder.ok = False
                recorder.error = error
            finally:
                profiler.disable()
                record = telemetry.finish_turn(recorder, reply)

            profile_text = PROFILE_DIR / f"{prompt['id']}.txt"
            try:
                stream = io.StringIO()
                pstats.Stats(profiler, stream=stream).sort_stats("cumulative").print_stats(25)
                profile_text.write_text(stream.getvalue(), encoding="utf-8")
                profiler.dump_stats(str(PROFILE_DIR / f"{prompt['id']}.prof"))
            except Exception as exc:  # noqa: BLE001
                profile_text.write_text(f"Error generando perfil: {exc}\n", encoding="utf-8")

            result["turns"].append(
                {
                    "id": prompt["id"],
                    "texto": prompt["texto"],
                    "esperado": prompt["esperado"],
                    "reply_chars": len(reply),
                    "reply_preview": reply[:200],
                    "wall_ms": elapsed(),
                    "first_speak_ms": first_speak_ms,
                    "states": states,
                    "telemetry": record,
                    "profile_text": str(profile_text),
                    "error": error,
                }
            )
            print(
                f"[turns] {prompt['id']}: wall={elapsed():.0f}ms "
                f"first_speak={first_speak_ms}ms route={record.get('route')} "
                f"tools={record.get('tools')} tokens={record.get('tokens_prompt')}+{record.get('tokens_completion')}",
                flush=True,
            )

        ok_turns = [t for t in result["turns"] if not t["error"]]
        walls = [t["wall_ms"] for t in ok_turns]
        firsts = [t["first_speak_ms"] for t in ok_turns if t["first_speak_ms"] is not None]
        tool_turns = [t for t in ok_turns if t["telemetry"].get("tool_calls_total")]
        result.update(
            {
                "summary_metrics": {
                    "turns_ok": len(ok_turns),
                    "turns_total": len(result["turns"]),
                    "wall": summarize_latencies(walls),
                    "first_speak": summarize_latencies(firsts),
                    "turns_with_tool_calls": len(tool_turns),
                    "tool_names": sorted(
                        {
                            name
                            for turn in result["turns"]
                            for name in (turn["telemetry"].get("tools") or [])
                        }
                    ),
                    "total_prompt_tokens": sum(
                        int(t["telemetry"].get("tokens_prompt") or 0) for t in result["turns"]
                    ),
                    "total_completion_tokens": sum(
                        int(t["telemetry"].get("tokens_completion") or 0) for t in result["turns"]
                    ),
                },
                "verdict": "OK" if len(ok_turns) == len(result["turns"]) else "PARCIAL",
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("real_turns.json", result)
        return result
    except Exception as exc:  # noqa: BLE001
        result.update(
            {
                "verdict": "ERROR",
                "error": f"{type(exc).__name__}: {exc}",
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("real_turns.json", result)
        return result
    finally:
        if orchestrator is not None:
            try:
                await orchestrator.close()
            except Exception:  # noqa: BLE001
                pass
