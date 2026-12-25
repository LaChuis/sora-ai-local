"""Nivel 3 (Cerebro Arquitecto Senior): Local Ollama, API externa o CLI OpenCode + Escalado."""

from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

import httpx

from config import ArchitectConfig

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
        num_ctx_provider: Callable[[], int] | None = None,
    ) -> None:
        self.cfg = cfg
        self.ollama_base_url = ollama_base_url
        self.workspace_dir = workspace_dir
        self._num_ctx_provider = num_ctx_provider
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(240.0))

    def _effective_num_ctx(self) -> int:
        if self._num_ctx_provider is not None:
            try:
                return max(512, int(self._num_ctx_provider()))
            except Exception:  # noqa: BLE001
                pass
        return 4096

    async def close(self) -> None:
        await self._client.aclose()

    async def solve(self, prompt: str, context: str = "") -> str:
        full_prompt = f"{context}\n\nPetición:\n{prompt}".strip() if context else prompt

        if self.cfg.mode == "opencode_cli" and shutil.which("opencode"):
            return await self._run_opencode_cli(full_prompt)

        if self.cfg.mode == "external_api":
            api_key = os.environ.get(self.cfg.api_key_env, "").strip()
            if api_key:
                return await self._run_external_api(full_prompt, api_key)
            logger.warning(
                "Modo external_api activo pero falta %s; usando Ollama local (%s).",
                self.cfg.api_key_env,
                self.cfg.local_model,
            )

        return await self._run_local_ollama(full_prompt)

    async def escalate(self, contexto: str, traceback: str) -> str:
        """Mecanismo de auto-escalado cuando Nivel 1 o 2 reciben error o baja confianza."""
        logger.info("Escalando problema a Nivel 3 Arquitecto...")
        escalation_prompt = (
            "Un nivel inferior falló al ejecutar una tarea. Diagnostica la causa raíz "
            "y da la solución concreta.\n\n"
            f"Contexto:\n{contexto}\n\nError / Traceback:\n{traceback}"
        )
        return await self.solve(escalation_prompt)

    async def _run_local_ollama(self, prompt: str) -> str:
        url = f"{self.ollama_base_url.rstrip('/')}/api/chat"
        payload = {
            "model": self.cfg.local_model,
            "stream": False,
            "keep_alive": self.cfg.keep_alive,
            "think": self.cfg.think,
            "options": {"num_ctx": self._effective_num_ctx()},
            "messages": [
                {"role": "system", "content": _ARCHITECT_SYSTEM},
                {"role": "user", "content": prompt},
            ],
        }
        if "qwen3" in self.cfg.local_model.lower():
            payload["think"] = False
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

