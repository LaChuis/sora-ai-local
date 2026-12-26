"""External chat provider adapters with normalized tool calls and safe errors."""

from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import Mapping, Sequence
from typing import Any
from urllib.parse import urlparse

import httpx

from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

_DEFAULT_URLS = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
}
_ENV_KEYS = {
    "openai": ("OPENAI_API_KEY", "DEEPSEEK_API_KEY"),
    "openrouter": ("OPENROUTER_API_KEY",),
    "anthropic": ("ANTHROPIC_API_KEY",),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
}


class ProviderError(RuntimeError):
    """A provider request failed without including credentials or prompt content."""

    def __init__(self, provider: str, code: str, retryable: bool = False) -> None:
        self.provider = provider
        self.code = code
        self.retryable = retryable
        super().__init__(f"{provider}: {code}")


def _safe_error(provider: str, status: int) -> ProviderError:
    if status == 429:
        code = "quota_or_rate_limit"
    elif status in (401, 403):
        code = "authentication_or_access"
    elif status >= 500:
        code = "provider_unavailable"
    else:
        code = f"http_{status}"
    return ProviderError(provider, code, retryable=status == 429 or status >= 500)


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _tool_specs(tools: Sequence[dict[str, Any]] | None) -> list[dict[str, Any]]:
    return [tool for tool in (tools or []) if isinstance(tool, dict) and tool.get("type") == "function"]


def _normalize_openai_tool_calls(rows: object) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    if not isinstance(rows, list):
        return calls
    for row in rows:
        if not isinstance(row, dict):
            continue
        fn = row.get("function") if isinstance(row.get("function"), dict) else {}
        raw_args = fn.get("arguments", {})
        if isinstance(raw_args, str):
            try:
                raw_args = json.loads(raw_args)
            except json.JSONDecodeError:
                raw_args = {}
        calls.append(
            {
                "id": str(row.get("id") or ""),
                "type": "function",
                "function": {
                    "name": str(fn.get("name") or ""),
                    "arguments": raw_args if isinstance(raw_args, dict) else {},
                },
            }
        )
    return calls


def _gemini_schema(value: object) -> object:
    if isinstance(value, dict):
        return {
            key: (item.upper() if key == "type" and isinstance(item, str) else _gemini_schema(item))
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_gemini_schema(item) for item in value]
    return value


def _anthropic_messages(messages: Sequence[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    system_parts: list[str] = []
    result: list[dict[str, Any]] = []
    for message in messages:
        role = str(message.get("role") or "user")
        content = _text(message.get("content"))
        if role == "system":
            if content:
                system_parts.append(content)
            continue
        if role == "tool":
            previous = result[-1] if result and result[-1].get("role") == "user" else None
            if previous is None:
                previous = {"role": "user", "content": []}
                result.append(previous)
            if isinstance(previous["content"], str):
                previous["content"] = [{"type": "text", "text": previous["content"]}]
            previous["content"].append(
                {
                    "type": "tool_result",
                    "tool_use_id": str(message.get("tool_call_id") or "sora-tool"),
                    "content": content,
                }
            )
            continue
        blocks: list[dict[str, Any]] = []
        if content:
            blocks.append({"type": "text", "text": content})
        calls = message.get("tool_calls")
        if isinstance(calls, list):
            for index, call in enumerate(calls):
                fn = call.get("function") if isinstance(call, dict) and isinstance(call.get("function"), dict) else {}
                args = fn.get("arguments", {})
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except json.JSONDecodeError:
                        args = {}
                blocks.append(
                    {
                        "type": "tool_use",
                        "id": str(call.get("id") or f"sora-tool-{index}"),
                        "name": str(fn.get("name") or ""),
                        "input": args if isinstance(args, dict) else {},
                    }
                )
        result.append({"role": "assistant" if role == "assistant" else "user", "content": blocks or content})
    return "\n\n".join(system_parts), result


def _gemini_contents(messages: Sequence[dict[str, Any]]) -> tuple[list[str], list[dict[str, Any]]]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []
    for message in messages:
        role = str(message.get("role") or "user")
        content = _text(message.get("content"))
        if role == "system":
            if content:
                system_parts.append(content)
            continue
        if role == "tool":
            parts = [
                {
                    "functionResponse": {
                        "name": str(message.get("name") or "tool"),
                        "response": {"content": content},
                    }
                }
            ]
            contents.append({"role": "user", "parts": parts})
            continue
        parts: list[dict[str, Any]] = []
        if content:
            parts.append({"text": content})
        calls = message.get("tool_calls")
        if isinstance(calls, list):
            for call in calls:
                fn = call.get("function") if isinstance(call, dict) and isinstance(call.get("function"), dict) else {}
                args = fn.get("arguments", {})
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except json.JSONDecodeError:
                        args = {}
                parts.append({"functionCall": {"name": str(fn.get("name") or ""), "args": args if isinstance(args, dict) else {}}})
        contents.append({"role": "model" if role == "assistant" else "user", "parts": parts or [{"text": ""}]})
    return system_parts, contents


class ModelProviderClient:
    """Chat API adapters for OpenAI, Anthropic, Gemini and OpenRouter."""

    def __init__(self, secrets: SecretStore | None = None) -> None:
        self._secrets = secrets or SecretStore()
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=12.0))
        self._cooldowns: dict[str, float] = {}

    async def close(self) -> None:
        await self._client.aclose()

    def _api_key(self, provider: str) -> str:
        secret = self._secrets.get(f"model-provider:{provider}:api-key")
        if secret:
            return secret.strip()
        for env_name in _ENV_KEYS.get(provider, ()):
            value = os.environ.get(env_name, "").strip()
            if value:
                return value
        return ""

    async def chat(
        self,
        provider: str,
        model: str,
        messages: Sequence[dict[str, Any]],
        *,
        base_url: str = "",
        tools: Sequence[dict[str, Any]] | None = None,
        json_mode: bool = False,
    ) -> dict[str, Any]:
        provider = provider.strip().lower()
        if provider not in _DEFAULT_URLS or not model.strip():
            raise ProviderError(provider or "unknown", "provider_or_model_not_configured")
        key = self._api_key(provider)
        if not key:
            raise ProviderError(provider, "api_key_not_configured")
        endpoint = (base_url.strip() or _DEFAULT_URLS[provider]).rstrip("/")
        parsed = urlparse(endpoint)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ProviderError(provider, "invalid_base_url")
        try:
            if provider in ("openai", "openrouter"):
                return await self._openai_chat(provider, endpoint, key, model, messages, tools, json_mode)
            if provider == "anthropic":
                return await self._anthropic_chat(endpoint, key, model, messages, tools, json_mode)
            return await self._gemini_chat(endpoint, key, model, messages, tools, json_mode)
        except ProviderError:
            raise
        except httpx.TimeoutException as exc:
            raise ProviderError(provider, "timeout", retryable=True) from exc
        except httpx.ConnectError as exc:
            raise ProviderError(provider, "connection_failed", retryable=True) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(provider, "network_error", retryable=True) from exc
        except (KeyError, TypeError, ValueError) as exc:
            raise ProviderError(provider, "invalid_provider_response") from exc

    async def chat_with_fallback(
        self,
        primary: Mapping[str, str],
        fallback: Mapping[str, str] | None,
        messages: Sequence[dict[str, Any]],
        *,
        tools: Sequence[dict[str, Any]] | None = None,
        json_mode: bool = False,
    ) -> tuple[dict[str, Any], str]:
        provider = str(primary.get("provider") or "")
        if self._cooldowns.get(provider, 0.0) > time.monotonic():
            if not fallback or not fallback.get("provider") or not fallback.get("model"):
                raise ProviderError(provider or "unknown", "provider_temporarily_unavailable", retryable=True)
            result = await self.chat(
                str(fallback.get("provider") or ""),
                str(fallback.get("model") or ""),
                messages,
                base_url=str(fallback.get("base_url") or ""),
                tools=tools,
                json_mode=json_mode,
            )
            return result, str(fallback.get("provider") or "")
        try:
            result = await self.chat(
                str(primary.get("provider") or ""),
                str(primary.get("model") or ""),
                messages,
                base_url=str(primary.get("base_url") or ""),
                tools=tools,
                json_mode=json_mode,
            )
            return result, str(primary.get("provider") or "")
        except ProviderError as exc:
            if not fallback or not fallback.get("provider") or not fallback.get("model"):
                raise
            # Keep the selected backup for the rest of the short routing window,
            # including auth/configuration failures as well as transport/quota errors.
            self.mark_failed(exc.provider)
            logger.warning("Proveedor %s falló (%s); se intenta el respaldo configurado.", exc.provider, exc.code)
            result = await self.chat(
                str(fallback.get("provider") or ""),
                str(fallback.get("model") or ""),
                messages,
                base_url=str(fallback.get("base_url") or ""),
                tools=tools,
                json_mode=json_mode,
            )
            return result, str(fallback.get("provider") or "")

    def mark_failed(self, provider: str, cooldown_seconds: float = 45.0) -> None:
        """Avoid retrying a provider for every tool step after a transport/quota failure."""
        self._cooldowns[provider.strip().lower()] = time.monotonic() + max(5.0, cooldown_seconds)

    async def _openai_chat(
        self,
        provider: str,
        base_url: str,
        key: str,
        model: str,
        messages: Sequence[dict[str, Any]],
        tools: Sequence[dict[str, Any]] | None,
        json_mode: bool,
    ) -> dict[str, Any]:
        url = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
        normalized_messages: list[dict[str, Any]] = []
        last_tool_ids: list[str] = []
        for message in messages:
            row = dict(message)
            calls = row.get("tool_calls")
            if row.get("role") == "assistant" and isinstance(calls, list):
                normalized_calls: list[dict[str, Any]] = []
                last_tool_ids = []
                for index, call in enumerate(calls):
                    fn = call.get("function") if isinstance(call, dict) and isinstance(call.get("function"), dict) else {}
                    call_id = str(call.get("id") or f"sora-call-{index}")
                    args = fn.get("arguments", {})
                    normalized_calls.append(
                        {
                            "id": call_id,
                            "type": "function",
                            "function": {
                                "name": str(fn.get("name") or ""),
                                "arguments": args if isinstance(args, str) else json.dumps(args, ensure_ascii=False),
                            },
                        }
                    )
                    last_tool_ids.append(call_id)
                row["tool_calls"] = normalized_calls
            elif row.get("role") == "tool" and not row.get("tool_call_id") and last_tool_ids:
                row["tool_call_id"] = last_tool_ids.pop(0)
            normalized_messages.append(row)
        payload: dict[str, Any] = {"model": model, "messages": normalized_messages}
        selected = _tool_specs(tools)
        if selected:
            payload["tools"] = selected
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        response = await self._client.post(url, headers={"Authorization": f"Bearer {key}"}, json=payload)
        if response.status_code >= 400:
            raise _safe_error(provider, response.status_code)
        choice = (response.json().get("choices") or [{}])[0]
        message = choice.get("message") if isinstance(choice, dict) else {}
        message = message if isinstance(message, dict) else {}
        return {
            "message": {
                "role": "assistant",
                "content": _text(message.get("content")),
                "tool_calls": _normalize_openai_tool_calls(message.get("tool_calls")),
            }
        }

    async def _anthropic_chat(
        self,
        base_url: str,
        key: str,
        model: str,
        messages: Sequence[dict[str, Any]],
        tools: Sequence[dict[str, Any]] | None,
        json_mode: bool,
    ) -> dict[str, Any]:
        system, normalized = _anthropic_messages(messages)
        payload: dict[str, Any] = {"model": model, "max_tokens": 4096, "messages": normalized}
        if system:
            payload["system"] = system + ("\nReturn only a valid JSON object." if json_mode else "")
        selected = _tool_specs(tools)
        if selected:
            payload["tools"] = [
                {
                    "name": item.get("function", {}).get("name"),
                    "description": item.get("function", {}).get("description", ""),
                    "input_schema": item.get("function", {}).get("parameters", {"type": "object", "properties": {}}),
                }
                for item in selected
            ]
        response = await self._client.post(
            f"{base_url}/messages",
            headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            json=payload,
        )
        if response.status_code >= 400:
            raise _safe_error("anthropic", response.status_code)
        blocks = response.json().get("content") or []
        text_parts: list[str] = []
        calls: list[dict[str, Any]] = []
        for block in blocks:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text":
                text_parts.append(_text(block.get("text")))
            elif block.get("type") == "tool_use":
                calls.append(
                    {
                        "id": str(block.get("id") or ""),
                        "type": "function",
                        "function": {"name": str(block.get("name") or ""), "arguments": block.get("input") or {}},
                    }
                )
        return {"message": {"role": "assistant", "content": "".join(text_parts), "tool_calls": calls}}

    async def _gemini_chat(
        self,
        base_url: str,
        key: str,
        model: str,
        messages: Sequence[dict[str, Any]],
        tools: Sequence[dict[str, Any]] | None,
        json_mode: bool,
    ) -> dict[str, Any]:
        system, contents = _gemini_contents(messages)
        payload: dict[str, Any] = {"contents": contents}
        if system or json_mode:
            payload["system_instruction"] = {
                "parts": [{"text": "\n\n".join(system) + ("\nReturn only a valid JSON object." if json_mode else "")}]
            }
        if json_mode:
            payload["generationConfig"] = {"responseMimeType": "application/json"}
        selected = _tool_specs(tools)
        if selected:
            payload["tools"] = [
                {
                    "functionDeclarations": [
                        {
                            "name": item.get("function", {}).get("name"),
                            "description": item.get("function", {}).get("description", ""),
                            "parameters": _gemini_schema(
                                item.get("function", {}).get("parameters", {"type": "object", "properties": {}})
                            ),
                        }
                        for item in selected
                    ]
                }
            ]
        url = f"{base_url}/models/{model}:generateContent"
        response = await self._client.post(url, params={"key": key}, json=payload)
        if response.status_code >= 400:
            raise _safe_error("gemini", response.status_code)
        parts = (((response.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or [])
        text_parts: list[str] = []
        calls: list[dict[str, Any]] = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            if isinstance(part.get("text"), str):
                text_parts.append(part["text"])
            call = part.get("functionCall")
            if isinstance(call, dict):
                calls.append(
                    {
                        "id": "",
                        "type": "function",
                        "function": {
                            "name": str(call.get("name") or ""),
                            "arguments": call.get("args") if isinstance(call.get("args"), dict) else {},
                        },
                    }
                )
        return {"message": {"role": "assistant", "content": "".join(text_parts), "tool_calls": calls}}
