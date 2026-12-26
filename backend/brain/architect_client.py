"""Nivel 3 (Cerebro Arquitecto Senior): Local Ollama, API externa o CLI OpenCode + Escalado."""

from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
from pathlib import Path

import httpx

from config import ArchitectConfig
from config import ModelRoutingConfig
from brain.model_providers import ModelProviderClient, ProviderError
from brain.model_runtime import ModelRuntime, ModelSwitchError

logger = logging.getLogger(__name__)

_ARCHITECT_SYSTEM = (
    "Eres el Cerebro Arquitecto Senior de Sora. Analiza problemas de ingeniería, "
    "código y depuración con rigor profesional. Al final resume la solución de forma "
    "clara y breve en español (máximo 3 frases sin markdown complejo) para leerla en voz alta."
)


class ArchitectBrain:
    """Ejecuta tareas complejas de programación o escalados desde Niveles 1 y 2."""

    def __init__(
        self,
        cfg: ArchitectConfig,
        ollama_base_url: str,
        workspace_dir: Path,
        *,
        routing: ModelRoutingConfig | None = None,
        provider_client: ModelProviderClient | None = None,
        runtime: ModelRuntime | None = None,
    ) -> None:
        self.cfg = cfg
        self.ollama_base_url = ollama_base_url
        self.workspace_dir = workspace_dir
        self.routing = routing
        self.provider_client = provider_client
        self.runtime = runtime
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(240.0))

    @property
    def uses_local_reasoning(self) -> bool:
        if self.routing is None:
            return self.cfg.mode != "external_api"
        if self.routing.mode == "local":
            return True
        return self.routing.reasoning_provider == "ollama" or not self.routing.reasoning_provider

    async def close(self) -> None:
        await self._client.aclose()

    async def solve(self, prompt: str, context: str = "") -> str:
        full_prompt = f"{context}\n\nPetición:\n{prompt}".strip() if context else prompt

        if self.cfg.mode == "opencode_cli" and shutil.which("opencode"):
            return await self._run_opencode_cli(full_prompt)

        route = self.routing
        provider = route.reasoning_provider if route is not None else ""
        if route is not None and route.mode == "local":
            model = route.reasoning_model if provider == "ollama" and route.reasoning_model else self.cfg.local_model
            try:
                return await self._run_local_ollama(full_prompt, model)
            except (httpx.HTTPError, ModelSwitchError):
                if route.fallback_provider == "ollama" and route.fallback_model:
                    logger.warning("Modelo local de razonamiento falló; se intenta el modelo local de respaldo.")
                    return await self._run_local_ollama(full_prompt, route.fallback_model)
                raise
        if route is not None and route.mode == "cloud":
            if provider in ("openai", "anthropic", "gemini", "openrouter"):
                return await self._run_configured_provider(full_prompt)
            raise ProviderError(provider or "cloud", "cloud_provider_not_configured")

        if provider in ("openai", "anthropic", "gemini", "openrouter"):
            return await self._run_configured_provider(full_prompt)

        if route is not None and provider == "ollama" and route.reasoning_model:
            try:
                return await self._run_local_ollama(full_prompt, route.reasoning_model)
            except (httpx.HTTPError, ModelSwitchError):
                if route.fallback_provider in ("openai", "anthropic", "gemini", "openrouter"):
                    logger.warning("Modelo local de razonamiento falló; se intenta el proveedor de respaldo.")
                    return await self._run_provider_target(
                        {
                            "provider": route.fallback_provider,
                            "model": route.fallback_model,
                            "base_url": route.fallback_base_url,
                        },
                        full_prompt,
                    )
                if route.fallback_provider == "ollama" and route.fallback_model:
                    return await self._run_local_ollama(full_prompt, route.fallback_model)
                raise

        if self.cfg.mode == "external_api" and route is None:
            api_key = os.environ.get(self.cfg.api_key_env, "").strip()
            if api_key:
                return await self._run_external_api(full_prompt, api_key)
            logger.warning(
                "Modo external_api activo pero falta %s; usando Ollama local (%s).",
                self.cfg.api_key_env,
                self.cfg.local_model,
            )

        local_model = route.reasoning_model if route is not None and route.reasoning_model else self.cfg.local_model
        try:
            return await self._run_local_ollama(full_prompt, local_model)
        except (httpx.HTTPError, ModelSwitchError):
            if route is not None and route.fallback_provider in ("openai", "anthropic", "gemini", "openrouter"):
                logger.warning("Modelo local de razonamiento falló; se intenta el proveedor de respaldo.")
                return await self._run_provider_target(
                    {
                        "provider": route.fallback_provider,
                        "model": route.fallback_model,
                        "base_url": route.fallback_base_url,
                    },
                    full_prompt,
                )
            if route is not None and route.fallback_provider == "ollama" and route.fallback_model:
                return await self._run_local_ollama(full_prompt, route.fallback_model)
            raise

    async def _run_provider_target(self, target: dict[str, str], prompt: str) -> str:
        if self.provider_client is None:
            raise ProviderError("provider", "provider_client_not_available")
        response = await self.provider_client.chat(
            target.get("provider", ""),
            target.get("model", ""),
            [
                {"role": "system", "content": _ARCHITECT_SYSTEM},
                {"role": "user", "content": prompt},
            ],
            base_url=target.get("base_url", ""),
        )
        return str(response.get("message", {}).get("content") or "").strip()

    async def _run_configured_provider(self, prompt: str) -> str:
        if self.routing is None or self.provider_client is None:
            raise ProviderError("provider", "provider_client_not_available")
        messages = [
            {"role": "system", "content": _ARCHITECT_SYSTEM},
            {"role": "user", "content": prompt},
        ]
        primary = {
            "provider": self.routing.reasoning_provider,
            "model": self.routing.reasoning_model,
            "base_url": self.routing.reasoning_base_url,
        }
        fallback = {
            "provider": self.routing.fallback_provider,
            "model": self.routing.fallback_model,
            "base_url": self.routing.fallback_base_url,
        }
        external_fallback = fallback if fallback["provider"] in ("openai", "anthropic", "gemini", "openrouter") else None
        try:
            response, _effective_provider = await self.provider_client.chat_with_fallback(primary, external_fallback, messages)
            return str(response.get("message", {}).get("content") or "").strip()
        except ProviderError as exc:
            if fallback["provider"] == "ollama" and fallback["model"]:
                self.provider_client.mark_failed(exc.provider)
                logger.warning("Proveedor de razonamiento no disponible; se intenta el respaldo local configurado.")
                return await self._run_local_ollama(prompt, fallback["model"])
            raise

    async def escalate(self, contexto: str, traceback: str) -> str:
        """Mecanismo de auto-escalado cuando Nivel 1 o 2 reciben error o baja confianza."""
        logger.info("Escalando problema a Nivel 3 Arquitecto...")
        escalation_prompt = (
            "Un nivel inferior falló al ejecutar una tarea. Diagnostica la causa raíz "
            "y da la solución concreta.\n\n"
            f"Contexto:\n{contexto}\n\nError / Traceback:\n{traceback}"
        )
        return await self.solve(escalation_prompt)

    async def _run_local_ollama(self, prompt: str, model: str | None = None) -> str:
        chosen_model = model or self.cfg.local_model
        url = f"{self.ollama_base_url.rstrip('/')}/api/chat"
        payload = {
            "model": chosen_model,
            "stream": False,
            "keep_alive": self.cfg.keep_alive,
            "think": self.cfg.think,
            "options": {"num_ctx": 4096},
            "messages": [
                {"role": "system", "content": _ARCHITECT_SYSTEM},
                {"role": "user", "content": prompt},
            ],
        }
        if "qwen3" in chosen_model.lower():
            payload["think"] = False
        if self.runtime is None:
            resp = await self._client.post(url, json=payload)
            resp.raise_for_status()
        else:
            async with self.runtime.lease(chosen_model):
                resp = await self._client.post(url, json=payload)
                resp.raise_for_status()
        raw = resp.json().get("message", {}).get("content") or ""
        return re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL).strip()

    async def _run_external_api(self, prompt: str, api_key: str) -> str:
        url = f"{self.cfg.api_base_url.rstrip('/')}/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}"}
        payload = {
            "model": self.cfg.api_model,
            "messages": [
                {"role": "system", "content": _ARCHITECT_SYSTEM},
                {"role": "user", "content": prompt},
            ],
        }
        resp = await self._client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        choices = resp.json().get("choices", [])
        if not choices:
            return "El arquitecto externo no devolvió respuesta."
        return (choices[0].get("message", {}).get("content") or "").strip()

    async def _run_opencode_cli(self, prompt: str) -> str:
        proc = await asyncio.create_subprocess_exec(
            "opencode",
            "run",
            prompt,
            cwd=str(self.workspace_dir),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=180.0)
        out = stdout.decode("utf-8", errors="replace").strip()
        err = stderr.decode("utf-8", errors="replace").strip()
        if proc.returncode != 0:
            return f"OpenCode devolvió error: {err or out}"
        return out or "Tarea completada con OpenCode."

