"""Superpoder Self-Healing (Fase 4): bucle de ejecución y auto-corrección hasta 3 veces."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import subprocess
from pathlib import Path

from brain.architect_client import ArchitectBrain

from tools.command_policy import evaluate_command
from tools.confirmation_manager import ConfirmationManager

logger = logging.getLogger(__name__)


def _extract_json_fix(raw: str) -> dict[str, str]:
    match = re.search(r"\{.*\}", raw, re.DOTALL)
    if not match:
        return {}
    try:
        data = json.loads(match.group(0))
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}


async def auto_heal_command(
    workspace_dir: Path,
    ruta_relativa: str,
    comando_prueba: str,
    architect: ArchitectBrain,
    max_retries: int = 3,
    confirmations: ConfirmationManager | None = None,
) -> str:
    """Ejecuta comando_prueba; si falla, lee stderr y pide al Nivel 3 corregir el archivo."""
    target = (workspace_dir / ruta_relativa.strip().lstrip("/\\")).resolve()
    if not target.is_relative_to(workspace_dir.resolve()):
        return "Acceso denegado: la ruta debe permanecer dentro del workspace de proyectos."
    if not target.exists():
        return f"No existe el archivo a probar: {ruta_relativa}"

    decision = evaluate_command(comando_prueba, workspace_dir)
    if not decision.allowed:
        logger.warning("Self-healing rechazado por política: %s", decision.reason)
        return f"Comando de prueba rechazado por política de seguridad: {decision.reason}"
    if decision.requires_confirmation:
        if confirmations is None:
            return (
                "El comando de prueba requiere confirmación explícita y no hay gestor "
                "de confirmaciones disponible; no se ejecutó."
            )
        approved, msg = await confirmations.request_confirmation(
            action_type="comando",
            summary="Ejecutar comando de prueba (self-healing)",
            details=comando_prueba,
        )
        if not approved:
            return f"Acción cancelada por seguridad: {msg}"

    last_err = ""
    for attempt in range(1, max_retries + 1):
        proc = await asyncio.to_thread(
            subprocess.run,
            list(decision.argv),
            cwd=str(workspace_dir),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=30,
            shell=False,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        out = proc.stdout.strip()
        err = proc.stderr.strip()

        if proc.returncode == 0:
            return (
                f"Listo: '{ruta_relativa}' pasó '{comando_prueba}' en el intento {attempt}. "
                f"Salida: {out or '(sin salida)'}"
            )

        last_err = err or out or f"Código de salida {proc.returncode}"
        logger.warning("Self-healing intento %d/%d falló: %s", attempt, max_retries, last_err)

        if attempt == max_retries:
            break

        current_code = target.read_text(encoding="utf-8", errors="replace")
        fix_prompt = (
            "Corrige el siguiente archivo para que el comando de prueba pase sin errores. "
            "Devuelve EXCLUSIVAMENTE un JSON válido con las claves "
            '"codigo_corregido" (string con el archivo completo) y "explicacion" (frase breve).\n\n'
            f"Archivo ({ruta_relativa}):\n```\n{current_code}\n```\n\n"
            f"Comando fallido: {comando_prueba}\n"
            f"Error / Traceback:\n{last_err}"
        )
        raw_reply = await architect.solve(fix_prompt)
        parsed = _extract_json_fix(raw_reply)
        fixed_code = parsed.get("codigo_corregido")
        if not fixed_code:
            return f"No pude generar una corrección automática válida tras el intento {attempt}: {last_err}"

        target.write_text(fixed_code, encoding="utf-8")
        logger.info("Archivo '%s' actualizado automáticamente en intento %d.", ruta_relativa, attempt)

    return f"Tras {max_retries} intentos, '{comando_prueba}' siguió fallando con: {last_err}"

