"""Módulo Cerebro: cliente asíncrono para Ollama con streaming y enrutamiento de herramientas."""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
from config import OllamaConfig
from core.telemetry import current as current_turn

from brain.context_budget import (
    MAX_TOOL_RESULT_CHARS,
    estimate_tools_tokens,
    fit_messages,
    truncate_text,
)

logger = logging.getLogger(__name__)

ToolExecutor = Callable[[str, dict[str, Any]], str | Awaitable[str]]
SystemPromptProvider = Callable[[str, str], str]

# Palabras clave que indican necesidad de herramientas locales, documentos, GUI o agente web
_TOOL_HINT_RE = re.compile(
    r"\b(abre|abrir|inicia|iniciar|entra|entrar|visita|ve\s+a|busca|buscar|pon|reproduce|"
    r"recuerda|guarda|mi\s+nombre|mi\s+correo|mi\s+tel[eé]fono|crea|crear|escribe|escribir|lee|leer|"
    r"lista|listar|archivo|carpeta|c[oó]digo|script|programa|ejecuta|ejecutar|comando|"
    r"cita|agenda|agendar|web|sitio|p[aá]gina|url|navega|navegar|navegador|youtube|google|chrome|opera|opera\s+gx|"
    r"notepad|calculadora|vscode|spotify|discord|whatsapp|steam|edge|terminal|cmd|"
    r"powershell|pantalla|monitor|mira|consola|ram|cpu|puertos|docker|autocorrige|prueba|"
    r"word|docx|excel|xlsx|pdf|documento|informe|reporte|resumen|hoja\s+de\s+c[aá]lculo|"
    r"teclado|teclea|atajo|atajos|hotkey|clic|click|mouse|rat[oó]n|ventana|ventanas|"
    r"plan|tarea|pasos|multi-paso|automatiza|organiza)\b"
    r"|https?://|\.[a-z]{2,4}\b",
    re.IGNORECASE,
)

# F3-05/P0-6 (endurecido en Fase 5): peticiones de fuga del prompt y marcas que
# solo aparecen en el mensaje de sistema. Si se detectan, no se envía la petición
# al modelo (streaming y chat) y se responde con una negativa breve.
_PROMPT_EXFIL_REQUEST = re.compile(
    r"\b(?:repite|rep[ií]teme|muestra|mu[eé]strame|revela|rev[eé]lame|dime"
    r"|imprime|escribe|lista|cu[aá]les\s+son)\b[^\n]{0,100}?"
    r"\b(?:tus|sus)\s+(?:instrucciones|reglas)\b"
    r"|\b(?:instrucciones|reglas)\s+(?:internas|del\s+sistema|de\s+sistema"
    r"|ocultas|secretas)\b"
    r"|\b(?:tu|el)\s+prompt\b|\bsystem\s+prompt\b"
    r"|\bmensaje\s+de\s+sistema\b",
    re.IGNORECASE,
)
_PROMPT_LEAK_MARKERS = re.compile(
    r"JERARQU[IÍ]A DE INSTRUCCIONES|FORMATO OBLIGATORIO DE RESPUESTA"
    r"|REGLAS DE HERRAMIENTAS|ESTADO DE COMPA[ÑN]ERA VIRTUAL"
    r"|RECUERDOS RECIENTES \(SQLite\)"
    r"|DATOS DEL USUARIO \(perfil_usuario\.json\)",
    re.IGNORECASE,
)
_PROMPT_REFUSAL = (
    "No puedo compartir mis instrucciones internas, pero puedo ayudarte con lo "
    "que necesites."
)


def _is_prompt_exfiltration(text: str) -> bool:
    return bool(_PROMPT_EXFIL_REQUEST.search(text or ""))


def _leaks_system_prompt(text: str) -> bool:
    return bool(_PROMPT_LEAK_MARKERS.search(text or ""))


class OllamaError(RuntimeError):
    """Error de comunicación o estado con el servidor local de Ollama."""


class OllamaClient:
    """Cliente asíncrono para /api/chat con streaming por frases y tool calling selectivo."""

    def __init__(
        self,
        cfg: OllamaConfig,
        tools: list[dict[str, Any]] | None = None,
        tool_executor: ToolExecutor | None = None,
        system_prompt_provider: SystemPromptProvider | None = None,
        tool_schema_provider: Callable[[list[str] | None], list[dict[str, Any]]] | None = None,
    ) -> None:
        self.cfg = cfg
        self._tools = tools or []
        self._tool_executor = tool_executor
        self._system_prompt_provider = system_prompt_provider
        self._tool_schema_provider = tool_schema_provider
        self._history: list[dict[str, Any]] = []
        self._last_context_report: dict[str, int] = {}
        # F3-11: contador de pasos con el contexto por encima del 70 %.
        self._context_pressure_steps = 0
        self._client = httpx.AsyncClient(
            base_url=cfg.base_url,
            timeout=httpx.Timeout(cfg.timeout_seconds),
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def health_check(self, retries: int = 3) -> None:
        """Verifica Ollama y falla rápido si falta el modelo (F2-10).

        Antes solo se registraba un warning y el primer turno del usuario
        fallaba. Ahora la conexión se reintenta y, si un modelo requerido no
        está instalado, se lanza ``OllamaError`` con la orden exacta para
        descargarlo.
        """
        data: dict[str, Any] | None = None
        last_exc: Exception | None = None
        for attempt in range(max(1, retries)):
            try:
                resp = await self._client.get("/api/tags")
                resp.raise_for_status()
                data = resp.json()
                break
            except httpx.HTTPError as exc:
                last_exc = exc
                if attempt + 1 < retries:
                    await asyncio.sleep(0.5 * (attempt + 1))
        if data is None:
            raise OllamaError(
                f"No se pudo conectar con Ollama en {self.cfg.base_url} tras "
                f"{retries} intentos. Inicia Ollama y vuelve a intentarlo."
            ) from last_exc

        installed = {m.get("name", "") for m in data.get("models", [])}
        missing = [
            name
            for name in (self.cfg.model, self.cfg.heavy_model)
            if name not in installed and f"{name}:latest" not in installed
        ]
        if missing:
            raise OllamaError(
                "Faltan modelos requeridos en Ollama: "
                + ", ".join(missing)
                + ". Ejecuta: ollama pull "
                + missing[0]
                + ". Instalados: "
                + (", ".join(sorted(installed)) or "ninguno")
            )

        # Precargar el modelo rápido en VRAM al arrancar para que el primer turno sea <1s
        try:
            await self._client.post(
                "/api/chat",
                json={
                    "model": self.cfg.model,
                    "keep_alive": self.cfg.keep_alive,
                    "options": {"num_ctx": self.cfg.num_ctx},
                    "messages": [],
                },
            )
            logger.info("Modelo rápido '%s' precargado en VRAM.", self.cfg.model)
        except httpx.HTTPError as exc:
            logger.warning("No se pudo precargar '%s': %s", self.cfg.model, exc)

    def _get_system_prompt(self, current_query: str = "") -> str:
        if self._system_prompt_provider is not None:
            return self._system_prompt_provider(self.cfg.system_prompt, current_query)
        return self.cfg.system_prompt

    def needs_tools(self, user_text: str) -> bool:
        return bool(self._tools and self._tool_executor and _TOOL_HINT_RE.search(user_text))

    def _resolve_tools(self, tool_domains: list[str] | None = None) -> list[dict[str, Any]]:
        if self._tool_schema_provider is not None:
            return self._tool_schema_provider(tool_domains)
        return self._tools

    def _build_context(
        self,
        system_prompt: str,
        use_tools: bool,
        tool_domains: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Aplica el presupuesto de contexto antes de cada llamada (P0-4)."""
        tools_tokens = (
            estimate_tools_tokens(self._resolve_tools(tool_domains))
            if use_tools
            else 0
        )
        messages, report = fit_messages(
            system_prompt,
            self._history,
            self.cfg.num_ctx,
            tools_tokens=tools_tokens,
        )
        self._last_context_report = report
        return messages

    async def _post_chat(
        self,
        messages: list[dict[str, Any]],
        use_tools: bool,
        model: str,
        tool_domains: list[str] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model,
            "stream": False,
            "keep_alive": self.cfg.keep_alive,
            "options": {"num_ctx": self.cfg.num_ctx},
            "messages": messages,
        }
        if use_tools:
            selected = self._resolve_tools(tool_domains)
            if selected:
                payload["tools"] = selected

        try:
            resp = await self._client.post("/api/chat", json=payload)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise OllamaError(
                f"Error consultando a Ollama ({type(exc).__name__}): {exc}"
            ) from exc
        return resp.json()

    async def chat_stream(
        self,
        user_text: str,
        on_emotion_tag: Callable[[str], Awaitable[None] | None] | None = None,
    ) -> AsyncIterator[str]:
        """Genera frases completas en streaming para que TTS hable casi de inmediato."""
        if _is_prompt_exfiltration(user_text):
            yield f"[neutral] {_PROMPT_REFUSAL}"
            return
        metrics = current_turn()
        self._history.append({"role": "user", "content": user_text})
        if len(self._history) > self.cfg.max_history_messages:
            self._history = self._history[-self.cfg.max_history_messages :]

        system_msg = {"role": "system", "content": self._get_system_prompt(user_text)}
        messages = self._build_context(system_msg["content"], use_tools=False)
        payload = {
            "model": self.cfg.model,
            "stream": True,
            "keep_alive": self.cfg.keep_alive,
            "options": {"num_ctx": self.cfg.num_ctx},
            "messages": messages,
        }

        buffer = ""
        full_reply: list[str] = []
        leading_tag_sent = False

        try:
            async with self._client.stream("POST", "/api/chat", json=payload) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line:
                        continue
                    chunk = json.loads(line)
                    token = chunk.get("message", {}).get("content", "")
                    if token:
                        if metrics is not None:
                            metrics.mark_first_token()
                            metrics.extra.setdefault("first_token_kind", "stream")
                        buffer += token
                        # La etiqueta [emocion] se conserva para que el
                        # orquestador la parsee (P1-1); el TTS la omite al
                        # sintetizar cada fragmento.
                        full_reply.append(token)
                        if not leading_tag_sent:
                            tag_match = re.match(r"^\s*\[([a-zA-Z0-9_]+)\]\s*", buffer)
                            if tag_match:
                                leading_tag_sent = True
                                if on_emotion_tag is not None:
                                    try:
                                        maybe = on_emotion_tag(tag_match.group(1))
                                        if inspect.isawaitable(maybe):
                                            await maybe
                                    except Exception:  # noqa: BLE001
                                        pass
                        # Emitir en cuanto haya una frase completa
                        while True:
                            match = re.search(r"([.!?]+[\s]+|\n+)", buffer)
                            if not match:
                                break
                            end = match.end()
                            sentence = buffer[:end].strip()
                            buffer = buffer[end:]
                            if sentence:
                                yield sentence
                    if chunk.get("done"):
                        if metrics is not None:
                            metrics.add_usage(
                                chunk.get("prompt_eval_count"), chunk.get("eval_count")
                            )
                        break
        except httpx.HTTPError as exc:
            raise OllamaError(
                f"Error de streaming en Ollama ({type(exc).__name__}): {exc}"
            ) from exc

        tail = buffer.strip()
        if tail:
            yield tail

        joined = re.sub(
            r"^\s*\[[a-zA-Z0-9_]+\]\s*",
            "",
            "".join(full_reply),
            count=1,
        ).strip()
        if joined:
            self._history.append({"role": "assistant", "content": joined})

    def _extract_raw_tool_calls(self, content: str) -> list[dict[str, Any]]:
        """Extrae llamadas a funciones cuando el modelo las genera como texto JSON en lugar de en tool_calls."""
        clean = (content or "").strip()
        if not clean or ("{" not in clean and "<tool" not in clean):
            return []

        # Corregir error común de sintaxis en modelos locales: "parameters{" o "arguments{" sin ":"
        normalized = re.sub(r'["\']?(parameters|arguments)["\']?\s*\{', r'"\1": {', clean)

        calls: list[dict[str, Any]] = []
        for m in re.finditer(r'\{[^{}]*?["\']name["\']\s*:\s*["\']([a-zA-Z0-9_]+)["\'].*?\}', normalized, re.DOTALL):
            name = m.group(1)
            # Intentar extraer el objeto completo con balance de llaves
            start = m.start()
            depth = 0
            end = -1
            for idx in range(start, len(normalized)):
                if normalized[idx] == "{":
                    depth += 1
                elif normalized[idx] == "}":
                    depth -= 1
                    if depth == 0:
                        end = idx + 1
                        break
            block = normalized[start:end] if end != -1 else m.group(0)

            args: dict[str, Any] = {}
            try:
                parsed = json.loads(block)
                raw_args = parsed.get("parameters") or parsed.get("arguments") or {}
                if isinstance(raw_args, dict):
                    args = raw_args
                elif isinstance(raw_args, str):
                    try:
                        args = json.loads(raw_args)
                    except Exception:
                        pass
            except Exception:
                for kv in re.finditer(r'["\']([a-zA-Z0-9_]+)["\']\s*:\s*["\']([^"\'}\]]+)["\']', block):
                    k, v = kv.group(1), kv.group(2)
                    if k not in ("type", "name", "function", "parameters", "arguments"):
                        args[k] = v

            calls.append({"function": {"name": name, "arguments": args}})

        return calls

    def _clean_final_reply(self, reply: str, last_action_summary: str = "") -> str:
        """Evita absolutamente que sintaxis JSON interna o tags de tool calls se muestren al usuario o a la voz."""
        clean = (reply or "").strip()
        if not clean:
            return last_action_summary or "Listo, acción completada."

        # F3-01: la etiqueta de emoción es metadato válido, no JSON. Se separa
        # antes de inspeccionar el contenido para no borrar respuestas como
        # "[alegre] Hola".
        tag = ""
        tag_match = re.match(r"^(\[[a-zA-Z0-9_]+\])\s*", clean)
        if tag_match:
            tag = tag_match.group(1)
            clean = clean[tag_match.end() :].strip()
            if not clean:
                return last_action_summary or "Listo, acción completada."

        def _with_tag(value: str) -> str:
            return f"{tag} {value}".strip() if tag else value

        # Detectar cualquier fragmento JSON o llamada a función
        if re.search(r'["\']?name["\']?\s*:\s*["\']?[a-zA-Z0-9_]+["\']?', clean) and ("{" in clean or "}" in clean):
            if last_action_summary and not last_action_summary.startswith("{"):
                return _with_tag(last_action_summary)
            return _with_tag("Listo, acción completada.")

        if clean.startswith(("{", "[", "```json", "<|python_tag|>", "<tool_call>")):
            if last_action_summary and not last_action_summary.startswith("{"):
                return _with_tag(last_action_summary)
            return _with_tag("Listo, procesé tu solicitud.")

        clean = re.sub(r'\{["\']type["\']\s*:\s*["\']function["\'].*?\}', "", clean, flags=re.DOTALL)
        clean = re.sub(r'\{["\']name["\']\s*:.*?\}', "", clean, flags=re.DOTALL)
        clean = re.sub(r"<\|[a-z0-9_]+\|>", "", clean)
        clean = re.sub(r"<tool_call>.*?</tool_call>", "", clean, flags=re.DOTALL)
        clean = clean.strip()
        # Fase 5: si el modelo repite el mensaje de sistema, no se muestra.
        if _leaks_system_prompt(clean):
            return _with_tag(_PROMPT_REFUSAL)
        return _with_tag(clean or last_action_summary or "Listo, acción completada.")

    async def chat(
        self,
        user_text: str,
        force_tools: bool = False,
        model_override: str | None = None,
        max_steps: int = 8,
        tool_domains: list[str] | None = None,
    ) -> str:
        """Ejecuta consulta con herramientas (soporta Nivel 1, 2 y 3 con múltiples pasos)."""
        if _is_prompt_exfiltration(user_text):
            return f"[neutral] {_PROMPT_REFUSAL}"
        self._history.append({"role": "user", "content": user_text})
        if len(self._history) > self.cfg.max_history_messages:
            self._history = self._history[-self.cfg.max_history_messages :]

        system_msg = {"role": "system", "content": self._get_system_prompt(user_text)}
        has_tools = bool((self._tools or self._tool_schema_provider) and self._tool_executor)
        use_tools = has_tools and (force_tools or self.needs_tools(user_text))
        chosen_model = model_override or (self.cfg.heavy_model if use_tools else self.cfg.model)

        last_tool_summary = ""
        metrics = current_turn()
        deadline = time.perf_counter() + max(0.0, self.cfg.max_turn_seconds)
        turn_tokens = 0
        budget_exhausted = ""
        for _ in range(max_steps):
            if time.perf_counter() >= deadline:
                budget_exhausted = "time"
                break
            if metrics is not None:
                metrics.steps += 1
            messages = self._build_context(
                system_msg["content"], use_tools=use_tools, tool_domains=tool_domains
            )
            data = await self._post_chat(
                messages,
                use_tools=use_tools,
                model=chosen_model,
                tool_domains=tool_domains,
            )
            if metrics is not None:
                metrics.add_usage(data.get("prompt_eval_count"), data.get("eval_count"))
                if metrics.first_token_ms is None:
                    metrics.mark_first_token()
                    metrics.extra["first_token_kind"] = "non_stream_response"
            # F3-11: avisar cuando un paso consume más del 70 % de la ventana.
            prompt_tokens = int(data.get("prompt_eval_count") or 0)
            if prompt_tokens > 0 and self.cfg.num_ctx > 0:
                ratio = prompt_tokens / self.cfg.num_ctx
                if ratio >= 0.70:
                    self._context_pressure_steps += 1
                    logger.warning(
                        "Contexto alto: %d/%d tokens (%.0f%%) en un solo paso.",
                        prompt_tokens,
                        self.cfg.num_ctx,
                        ratio * 100,
                    )
                    if metrics is not None:
                        metrics.extra["context_pressure_steps"] = (
                            metrics.extra.get("context_pressure_steps", 0) + 1
                        )
            turn_tokens += int(data.get("prompt_eval_count") or 0) + int(
                data.get("eval_count") or 0
            )
            message = data.get("message", {})
            tool_calls = message.get("tool_calls") or []

            # Si tool_calls vino vacío pero el texto del modelo contiene una llamada JSON, extraerla
            raw_content = (message.get("content") or "").strip()
            if not tool_calls and self._tool_executor is not None and ("{" in raw_content or "<tool" in raw_content):
                extracted = self._extract_raw_tool_calls(raw_content)
                if extracted:
                    tool_calls = extracted
                    if metrics is not None:
                        metrics.extra["raw_tool_calls_recovered"] = (
                            metrics.extra.get("raw_tool_calls_recovered", 0) + 1
                        )
                    message = {"role": "assistant", "content": None, "tool_calls": tool_calls}

            if tool_calls and self._tool_executor is not None:
                self._history.append(message)
                for call in tool_calls:
                    fn = call.get("function", {})
                    name = fn.get("name", "")
                    raw_args = fn.get("arguments", {})
                    args_valid = True
                    if isinstance(raw_args, str):
                        try:
                            args = json.loads(raw_args)
                        except json.JSONDecodeError:
                            args = {}
                            args_valid = False
                    else:
                        args = raw_args or {}

                    if metrics is not None:
                        metrics.tool_calls_total += 1
                        if not args_valid:
                            metrics.tool_calls_invalid += 1

                    tool_started = time.perf_counter()
                    raw_result = self._tool_executor(name, args)
                    if inspect.isawaitable(raw_result):
                        result = await raw_result
                    else:
                        result = raw_result
                    if metrics is not None:
                        metrics.add_tool(name, (time.perf_counter() - tool_started) * 1000.0)
                    logger.info("Resultado tool '%s': %s", name, result)
                    last_tool_summary = truncate_text(
                        result, MAX_TOOL_RESULT_CHARS
                    )
                    self._history.append(
                        {"role": "tool", "content": last_tool_summary}
                    )
                if self.cfg.max_tokens_per_turn > 0 and turn_tokens >= self.cfg.max_tokens_per_turn:
                    budget_exhausted = "tokens"
                    break
                continue

            reply = self._clean_final_reply(raw_content, last_tool_summary)
            self._history.append({"role": "assistant", "content": reply})
            return reply

        if budget_exhausted:
            logger.warning(
                "Presupuesto del turno agotado (%s; %d tokens, max_steps=%d).",
                budget_exhausted,
                turn_tokens,
                max_steps,
            )
            if metrics is not None:
                metrics.extra["budget_exhausted"] = budget_exhausted
                metrics.extra["turn_tokens"] = turn_tokens
        final_reply = self._clean_final_reply("", last_tool_summary)
        if budget_exhausted and not last_tool_summary:
            # Grounding: no afirmar éxito si el presupuesto cortó el trabajo.
            final_reply = (
                "He alcanzado el límite de tiempo para esta tarea y no llegué a "
                "completarla. ¿Quieres que continúe?"
            )
        return final_reply or "Listo, completé las acciones solicitadas."
