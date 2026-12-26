"""Módulo Manos Web (Fase 4): agente autónomo local con Browser-Use + Playwright."""

from __future__ import annotations

import logging

from browser_use import Agent, ChatOpenAI

from brain.model_runtime import ModelRuntime
from memory.memory_store import MemoryStore

logger = logging.getLogger(__name__)


async def run_web_task(
    tarea: str,
    memory: MemoryStore,
    ollama_base_url: str,
    model: str,
    url_inicial: str | None = None,
    runtime: ModelRuntime | None = None,
) -> str:
    """Ejecuta una tarea de navegación web o agendamiento usando Ollama local."""
    profile = memory.load_profile()
    profile_summary = ", ".join(
        f"{k}: {v}" for k, v in profile.items() if v not in ("", [], None)
    )

    full_task = tarea.strip()
    if url_inicial:
        full_task = f"Abre primero {url_inicial}. Luego: {full_task}"

    extra_instructions = (
        "Usa únicamente los siguientes datos del usuario si un formulario los solicita: "
        f"{profile_summary or 'sin datos personales configurados'}. "
        "IMPORTANTE: Si vas a agendar una cita, enviar un formulario final o confirmar un pago, "
        "detente justo antes del clic final de confirmación y reporta lo que encontraste para pedir confirmación."
    )

    llm = ChatOpenAI(
        model=model,
        base_url=f"{ollama_base_url.rstrip('/')}/v1",
        api_key="ollama",
    )

    logger.info("Iniciando agente Browser-Use (%d caracteres).", len(full_task))
    agent = Agent(
        task=full_task,
        llm=llm,
        extend_system_message=extra_instructions,
        use_vision=False,
    )
    if runtime is None:
        history = await agent.run(max_steps=15)
    else:
        async with runtime.lease(model):
            history = await agent.run(max_steps=15)
    result = history.final_result() if hasattr(history, "final_result") else None
    return str(result or "Navegación web completada.")

