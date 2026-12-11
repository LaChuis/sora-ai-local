"""Worker de turnos reales para perfilado externo con py-spy.

Se ejecuta como proceso independiente, imprime ``READY`` cuando el modelo está
precargado y realiza varios turnos N1 con router LLM. No usa micrófono ni audio.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from dynamic.common import AUDIT_DIR, TMP_DIR, clean_dir, ensure_paths  # noqa: E402

os.environ["SORA_METRICS_PATH"] = str(AUDIT_DIR / "reports" / "fase2" / "turns_worker.jsonl")

PROMPTS = [
    "Cuéntame un dato curioso corto.",
    "¿Cuál es la capital de Francia?",
    "Dame una idea rápida para cenar.",
    "¿Te gusta la música?",
]


async def main() -> None:
    ensure_paths()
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

    base = clean_dir(TMP_DIR / "pyspy")
    memory = MemoryStore(base / "memory")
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
    orchestrator = CognitiveOrchestrator(
        router=SemanticRouter(
            base_url=config.ollama.base_url,
            model=config.ollama.router_model,
            keep_alive=config.ollama.keep_alive,
        ),
        fast_brain=fast_brain,
        architect=ArchitectBrain(
            cfg=config.architect,
            ollama_base_url=config.ollama.base_url,
            workspace_dir=base / "workspace",
        ),
        tools=tools,
        companion=memory.companion,
    )
    await fast_brain.health_check()
    print("READY", flush=True)

    current_text = PROMPTS[0]
    for index, prompt in enumerate(PROMPTS):
        current_text = prompt
        recorder = telemetry.start_turn(source=f"pyspy:{index}")
        started = time.perf_counter()

        async def publish_state(_state: str, _text: str | None) -> None:
            return None

        async def speak_text(_text: str) -> None:
            await asyncio.sleep(0.01)

        async def speak_stream() -> str:
            chunks = []
            async for sentence in fast_brain.chat_stream(current_text):
                chunks.append(sentence)
            return " ".join(chunks)

        reply = await orchestrator.handle_turn(
            user_text=current_text,
            publish_state=publish_state,
            speak_text=speak_text,
            speak_stream=speak_stream,
            play_wav=None,
        )
        record = telemetry.finish_turn(recorder, reply)
        print(
            f"TURN {index} wall_ms={round((time.perf_counter()-started)*1000,1)} "
            f"route={record.get('route')} router_ms={record.get('router_ms')} "
            f"tokens={record.get('tokens_prompt')}+{record.get('tokens_completion')}",
            flush=True,
        )
        await asyncio.sleep(0.5)

    await orchestrator.close()
    print("DONE", flush=True)
    await asyncio.sleep(5.0)


if __name__ == "__main__":
    asyncio.run(main())
