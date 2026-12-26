"""Nivel 0 (Corteza Prefrontal): Router semántico jerárquico con salida JSON estricta."""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Literal

import httpx

from integrations.policy import REMOTE_DOMAINS, is_remote_turn
from brain.model_providers import ModelProviderClient, ProviderError
from brain.model_runtime import ModelRuntime

RouteName = Literal["NIVEL_1_RAPIDO", "NIVEL_2_OPERATIVO", "NIVEL_3_ARQUITECTO"]

logger = logging.getLogger(__name__)

_BASE_DOMAINS: tuple[str, ...] = (
    "none",
    "os_control",
    "memory",
    "browser_use",
    "vision_screen",
    "filesystem_code",
    "terminal_runner",
    "documents",
    "app_control",
    "task_planner",
)

_ROUTER_SYSTEM_PROMPT = """Eres la Corteza Prefrontal de Sora (router semántico).
Evalúa la petición del usuario y responde EXCLUSIVAMENTE con un JSON válido usando estas claves exactas:
- "complejidad_logica": entero del 1 al 10.
- "requiere_herramientas": lista de strings entre [__DOMINIOS__].
- "ruta_seleccionada":
  * "NIVEL_1_RAPIDO" -> charla casual, preguntas simples, hora, memoria o abrir apps (complejidad 1-4).
  * "NIVEL_2_OPERATIVO" -> crear/leer documentos (Word, Excel, PDF), controlar apps con teclado/mouse, navegar en web o analizar pantalla (complejidad 5-7).
  * "NIVEL_3_ARQUITECTO" -> tareas complejas multi-paso, programar módulos, refactorizar, depurar tracebacks o diseñar arquitectura (complejidad 8-10).
- "respuesta_filler": frase corta y natural en español (máximo 12 palabras) con tono amigable de Sora para responder de inmediato mientras procesas si es NIVEL_2 o NIVEL_3. Si es NIVEL_1_RAPIDO, déjala vacía "".
"""


def build_router_prompt(
    domains: Iterable[str] | None = None,
    *,
    allowed: Iterable[str] | None = None,
) -> str:
    """Genera el prompt del router con los dominios activos (incluye integraciones)."""
    if allowed is not None:
        allowed_set = {str(d) for d in allowed if d}
        names = ["none"]
        for dom in sorted(({d for d in _BASE_DOMAINS if d in allowed_set} | {str(d) for d in (domains or ()) if str(d) in allowed_set}) - {"none"}):
            names.append(dom)
    else:
        names = list(_BASE_DOMAINS)
        for dom in sorted(set(domains or ())):
            if dom and dom not in names:
                names.append(str(dom))
    return _ROUTER_SYSTEM_PROMPT.replace("__DOMINIOS__", ", ".join(f'"{n}"' for n in names))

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


@dataclass(frozen=True)
class RoutingDecision:
    complejidad_logica: int = 2
    requiere_herramientas: list[str] = field(default_factory=list)
    ruta_seleccionada: RouteName = "NIVEL_1_RAPIDO"
    respuesta_filler: str = ""


class SemanticRouter:
    """Clasifica la petición en Nivel 0 (<200ms) y genera filler de transición."""

    def __init__(
        self,
        base_url: str,
        model: str,
        keep_alive: str = "15m",
        domains_provider: Callable[[], Iterable[str]] | None = None,
        *,
        runtime: ModelRuntime | None = None,
        provider_client: ModelProviderClient | None = None,
        cloud_target: dict[str, str] | None = None,
        cloud_fallback: dict[str, str] | None = None,
        cloud_mode: bool = False,
    ) -> None:
        self.model = model
        self.keep_alive = keep_alive
        self._domains_provider = domains_provider
        self._runtime = runtime
        self._provider_client = provider_client
        self._cloud_target = cloud_target or {}
        self._cloud_fallback = cloud_fallback or {}
        self._cloud_mode = cloud_mode
        self._client = httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(12.0))

    async def close(self) -> None:
        await self._client.aclose()

    def _heuristic_fallback(self, user_text: str) -> RoutingDecision:
        if _ARCHITECT_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=8,
                requiere_herramientas=["filesystem_code", "terminal_runner"],
                ruta_seleccionada="NIVEL_3_ARQUITECTO",
                respuesta_filler="¡Claro! Déjame analizar la arquitectura un segundo...",
            )
        if _OPERATIVE_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=6,
                requiere_herramientas=["browser_use"],
                ruta_seleccionada="NIVEL_2_OPERATIVO",
                respuesta_filler="Enseguida lo reviso en pantalla, dame un momento.",
            )
        return RoutingDecision(
            complejidad_logica=2,
            requiere_herramientas=["none"],
            ruta_seleccionada="NIVEL_1_RAPIDO",
            respuesta_filler="",
        )

    async def classify(self, user_text: str) -> RoutingDecision:
        # Peticiones directas de abrir apps o páginas web van directo a Nivel 1 Rápido (sin burocracia de planes)
        lowered = user_text.lower()
        if re.search(r"\b(abre|abrir|inicia|iniciar|entra\s+a|ve\s+a|visita|pon|reproduce)\b", lowered) and not re.search(
            r"\b(plan|pasos|complej|orquest|arquitect|analiza\s+todo|autocorr)\b", lowered
        ):
            return RoutingDecision(
                complejidad_logica=2,
                requiere_herramientas=["app_control"],
                ruta_seleccionada="NIVEL_1_RAPIDO",
                respuesta_filler="",
            )

        # Peticiones muy cortas (<= 4 palabras sin verbos de código/web) van directo a Nivel 1
        words = user_text.strip().split()
        if len(words) <= 4 and not _ARCHITECT_HINT.search(user_text) and not _OPERATIVE_HINT.search(user_text):
            return RoutingDecision(
                complejidad_logica=1,
                requiere_herramientas=["none"],
                ruta_seleccionada="NIVEL_1_RAPIDO",
                respuesta_filler="",
            )

        domains: Iterable[str] | None = None
        if self._domains_provider is not None:
            try:
                domains = self._domains_provider()
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudieron obtener dominios para el router: %s", exc)
        prompt = build_router_prompt(
            domains,
            allowed=REMOTE_DOMAINS if is_remote_turn() else None,
        )
        try:
            messages = [
                {"role": "system", "content": prompt},
                {"role": "user", "content": user_text},
            ]
            if self._cloud_mode and self._provider_client is not None:
                external_fallback = (
                    self._cloud_fallback
                    if self._cloud_fallback.get("provider") in ("openai", "anthropic", "gemini", "openrouter")
                    else {}
                )
                try:
                    response, _provider = await self._provider_client.chat_with_fallback(
                        self._cloud_target,
                        external_fallback,
                        messages,
                        json_mode=True,
                    )
                    raw = response.get("message", {}).get("content", "{}")
                except ProviderError as exc:
                    if self._cloud_fallback.get("provider") != "ollama" or not self._cloud_fallback.get("model"):
                        raise
                    self._provider_client.mark_failed(exc.provider)
                    fallback_model = str(self._cloud_fallback["model"])
                    payload = {
                        "model": fallback_model,
                        "stream": False,
                        "format": "json",
                        "keep_alive": self.keep_alive,
                        "options": {"num_ctx": 4096, "temperature": 0.1},
                        "messages": messages,
                    }
                    if "qwen3" in fallback_model.lower():
                        payload["think"] = False
                    if self._runtime is None:
                        resp = await self._client.post("/api/chat", json=payload)
                        resp.raise_for_status()
                        fallback_data = resp.json()
                    else:
                        async with self._runtime.lease(fallback_model):
                            resp = await self._client.post("/api/chat", json=payload)
                            resp.raise_for_status()
                            fallback_data = resp.json()
                    raw = fallback_data.get("message", {}).get("content", "{}")
            else:
                payload = {
                    "model": self.model,
                    "stream": False,
                    "format": "json",
                    "keep_alive": self.keep_alive,
                    "options": {"num_ctx": 4096, "temperature": 0.1},
                    "messages": messages,
                }
                if "qwen3" in self.model.lower():
                    payload["think"] = False
                if self._runtime is None:
                    resp = await self._client.post("/api/chat", json=payload)
                    resp.raise_for_status()
                    data_raw = resp.json()
                else:
                    async with self._runtime.lease(self.model):
                        resp = await self._client.post("/api/chat", json=payload)
                        resp.raise_for_status()
                        data_raw = resp.json()
                raw = data_raw.get("message", {}).get("content", "{}")
            data = json.loads(raw)

            route = data.get("ruta_seleccionada", "NIVEL_1_RAPIDO")
            if route not in ("NIVEL_1_RAPIDO", "NIVEL_2_OPERATIVO", "NIVEL_3_ARQUITECTO"):
                route = "NIVEL_1_RAPIDO"

            tools = data.get("requiere_herramientas", [])
            if not isinstance(tools, list):
                tools = []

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
        except Exception as exc:  # noqa: BLE001
            logger.warning("Fallback heurístico en Router Nivel 0 (%s).", exc)
            return self._heuristic_fallback(user_text)

