"""Motor de planificación y ejecución autónoma de tareas complejas multi-paso.
Permite descomponer un objetivo en pasos estructurados, ejecutarlos secuencialmente
con herramientas locales y reportar el progreso en tiempo real.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

ProgressNotifier = Callable[[str, int, int], Awaitable[None]]


class ComplexTaskPlanner:
    """Ejecutor orquestado de planes de tareas complejas."""

    def __init__(self, tool_executor: Callable[[str, dict[str, Any]], Awaitable[str]]) -> None:
        self.tool_executor = tool_executor

    async def ejecutar_plan(
        self,
        objetivo: str,
        pasos: list[dict[str, Any]],
        notificador: ProgressNotifier | None = None,
    ) -> str:
        """Ejecuta una lista ordenada de pasos con llamadas a herramientas y genera un informe final."""
        if not pasos:
            return f"Plan vacío para el objetivo: '{objetivo}'. No se ejecutaron acciones."

        total_pasos = len(pasos)
        resultados_pasos: list[dict[str, Any]] = []
        logger.info("Iniciando plan complejo (%d pasos) para objetivo: '%s'", total_pasos, objetivo)

        for idx, paso in enumerate(pasos, start=1):
            descripcion = paso.get("descripcion", f"Paso {idx}")
            herramienta = paso.get("herramienta", "")
            parametros = paso.get("parametros", {}) or {}

            logger.info("Ejecutando paso %d/%d: %s -> %s(%s)", idx, total_pasos, descripcion, herramienta, parametros)

            if notificador:
                try:
                    await notificador(f"Ejecutando paso {idx}/{total_pasos}: {descripcion}", idx, total_pasos)
                except Exception as notif_exc:
                    logger.warning("Fallo al notificar progreso: %s", notif_exc)

            resultado_texto = ""
            estado = "exito"

            if not herramienta:
                resultado_texto = f"Paso informativo completado: {descripcion}"
            else:
                try:
                    # Inyectar resultados previos si hay placeholders tipo {{paso_1}}
                    import inspect
                    params_procesados = self._sustituir_placeholders(parametros, resultados_pasos)
                    call_res = self.tool_executor(herramienta, params_procesados)
                    if inspect.isawaitable(call_res):
                        res = await call_res
                    else:
                        res = call_res
                    resultado_texto = str(res)
                    if "error" in resultado_texto.lower() and not "sin error" in resultado_texto.lower():
                        estado = "advertencia"
                except Exception as step_exc:
                    logger.exception("Error al ejecutar paso %d (%s)", idx, herramienta)
                    resultado_texto = f"Error en paso {idx}: {step_exc}"
                    estado = "fallo"

            resultados_pasos.append({
                "numero": idx,
                "descripcion": descripcion,
                "herramienta": herramienta,
                "estado": estado,
                "resultado": resultado_texto,
            })

            # Si falla un paso crítico, registrar y continuar con los posibles
            if estado == "fallo" and paso.get("es_critico", False):
                logger.warning("Paso crítico %d falló. Abortando pasos restantes del plan.", idx)
                break

        # Compilar informe final
        informe = [f"### 📋 Informe de Tarea Compleja: {objetivo}"]
        informe.append(f"**Progreso:** {len(resultados_pasos)}/{total_pasos} pasos ejecutados.")
        informe.append("")

        for r in resultados_pasos:
            icono = "✅" if r["estado"] == "exito" else ("⚠️" if r["estado"] == "advertencia" else "❌")
            informe.append(f"{icono} **Paso {r['numero']}: {r['descripcion']}**")
            res_preview = r['resultado'].strip()
            if len(res_preview) > 300:
                res_preview = res_preview[:297] + "..."
            informe.append(f"   > {res_preview}")

        return "\n".join(informe)

    def _sustituir_placeholders(self, params: dict[str, Any], resultados_pasos: list[dict[str, Any]]) -> dict[str, Any]:
        """Sustituye referencias como {{paso_1}} por la salida de pasos anteriores."""
        if not resultados_pasos:
            return params

        res_dict = {f"paso_{r['numero']}": r["resultado"] for r in resultados_pasos}

        def _reemplazar(valor: Any) -> Any:
            if isinstance(valor, str):
                for k, v in res_dict.items():
                    tag = f"{{{{{k}}}}}"
                    if tag in valor:
                        valor = valor.replace(tag, v)
                return valor
            if isinstance(valor, dict):
                return {k: _reemplazar(v) for k, v in valor.items()}
            if isinstance(valor, list):
                return [_reemplazar(item) for item in valor]
            return valor

        return {k: _reemplazar(v) for k, v in params.items()}
