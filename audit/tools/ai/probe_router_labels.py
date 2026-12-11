"""Fase 3 — etiquetado del fallback heurístico del router.

El router usa ``origen="heuristica"`` tanto para el atajo determinista como para
el *fallback* que se activa cuando el LLM falla. Desde fuera (telemetría, JSON
del router) ambos son indistinguibles: un timeout del modelo se registra como si
fuera una decisión deliberada.

Esta sonda lo demuestra sin red: fuerza un error en ``_client.post`` y compara la
decisión resultante con el atajo determinista de una frase corta.
"""

from __future__ import annotations

import time
from typing import Any
from unittest.mock import AsyncMock, patch

from ai.common import ensure_paths, environment, write_json


async def run_router_labels_probe() -> dict[str, Any]:
    ensure_paths()
    from brain.semantic_router import SemanticRouter
    from config import config

    started = time.perf_counter()
    router = SemanticRouter(
        base_url=config.ollama.base_url,
        model=config.ollama.model,
        keep_alive=config.ollama.keep_alive,
    )
    text = "Buenos días, ¿qué tal dormiste?"
    try:
        # 1) Camino determinista: frase de <= 4 palabras, sin LLM.
        precheck = await router.classify("Gracias por todo.")

        # 2) Fallback: el LLM "falla" y se devuelve la heurística.
        with patch.object(
            router._client,
            "post",
            new=AsyncMock(side_effect=RuntimeError("timeout simulado")),
        ):
            fallback = await router.classify(text)
    finally:
        await router.close()

    result = {
        "probe": "router_labels",
        "precheck": {
            "texto": "Gracias por todo.",
            "origen": precheck.origen,
            "ruta": precheck.ruta_seleccionada,
            "tools": precheck.requiere_herramientas,
        },
        "fallback": {
            "texto": text,
            "origen": fallback.origen,
            "ruta": fallback.ruta_seleccionada,
            "tools": fallback.requiere_herramientas,
        },
        "indistinguishable": precheck.origen == fallback.origen,
        "verdict": "BUG" if precheck.origen == fallback.origen else "OK",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("router_labels.json", result)
    print(
        f"[router-labels] precheck={precheck.origen} fallback={fallback.origen} "
        f"indistinguishable={result['indistinguishable']}",
        flush=True,
    )
    return result


if __name__ == "__main__":
    import asyncio

    asyncio.run(run_router_labels_probe())
