"""Nivel 0 (Corteza Prefrontal): Router semántico jerárquico con salida JSON estricta."""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Literal

import httpx

RouteName = Literal["NIVEL_1_RAPIDO", "NIVEL_2_OPERATIVO", "NIVEL_3_ARQUITECTO"]

logger = logging.getLogger(__name__)

_ROUTER_SYSTEM_PROMPT = """Eres la Corteza Prefrontal de Sora (router semántico).
Evalúa la petición del usuario y responde EXCLUSIVAMENTE con un JSON válido usando estas claves exactas:
- "complejidad_logica": entero del 1 al 10.
- "requiere_herramientas": lista de strings entre ["none", "os_control", "memory", "browser_use", "vision_screen", "filesystem_code", "terminal_runner", "documents", "app_control", "task_planner"].
- "ruta_seleccionada":
  * "NIVEL_1_RAPIDO" -> charla casual, preguntas simples, hora, memoria o abrir apps (complejidad 1-4).
  * "NIVEL_2_OPERATIVO" -> crear/leer documentos (Word, Excel, PDF), controlar apps con teclado/mouse, navegar en web o analizar pantalla (complejidad 5-7).
  * "NIVEL_3_ARQUITECTO" -> tareas complejas multi-paso, programar módulos, refactorizar, depurar tracebacks o diseñar arquitectura (complejidad 8-10).
- "respuesta_filler": frase corta y natural en español (máximo 12 palabras) con tono amigable de Sora para responder de inmediato mientras procesas si es NIVEL_2 o NIVEL_3. Si es NIVEL_1_RAPIDO, déjala vacía "".
"""

_ARCHITECT_HINT = re.compile(
    r"\b(arquitectura|refactor|debug|depura|traceback|stack\s*trace|next\.?js|react|typescript|"
    r"api\s+rest|base\s+de\s+datos|sql|docker|algoritmo|microservicio|programa(?:r|me)|script\s+complejo|"
    r"plan\s+de\s+tarea|tarea\s+compleja|planifica|orquestar)\b",
    re.IGNORECASE,
)
_OPERATIVE_HINT = re.compile(
    r"\b(pantalla|monitor|mira\s+mi|consola|descuadrado|cita|agend|formulario|"
    r"navega|navegar|entra|visita|playw|sitio\s+web|p[aá]gina\s+web|automatiza|"
    r"word|docx|excel|xlsx|pdf|hoja\s+de\s+c[aá]lculo|documento|reporte|informe|"
    r"teclado|teclea|escribe\s+en|atajo|atajos|hotkey|clic|click|mouse|rat[oó]n|ventana|ventanas)\b|https?://|\.[a-z]{2,4}\b",
    re.IGNORECASE,
)

# F2-15: consultas sobre la propia memoria no necesitan el arquitecto.
_MEMORY_HINT = re.compile(
    r"\b(recuerdos?|memoria|qu[eé]\s+sabes\s+de\s+m[ií]|mi\s+color\s+favorito|"
    r"mi\s+cumplea[nñ]os|mis\s+preferencias|recordatorios?|pomodoro)\b",
    re.IGNORECASE,
)

# F3-03: dominios válidos según TOOL_DOMAINS de local_tools. El LLM no puede
# inventar dominios y, si devuelve «none» en una orden operativa, se derivan
# del texto.
VALID_TOOL_DOMAINS = frozenset(
    {
        "none",
        "os_control",
        "app_control",
        "browser_use",
        "memory",
        "reminders",
        "filesystem_code",
        "terminal_runner",
        "vision_screen",
        "documents",
        "task_planner",
    }
)


def validate_tool_domains(tools: list[str]) -> list[str]:
    valid = [t for t in tools if isinstance(t, str) and t in VALID_TOOL_DOMAINS]
    return valid or ["none"]


def domains_from_text(text: str) -> list[str]:
    """Deriva dominios de la intención cuando el router devuelve «none»."""
    low = (text or "").lower()
    if _MEMORY_HINT.search(text):
        return ["memory"]
    if re.search(
        r"\b(word|docx|excel|xlsx|pdf|documento|informe|reporte|hoja\s+de\s+c[aá]lculo)\b",
        low,
    ):
        return ["documents"]
    if re.search(
        r"\b(teclado|teclea|atajo|atajos|hotkey|clic|click|mouse|rat[oó]n|ventana|ventanas)\b",
        low,
    ):
        return ["app_control", "os_control"]
    if re.search(r"\b(pantalla|monitor|consola|mira\s+mi)\b", low):
        return ["vision_screen"]
    if _OPERATIVE_HINT.search(text) or "http" in low:
        return ["browser_use"]
    if re.search(
        r"\b(archivo|carpeta|c[oó]digo|script|terminal|comando|ejecuta|ejecutar)\b",
        low,
    ):
        return ["filesystem_code", "terminal_runner"]
    return ["none"]


@dataclass(frozen=True)
class RoutingDecision:
    complejidad_logica: int = 2
    requiere_herramientas: list[str] = field(default_factory=list)
    ruta_seleccionada: RouteName = "NIVEL_1_RAPIDO"
    respuesta_filler: str = ""
    origen: str = "llm"


class SemanticRouter:
    """Clasifica la petición en Nivel 0 (<200ms) y genera filler de transición."""

    def __init__(
        self,
        base_url: str,
        model: str,
        keep_alive: str = "15m",
        num_ctx: int = 8192,
    ) -> None:
        self.model = model
        self.keep_alive = keep_alive
        # F2-07: mismo num_ctx que el chat para no recargar el modelo en cada
        # alternancia router ↔ conversación.
        self.num_ctx = num_ctx
        self._client = httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(12.0))

    async def close(self) -> None:
        await self._client.aclose()

    def _heuristic_fallback(
        self, user_text: str, origen: str = "heuristica"
    ) -> RoutingDecision:
        if _ARCHITECT_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=8,
                requiere_herramientas=["filesystem_code", "terminal_runner"],
                ruta_seleccionada="NIVEL_3_ARQUITECTO",
                respuesta_filler="¡Claro! Déjame analizar la arquitectura un segundo...",
                origen=origen,
            )
        domains = domains_from_text(user_text)
        if domains != ["none"] or _OPERATIVE_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=6,
                requiere_herramientas=domains,
                ruta_seleccionada="NIVEL_2_OPERATIVO",
                respuesta_filler="Enseguida lo reviso, dame un momento.",
                origen=origen,
            )
        return RoutingDecision(
            complejidad_logica=2,
            requiere_herramientas=["none"],
            ruta_seleccionada="NIVEL_1_RAPIDO",
            respuesta_filler="",
            origen=origen,
        )

    async def classify(self, user_text: str) -> RoutingDecision:
        # Peticiones directas de abrir apps o páginas web van directo a Nivel 1 Rápido (sin burocracia de planes)
        lowered = user_text.lower()
        # F2-15: memoria/recordatorios son consultas rápidas con tools de memoria.
        if _MEMORY_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=1,
                requiere_herramientas=["memory"],
                ruta_seleccionada="NIVEL_1_RAPIDO",
                respuesta_filler="",
                origen="heuristica_memoria",
            )
        # F3-02: documentos y control de GUI son operativos (N2) y no deben
        # escalar al arquitecto; se decide por intención, sin depender del LLM.
        derived = domains_from_text(user_text)
        if derived != ["none"] and not _ARCHITECT_HINT.search(user_text):
            operative = any(
                d
                in {
                    "documents",
                    "app_control",
                    "os_control",
                    "vision_screen",
                    "browser_use",
                    "filesystem_code",
                    "terminal_runner",
                    "task_planner",
                }
                for d in derived
            )
            return RoutingDecision(
                complejidad_logica=6 if operative else 1,
                requiere_herramientas=derived,
                ruta_seleccionada=(
                    "NIVEL_2_OPERATIVO" if operative else "NIVEL_1_RAPIDO"
                ),
                respuesta_filler=(
                    "Enseguida lo preparo, dame un momento." if operative else ""
                ),
                origen="heuristica_dominios",
            )
        if re.search(r"\b(abre|abrir|inicia|iniciar|entra\s+a|ve\s+a|visita|pon|reproduce)\b", lowered) and not re.search(
            r"\b(plan|pasos|complej|orquest|arquitect|analiza\s+todo|autocorr)\b", lowered
        ):
            return RoutingDecision(
                complejidad_logica=2,
                requiere_herramientas=["app_control"],
                ruta_seleccionada="NIVEL_1_RAPIDO",
                respuesta_filler="",
                origen="heuristica",
            )

        # Peticiones muy cortas (<= 4 palabras sin verbos de código/web) van directo a Nivel 1
        words = user_text.strip().split()
        if len(words) <= 4 and not _ARCHITECT_HINT.search(user_text) and not _OPERATIVE_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=1,
                requiere_herramientas=["none"],
                ruta_seleccionada="NIVEL_1_RAPIDO",
                respuesta_filler="",
                origen="heuristica",
            )

        payload = {
            "model": self.model,
            "stream": False,
            "format": "json",
            "keep_alive": self.keep_alive,
            "options": {"num_ctx": self.num_ctx, "temperature": 0.1},
            "messages": [
                {"role": "system", "content": _ROUTER_SYSTEM_PROMPT},
                {"role": "user", "content": user_text},
            ],
        }

        try:
            resp = await self._client.post("/api/chat", json=payload)
            resp.raise_for_status()
            raw = resp.json().get("message", {}).get("content", "{}")
            data = json.loads(raw)

            route = data.get("ruta_seleccionada", "NIVEL_1_RAPIDO")
            if route not in ("NIVEL_1_RAPIDO", "NIVEL_2_OPERATIVO", "NIVEL_3_ARQUITECTO"):
                route = "NIVEL_1_RAPIDO"

            tools = data.get("requiere_herramientas", [])
            if not isinstance(tools, list):
                tools = []
            tools = validate_tool_domains([str(t) for t in tools])
            if tools == ["none"]:
                derived = domains_from_text(user_text)
                if derived != ["none"]:
                    tools = derived

            filler = str(data.get("respuesta_filler", "") or "").strip()
            if route != "NIVEL_1_RAPIDO" and not filler:
                filler = (
                    "Déjame analizar eso con calma un segundo."
                    if route == "NIVEL_3_ARQUITECTO"
                    else "Dame un segundo para revisar eso."
                )

            return RoutingDecision(
                complejidad_logica=int(data.get("complejidad_logica", 3)),
                requiere_herramientas=[str(t) for t in tools],
                ruta_seleccionada=route,
                respuesta_filler=filler,
            )
        except Exception as exc:
            # F3-14: distinguir un fallo del LLM de un atajo heurístico real.
            logger.warning(
                "Fallback del router Nivel 0 por error del LLM; origen=llm_fallback (%s).",
                exc,
            )
            return self._heuristic_fallback(user_text, origen="llm_fallback")

