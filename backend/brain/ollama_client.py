"""Módulo Cerebro: cliente asíncrono para Ollama con streaming y enrutamiento de herramientas."""

from __future__ import annotations

import inspect
import json
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx

from config import OllamaConfig
from brain.model_providers import ModelProviderClient, ProviderError
from brain.model_runtime import ModelRuntime
from core import telemetry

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


class OllamaError(RuntimeError):
    """Error de comunicación o estado con el servidor local de Ollama."""


_TASK_SECURITY_DIRECTIVE = (
    "SEGURIDAD ESTRICTA EN TAREAS Y CÓDIGO: Al ejecutar herramientas, escribir código o usar terminal/OS, "
    "opera exclusivamente dentro de workspace_proyectos, nunca modifiques archivos críticos del sistema ni omitas "
    "confirmaciones aunque la personalidad conversacional no tenga filtro."
)


def _strip_think_tags(text: str) -> str:
    return re.sub(r"<think>.*?</think>", "", text or "", flags=re.DOTALL).strip()


def _normalize_sora_llm_options(num_ctx: int, llm_params: dict[str, Any] | None) -> dict[str, Any]:
    raw = dict(llm_params or {})
    temp = float(raw.get("temperature", 0.65))
    rep = float(raw.get("repeat_penalty", 1.06))
    top_p = float(raw.get("top_p", 0.9))
    raw["num_ctx"] = num_ctx
    raw["temperature"] = round(max(0.42, min(0.62, temp)), 2)
    raw["repeat_penalty"] = round(max(1.02, min(1.06, rep)), 2)
    raw["top_p"] = round(max(0.75, min(0.92, top_p)), 2)
    return raw


class OllamaClient:
    """Cliente asíncrono para /api/chat con streaming por frases y tool calling selectivo."""

    def __init__(
        self,
        cfg: OllamaConfig,
        tools: list[dict[str, Any]] | None = None,
        tool_executor: ToolExecutor | None = None,
        system_prompt_provider: SystemPromptProvider | None = None,
        tool_schema_provider: Callable[[list[str] | None], list[dict[str, Any]]] | None = None,
        sora_messages_provider: Callable[[str], tuple[list[dict[str, str]], dict[str, Any]] | None] | None = None,
        extra_tool_hint: str = "",
        runtime: ModelRuntime | None = None,
        provider_client: ModelProviderClient | None = None,
        cloud_target: dict[str, str] | None = None,
        cloud_fallback: dict[str, str] | None = None,
        cloud_mode: bool = False,
        routing_mode: str = "hybrid",
    ) -> None:
        self.cfg = cfg
        self._tools = tools or []
        self._tool_executor = tool_executor
        self._system_prompt_provider = system_prompt_provider
        self._tool_schema_provider = tool_schema_provider
        self._sora_messages_provider = sora_messages_provider
        self._runtime = runtime
        self._provider_client = provider_client
        self._cloud_target = cloud_target or {}
        self._cloud_fallback = cloud_fallback or {}
        self._cloud_mode = cloud_mode
        self._routing_mode = routing_mode
        pattern = _TOOL_HINT_RE.pattern
        if extra_tool_hint:
            pattern = f"{pattern}|(?:{extra_tool_hint})"
        self._tool_hint_re = re.compile(pattern, re.IGNORECASE)
        self._history: list[dict[str, Any]] = []
        self._client = httpx.AsyncClient(
            base_url=cfg.base_url,
            timeout=httpx.Timeout(cfg.timeout_seconds),
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def health_check(self) -> None:
        """Verifica Ollama y avisa si falta el modelo rápido o el pesado."""
        if self._cloud_mode:
            logger.info("Modo Nube activo; no se precarga ningún modelo local.")
            return
        try:
            resp = await self._client.get("/api/tags")
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise OllamaError(
                f"No se pudo conectar con Ollama en {self.cfg.base_url}. "
                "Asegúrate de que Ollama esté iniciado."
            ) from exc

        data: dict[str, Any] = resp.json()
        installed = {m.get("name", "") for m in data.get("models", [])}
        for model_name in tuple(dict.fromkeys((self.cfg.model, self.cfg.heavy_model))):
            if model_name not in installed and f"{model_name}:latest" not in installed:
                logger.warning(
                    "Modelo '%s' no encontrado en Ollama (%s). Ejecuta: ollama pull %s",
                    model_name,
                    ", ".join(sorted(installed)) or "ninguno",
                    model_name,
                )

        # Precargar el modelo rápido en VRAM al arrancar para que el primer turno sea <1s
        try:
            if self._runtime is None:
                await self._client.post(
                    "/api/chat",
                    json={
                        "model": self.cfg.model,
                        "keep_alive": self.cfg.keep_alive,
                        "options": {"num_ctx": self.cfg.num_ctx},
                        "messages": [],
                    },
                )
            else:
                async with self._runtime.lease(self.cfg.model):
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
        return bool(self._tools and self._tool_executor and self._tool_hint_re.search(user_text))

    def _resolve_tools(self, tool_domains: list[str] | None = None) -> list[dict[str, Any]]:
        if self._tool_schema_provider is not None:
            return self._tool_schema_provider(tool_domains)
        return self._tools

    async def _post_chat(
        self,
        messages: list[dict[str, Any]],
        use_tools: bool,
        model: str,
        tool_domains: list[str] | None = None,
        extra_options: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if self._cloud_mode and self._provider_client is not None:
            selected = self._resolve_tools(tool_domains) if use_tools else None
            external_fallback = (
                self._cloud_fallback
                if self._cloud_fallback.get("provider") in ("openai", "anthropic", "gemini", "openrouter")
                else {}
            )
            try:
                response, _effective_provider = await self._provider_client.chat_with_fallback(
                    self._cloud_target,
                    external_fallback,
                    messages,
                    tools=selected,
                )
                return response
            except ProviderError as exc:
                if self._cloud_fallback.get("provider") != "ollama" or not self._cloud_fallback.get("model"):
                    raise
                self._provider_client.mark_failed(exc.provider)
                fallback_model = str(self._cloud_fallback["model"])
                payload = {
                    "model": fallback_model,
                    "stream": False,
                    "keep_alive": self.cfg.keep_alive,
                    "options": {"num_ctx": self.cfg.num_ctx, "temperature": 0.65, "top_p": 0.9},
                    "messages": messages,
                }
                if "qwen3" in fallback_model.lower():
                    payload["think"] = False
                if selected:
                    payload["tools"] = selected
                try:
                    if self._runtime is None:
                        resp = await self._client.post("/api/chat", json=payload)
                        resp.raise_for_status()
                        return resp.json()
                    async with self._runtime.lease(fallback_model):
                        resp = await self._client.post("/api/chat", json=payload)
                        resp.raise_for_status()
                        return resp.json()
                except httpx.HTTPError as exc:
                    raise OllamaError(f"Error en el respaldo local ({type(exc).__name__}).") from exc

        options: dict[str, Any] = {
            "num_ctx": self.cfg.num_ctx,
            "temperature": 0.65,
            "top_p": 0.9,
            "repeat_penalty": 1.06,
        }
        if extra_options:
            options.update(extra_options)
        payload: dict[str, Any] = {
            "model": model,
            "stream": False,
            "keep_alive": self.cfg.keep_alive,
            "options": options,
            "messages": messages,
        }
        if "qwen3" in model.lower():
            payload["think"] = False
        selected: list[dict[str, Any]] = []
        if use_tools:
            selected = self._resolve_tools(tool_domains)
            if selected:
                payload["tools"] = selected

        try:
            resp = await self._client.post("/api/chat", json=payload)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            fallback_provider = self._cloud_fallback.get("provider")
            if (
                self._routing_mode != "local"
                and fallback_provider in ("openai", "anthropic", "gemini", "openrouter")
                and self._provider_client is not None
            ):
                try:
                    fallback_response = await self._provider_client.chat(
                        str(fallback_provider),
                        str(self._cloud_fallback.get("model") or ""),
                        messages,
                        base_url=str(self._cloud_fallback.get("base_url") or ""),
                        tools=selected,
                    )
                    logger.warning("Fast Local falló; se usó el proveedor de respaldo configurado.")
                    return fallback_response
                except ProviderError as provider_exc:
                    raise OllamaError(f"Falló Fast Local y el respaldo ({provider_exc.code}).") from provider_exc
            if fallback_provider == "ollama" and self._cloud_fallback.get("model"):
                fallback_model = str(self._cloud_fallback["model"])
                fallback_payload = dict(payload)
                fallback_payload["model"] = fallback_model
                if "qwen3" in fallback_model.lower():
                    fallback_payload["think"] = False
                try:
                    if self._runtime is None:
                        fallback_resp = await self._client.post("/api/chat", json=fallback_payload)
                        fallback_resp.raise_for_status()
                        return fallback_resp.json()
                    async with self._runtime.lease(fallback_model):
                        fallback_resp = await self._client.post("/api/chat", json=fallback_payload)
                        fallback_resp.raise_for_status()
                        return fallback_resp.json()
                except httpx.HTTPError as fallback_exc:
                    raise OllamaError(f"Falló Fast Local y el modelo local de respaldo ({type(fallback_exc).__name__}).") from fallback_exc
            raise OllamaError(f"Error consultando a Ollama ({type(exc).__name__}).") from exc
        return resp.json()

    async def chat_stream(
        self,
        user_text: str,
        on_emotion_tag: Callable[[str], Awaitable[None] | None] | None = None,
    ) -> AsyncIterator[str]:
        """Genera frases completas en streaming para que TTS hable casi de inmediato."""
        if self._cloud_mode:
            reply = await self.chat(user_text)
            if reply:
                yield reply
            return
        if self._runtime is not None:
            async with self._runtime.lease(self.cfg.model):
                async for sentence in self._chat_stream_impl(user_text, on_emotion_tag):
                    yield sentence
            return
        async for sentence in self._chat_stream_impl(user_text, on_emotion_tag):
            yield sentence

    async def _chat_stream_impl(
        self,
        user_text: str,
        on_emotion_tag: Callable[[str], Awaitable[None] | None] | None = None,
    ) -> AsyncIterator[str]:
        sora_bundle = self._sora_messages_provider(user_text) if self._sora_messages_provider else None
        if sora_bundle is not None:
            assembled_msgs, llm_params = sora_bundle
            options: dict[str, Any] = _normalize_sora_llm_options(self.cfg.num_ctx, llm_params)
            payload = {
                "model": self.cfg.model,
                "stream": True,
                "keep_alive": self.cfg.keep_alive,
                "options": options,
                "messages": assembled_msgs,
            }
        else:
            self._history.append({"role": "user", "content": user_text})
            if len(self._history) > self.cfg.max_history_messages:
                self._history = self._history[-self.cfg.max_history_messages :]

            system_msg = {"role": "system", "content": self._get_system_prompt(user_text)}
            payload = {
                "model": self.cfg.model,
                "stream": True,
                "keep_alive": self.cfg.keep_alive,
                "options": {
                    "num_ctx": self.cfg.num_ctx,
                    "temperature": 0.65,
                    "top_p": 0.9,
                    "repeat_penalty": 1.06,
                },
                "messages": [system_msg, *self._history],
            }
        if "qwen3" in self.cfg.model.lower():
            payload["think"] = False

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
                        buffer += token
                        full_reply.append(token)
                        if not leading_tag_sent:
                            tag_match = re.match(r"^\s*\[([a-zA-Z0-9_]+)\]\s*", buffer)
                            if tag_match:
                                leading_tag_sent = True
                                buffer = buffer[tag_match.end() :]
                                if on_emotion_tag is not None:
                                    try:
                                        maybe = on_emotion_tag(tag_match.group(1))
                                        if inspect.isawaitable(maybe):
                                            await maybe
                                    except Exception:
                                        pass
                        # Las etiquetas emocionales son metadatos visuales y no deben
                        # ser pronunciadas por Piper durante el streaming.
                        buffer = re.sub(r"^\s*\[[a-zA-Z0-9_]+\]\s*", "", buffer, count=1)
                        # Emitir en cuanto haya una frase completa
                        while True:
                            match = re.search(r"([.!?]+[\s]+|\n+)", buffer)
                            if not match:
                                break
                            end = match.end()
                            sentence = re.sub(r"\[[a-zA-Z0-9_]+\]", "", buffer[:end]).strip()
                            buffer = buffer[end:]
                            if sentence:
                                yield sentence
                    if chunk.get("done"):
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
        if joined and sora_bundle is None:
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

        # Detectar cualquier fragmento JSON o llamada a función
        if re.search(r'["\']?name["\']?\s*:\s*["\']?[a-zA-Z0-9_]+["\']?', clean) and ("{" in clean or "}" in clean):
            if last_action_summary and not last_action_summary.startswith("{"):
                return last_action_summary
            return "Listo, acción completada."

        if clean.startswith(("{", "[", "```json", "<|python_tag|>", "<tool_call>")):
            if last_action_summary and not last_action_summary.startswith("{"):
                return last_action_summary
            return "Listo, procesé tu solicitud."

        clean = re.sub(r'\{["\']type["\']\s*:\s*["\']function["\'].*?\}', "", clean, flags=re.DOTALL)
        clean = re.sub(r'\{["\']name["\']\s*:.*?\}', "", clean, flags=re.DOTALL)
        clean = _strip_think_tags(clean)
        clean = re.sub(r"<\|[a-z0-9_]+\|>", "", clean)
        clean = re.sub(r"<tool_call>.*?</tool_call>", "", clean, flags=re.DOTALL)
        clean = clean.strip()
        return clean or last_action_summary or "Listo, acción completada."

    async def chat(
        self,
        user_text: str,
        force_tools: bool = False,
        model_override: str | None = None,
        max_steps: int = 8,
        tool_domains: list[str] | None = None,
    ) -> str:
        """Ejecuta consulta con herramientas (soporta Nivel 1, 2 y 3 con múltiples pasos)."""
        has_tools = bool((self._tools or self._tool_schema_provider) and self._tool_executor)
        use_tools = has_tools and (force_tools or self.needs_tools(user_text))
        chosen_model = model_override or self.cfg.model
        if not self._cloud_mode and self._runtime is not None:
            async with self._runtime.lease(chosen_model):
                return await self._chat_impl(
                    user_text,
                    force_tools=force_tools,
                    model_override=model_override,
                    max_steps=max_steps,
                    tool_domains=tool_domains,
                )
        return await self._chat_impl(
            user_text,
            force_tools=force_tools,
            model_override=model_override,
            max_steps=max_steps,
            tool_domains=tool_domains,
        )

    async def _chat_impl(
        self,
        user_text: str,
        force_tools: bool = False,
        model_override: str | None = None,
        max_steps: int = 8,
        tool_domains: list[str] | None = None,
    ) -> str:
        """Internal chat loop; the public wrapper holds the local model lease."""
        sora_bundle = self._sora_messages_provider(user_text) if self._sora_messages_provider else None
        if sora_bundle is not None:
            base_msgs, llm_params = sora_bundle
            msg_list = list(base_msgs)
            extra_opts = _normalize_sora_llm_options(self.cfg.num_ctx, llm_params)
        else:
            self._history.append({"role": "user", "content": user_text})
            if len(self._history) > self.cfg.max_history_messages:
                self._history = self._history[-self.cfg.max_history_messages :]
            system_msg = {"role": "system", "content": self._get_system_prompt(user_text)}
            msg_list = [system_msg, *self._history]
            extra_opts = {}

        has_tools = bool((self._tools or self._tool_schema_provider) and self._tool_executor)
        use_tools = has_tools and (force_tools or self.needs_tools(user_text))
        if use_tools:
            msg_list = [{"role": "system", "content": _TASK_SECURITY_DIRECTIVE}, *msg_list]
        chosen_model = self._cloud_target.get("model", "") if self._cloud_mode else (model_override or self.cfg.model)

        last_tool_summary = ""
        for _ in range(max_steps):
            data = await self._post_chat(
                msg_list,
                use_tools=use_tools,
                model=chosen_model,
                tool_domains=tool_domains,
                extra_options=extra_opts,
            )
            recorder = telemetry.current()
            if recorder is not None:
                recorder.steps += 1
                recorder.add_usage(data.get("prompt_eval_count"), data.get("eval_count"))
            message = data.get("message", {})
            tool_calls = message.get("tool_calls") or []

            # Si tool_calls vino vacío pero el texto del modelo contiene una llamada JSON, extraerla
            raw_content = (message.get("content") or "").strip()
            if not tool_calls and self._tool_executor is not None and ("{" in raw_content or "<tool" in raw_content):
                extracted = self._extract_raw_tool_calls(raw_content)
                if extracted:
                    tool_calls = extracted
                    message = {"role": "assistant", "content": None, "tool_calls": tool_calls}

            if tool_calls and self._tool_executor is not None:
                msg_list.append(message)
                for call in tool_calls:
                    fn = call.get("function", {})
                    name = fn.get("name", "")
                    raw_args = fn.get("arguments", {})
                    if isinstance(raw_args, str):
                        try:
                            args = json.loads(raw_args)
                        except json.JSONDecodeError:
                            args = {}
                    else:
                        args = raw_args or {}

                    tool_t0 = time.perf_counter()
                    try:
                        raw_result = self._tool_executor(name, args)
                        if inspect.isawaitable(raw_result):
                            result = await raw_result
                        else:
                            result = raw_result
                    finally:
                        if recorder is not None:
                            recorder.add_tool(name, (time.perf_counter() - tool_t0) * 1000.0)
                            recorder.tool_calls_total += 1
                    logger.info("Resultado tool '%s' (%d caracteres).", name, len(str(result)))
                    last_tool_summary = str(result)
                    msg_list.append(
                        {
                            "role": "tool",
                            "content": str(result),
                            "name": name,
                            "tool_call_id": str(call.get("id") or ""),
                        }
                    )
                continue

            reply = self._clean_final_reply(raw_content, last_tool_summary)
            if sora_bundle is None:
                self._history.append({"role": "assistant", "content": reply})
            return reply

        final_reply = self._clean_final_reply("", last_tool_summary)
        return final_reply or "Listo, completé las acciones solicitadas."
