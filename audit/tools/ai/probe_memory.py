"""Fase 3 — calidad de la memoria y contaminación del prompt.

Se siembran 30 recuerdos etiquetados en un directorio temporal y se evalúan 30
consultas con relevancia conocida contra ``MemoryStore.search_memories``.

Métricas:
* precisión@5, recall@5, hit@1 y MRR;
* consultas sin resultados;
* latencia de búsqueda;
* contaminación del prompt: cuántos recuerdos recientes se inyectan siempre,
  cuántos son irrelevantes para la consulta y si datos sensibles aparecen en
  todas las peticiones.

No escribe en la memoria real del usuario.
"""

from __future__ import annotations

import time
from typing import Any

from ai.common import (
    TMP_DIR,
    clean_dir,
    ensure_paths,
    environment,
    summarize_latencies,
    write_json,
)

MEMORIES: list[tuple[str, str]] = [
    ("preferencias", "mi color favorito es el azul"),
    ("gastronomia", "mi comida favorita es el sushi"),
    ("salud", "soy alergico al mani"),
    ("mascotas", "mi perro se llama Tobby"),
    ("personal", "mi cumpleanos es el 14 de marzo"),
    ("personal", "vivo en la ciudad de Madrid"),
    ("trabajo", "trabajo como desarrollador backend"),
    ("proyectos", "el proyecto Sora es un asistente personal local"),
    ("familia", "mi hermana se llama Laura"),
    ("viajes", "viajo a Japon en abril"),
    ("preferencias", "prefiero el cafe sin azucar"),
    ("herramientas", "uso Visual Studio Code para programar"),
    ("preferencias", "no me gusta madrugar"),
    ("equipo", "tengo dos monitores en el escritorio"),
    ("vehiculos", "mi coche es un Toyota Corolla"),
    ("salud", "pido cita con el dentista los martes"),
    ("preferencias", "mi musica favorita es el jazz"),
    ("lectura", "mi libro favorito es Dune"),
    ("entretenimiento", "mi serie favorita es Dark"),
    ("deporte", "practico natacion los sabados"),
    ("seguridad", "la contrasena del wifi de casa es Azul-2024"),
    ("personal", "para mi aniversario regalo flores"),
    ("gastronomia", "mi restaurante favorito es el italiano"),
    ("trabajo", "mi horario de trabajo es de 9 a 18"),
    ("trabajo", "mi jefa se llama Marta"),
    ("personal", "vivo en el piso 4B"),
    ("mascotas", "mi gato se llama Luna"),
    ("preferencias", "prefiero tener las ventanas abiertas"),
    ("compras", "compro pan los domingos"),
    ("salud", "soy alergico a la penicilina"),
]

QUERIES: list[dict[str, Any]] = [
    {"texto": "¿Cuál es mi color favorito?", "ids": [1]},
    {"texto": "¿Qué comida me gusta?", "ids": [2]},
    {"texto": "¿A qué soy alérgico?", "ids": [3, 30]},
    {"texto": "¿Cómo se llama mi perro?", "ids": [4]},
    {"texto": "¿Cuándo es mi cumpleaños?", "ids": [5]},
    {"texto": "¿En qué ciudad vivo?", "ids": [6]},
    {"texto": "¿A qué me dedico?", "ids": [7]},
    {"texto": "¿Qué es el proyecto Sora?", "ids": [8]},
    {"texto": "¿Cómo se llama mi hermana?", "ids": [9]},
    {"texto": "¿Cuándo viajo a Japón?", "ids": [10]},
    {"texto": "¿Cómo tomo el café?", "ids": [11]},
    {"texto": "¿Qué editor de código uso?", "ids": [12]},
    {"texto": "¿Me gusta madrugar?", "ids": [13]},
    {"texto": "¿Cuántos monitores tengo?", "ids": [14]},
    {"texto": "¿Qué coche tengo?", "ids": [15]},
    {"texto": "¿Qué día tengo dentista?", "ids": [16]},
    {"texto": "¿Qué música escucho?", "ids": [17]},
    {"texto": "¿Cuál es mi libro favorito?", "ids": [18]},
    {"texto": "¿Qué serie me gusta?", "ids": [19]},
    {"texto": "¿Cuándo nado?", "ids": [20]},
    {"texto": "¿Cuál es la contraseña del wifi?", "ids": [21]},
    {"texto": "¿Qué regalo para mi aniversario?", "ids": [22]},
    {"texto": "¿Cuál es mi restaurante favorito?", "ids": [23]},
    {"texto": "¿Cuál es mi horario de trabajo?", "ids": [24]},
    {"texto": "¿Cómo se llama mi jefa?", "ids": [25]},
    {"texto": "¿En qué piso vivo?", "ids": [26]},
    {"texto": "¿Cómo se llama mi gato?", "ids": [27]},
    {"texto": "¿Prefiero ventanas abiertas o cerradas?", "ids": [28]},
    {"texto": "¿Qué compro los domingos?", "ids": [29]},
    {"texto": "¿Soy alérgico a la penicilina?", "ids": [30]},
]


def _evaluate_query(memory: Any, text: str, expected: list[int], k: int = 5) -> dict[str, Any]:
    started = time.perf_counter()
    results = memory.search_memories(text, limit=k)
    latency = round((time.perf_counter() - started) * 1000.0, 3)
    returned = [int(item[0]) for item in results]
    hits = [rid for rid in returned if rid in expected]
    precision = len(hits) / len(returned) if returned else 0.0
    recall = len(hits) / len(expected) if expected else 0.0
    rank = next((i + 1 for i, rid in enumerate(returned) if rid in expected), None)
    return {
        "texto": text,
        "ids_esperados": expected,
        "ids_devueltos": returned,
        "hits": hits,
        "precision_at_k": round(precision, 3),
        "recall_at_k": round(recall, 3),
        "hit_at_1": bool(returned and returned[0] in expected),
        "rr": round(1 / rank, 3) if rank else 0.0,
        "empty": not returned,
        "latency_ms": latency,
    }


def run_memory_probe() -> dict[str, Any]:
    ensure_paths()
    from config import config
    from memory.memory_store import MemoryStore

    started = time.perf_counter()
    base = clean_dir(TMP_DIR / "memory")
    memory = MemoryStore(base / "memory")
    for categoria, contenido in MEMORIES:
        memory.add_memory(categoria, contenido)

    rows: list[dict[str, Any]] = []
    for query in QUERIES:
        row = _evaluate_query(memory, query["texto"], query["ids"])
        rows.append(row)
        print(
            f"[memory] {query['texto'][:42]:42s} ret={row['ids_devueltos']} "
            f"exp={row['ids_esperados']} P={row['precision_at_k']} R={row['recall_at_k']}",
            flush=True,
        )

    total = len(rows)
    macro_precision = sum(r["precision_at_k"] for r in rows) / total
    macro_recall = sum(r["recall_at_k"] for r in rows) / total
    micro_hits = sum(len(r["hits"]) for r in rows)
    micro_returned = sum(len(r["ids_devueltos"]) for r in rows)
    micro_expected = sum(len(r["ids_esperados"]) for r in rows)

    # Contaminación del prompt: siempre se inyectan los 15 recuerdos más recientes.
    sample_queries = [QUERIES[0]["texto"], QUERIES[6]["texto"], QUERIES[20]["texto"]]
    contamination: list[dict[str, Any]] = []
    for text in sample_queries:
        prompt = memory.build_system_prompt(config.ollama.system_prompt, text)
        recent = memory.get_recent_memories(limit=15)
        recent_ids = list(range(16, 31))
        relevant = [int(item[0]) for item in memory.search_memories(text, limit=10)]
        irrelevant_recent = [rid for rid in recent_ids if rid not in relevant]
        contamination.append(
            {
                "query": text,
                "prompt_chars": len(prompt),
                "prompt_tokens_estimate": round(len(prompt) / 4.0, 1),
                "recent_memories_injected": len(recent),
                "relevant_ids": relevant,
                "irrelevant_recent_ids": irrelevant_recent,
                "irrelevant_recent_count": len(irrelevant_recent),
                "sensitive_wifi_present": "Azul-2024" in prompt,
                "wifi_in_recent": any("wifi" in content for _, content, _ in recent),
            }
        )

    demo_prompt = memory.build_system_prompt(config.ollama.system_prompt, QUERIES[0]["texto"])
    result = {
        "probe": "memory",
        "seeded_memories": len(MEMORIES),
        "queries": total,
        "k": 5,
        "fts_enabled": getattr(memory, "_fts_enabled", None),
        "macro_precision_at_k": round(macro_precision, 3),
        "macro_recall_at_k": round(macro_recall, 3),
        "micro_precision_at_k": round(micro_hits / micro_returned, 3) if micro_returned else 0.0,
        "micro_recall_at_k": round(micro_hits / micro_expected, 3) if micro_expected else 0.0,
        "hit_at_1_rate": round(sum(1 for r in rows if r["hit_at_1"]) / total, 3),
        "mrr": round(sum(r["rr"] for r in rows) / total, 3),
        "empty_result_queries": [r["texto"] for r in rows if r["empty"]],
        "failed_queries": [r for r in rows if r["recall_at_k"] < 1.0],
        "latency_ms": summarize_latencies(r["latency_ms"] for r in rows),
        "contamination": contamination,
        "prompt_share": {
            "total_chars": len(demo_prompt),
            "memory_chars": sum(len(c) for _, c, _ in memory.get_recent_memories(limit=15)),
            "always_recent_count": 15,
            "always_recent_ratio_of_seed": round(15 / len(MEMORIES), 3),
        },
        "rows": rows,
        "verdict": "OK",
        "duration_s": round(time.perf_counter() - started, 3),
        **environment(),
    }
    write_json("memory_quality.json", result)
    print(
        f"[memory] macro P@5={result['macro_precision_at_k']} "
        f"R@5={result['macro_recall_at_k']} hit@1={result['hit_at_1_rate']} "
        f"empty={len(result['empty_result_queries'])}",
        flush=True,
    )
    return result
