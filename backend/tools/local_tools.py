"""Herramientas locales ejecutables por el LLM mediante Ollama Tool Calling."""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

from integrations.policy import REMOTE_DOMAINS, is_remote_turn
from integrations.registry import redact_args
from memory.memory_store import MemoryStore
from memory.reminder_manager import ReminderManager
from tools.catalogs import (
    APP_ALIASES,
    KNOWN_BROWSERS,
    SITE_URLS,
    discover_start_menu_apps,
    resolve_browser_order,
)
from tools.app_interaction_tools import (
    enfocar_ventana,
    enviar_atajo_teclado,
    escribir_texto_en_aplicacion,
    hacer_clic_pantalla,
    listar_ventanas_abiertas,
    obtener_estado_pantalla,
)
from tools.confirmation_manager import (
    ConfirmationManager,
    is_dangerous_command,
    is_dangerous_web_task,
    is_hard_blocked_command,
)
from tools.document_tools import (
    crear_documento_word,
    crear_hoja_calculo_excel,
    leer_documento_completo,
)
from tools.self_healing import auto_heal_command
from tools.system_guardian import inspect_system_and_ports
from tools.task_planner import ComplexTaskPlanner
from tools.vision_mss import capturar_y_analizar_pantalla
from brain.model_runtime import ModelRuntime
from tools.web_agent import run_web_task

logger = logging.getLogger(__name__)

NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

TOOL_DOMAINS: dict[str, tuple[str, ...]] = {
    "abrir_aplicacion": ("os_control", "app_control"),
    "buscar_en_web": ("os_control", "app_control", "browser_use"),
    "guardar_recuerdo": ("memory",),
    "actualizar_perfil": ("memory",),
    "buscar_recuerdos": ("memory",),
    "olvidar_recuerdo": ("memory",),
    "exportar_memoria": ("memory",),
    "importar_memoria": ("memory",),
    "crear_recordatorio": ("memory", "reminders"),
    "iniciar_pomodoro": ("memory", "reminders"),
    "listar_recordatorios": ("memory", "reminders"),
    "cancelar_recordatorio": ("memory", "reminders"),
    "escribir_archivo": ("filesystem_code",),
    "leer_archivo": ("filesystem_code",),
    "ejecutar_comando": ("filesystem_code", "terminal_runner"),
    "agendar_en_web": ("browser_use",),
    "capturar_y_analizar_pantalla": ("vision_screen",),
    "ejecutar_y_autocorregir": ("filesystem_code", "terminal_runner"),
    "estado_sistema_y_puertos": ("os_control", "terminal_runner"),
    "crear_documento_word": ("documents",),
    "crear_hoja_calculo_excel": ("documents",),
    "leer_documento_completo": ("documents",),
    "escribir_texto_en_aplicacion": ("app_control", "os_control"),
    "enviar_atajo_teclado": ("app_control", "os_control"),
    "hacer_clic_pantalla": ("app_control", "os_control"),
    "enfocar_ventana": ("app_control", "os_control"),
    "listar_ventanas_abiertas": ("app_control", "os_control"),
    "ejecutar_plan_de_tareas": ("task_planner",),
}

TOOL_FEATURE_MAP: dict[str, str] = {
    "ejecutar_comando": "terminal",
    "ejecutar_y_autocorregir": "terminal",
    "agendar_en_web": "web_agent",
    "capturar_y_analizar_pantalla": "vision",
    "crear_documento_word": "documents",
    "crear_hoja_calculo_excel": "documents",
    "leer_documento_completo": "documents",
    "escribir_texto_en_aplicacion": "gui_control",
    "enviar_atajo_teclado": "gui_control",
    "hacer_clic_pantalla": "gui_control",
    "enfocar_ventana": "gui_control",
    "listar_ventanas_abiertas": "gui_control",
}


class LocalTools:
    """Expone definiciones JSON Schema filtrables por dominio y ejecuta acciones locales seguras."""

    def __init__(
        self,
        memory: MemoryStore,
        workspace_dir: Path,
        ollama_base_url: str = "http://127.0.0.1:11434",
        ollama_model: str = "qwen3:4b",
        vision_model: str = "qwen2.5-vl:7b",
        architect: Any = None,
        reminders: ReminderManager | None = None,
        confirmations: ConfirmationManager | None = None,
        preferred_browser: str = "auto",
        enabled_features: dict[str, bool] | None = None,
        integrations: Any = None,
        model_runtime: ModelRuntime | None = None,
    ) -> None:
        self.memory = memory
        self.reminders = reminders or ReminderManager(memory.memory_dir)
        self.confirmations = confirmations
        self.preferred_browser = preferred_browser
        self.enabled_features = dict(enabled_features or {})
        self.integrations = integrations
        self.workspace_dir = workspace_dir
        self.ollama_base_url = ollama_base_url
        self.ollama_model = ollama_model
        self.vision_model = vision_model
        self.model_runtime = model_runtime
        self.architect = architect
        self.workspace_dir.mkdir(parents=True, exist_ok=True)
        self.publish_state: Any = None
        self.planner = ComplexTaskPlanner(self.execute_async)

    def is_tool_enabled(self, name: str) -> bool:
        feat = TOOL_FEATURE_MAP.get(name)
        if not feat:
            return True
        return bool(self.enabled_features.get(feat, True))

    def _integration_schemas(self) -> list[dict[str, Any]]:
        if self.integrations is None:
            return []
        try:
            return list(self.integrations.schemas())
        except Exception as exc:  # noqa: BLE001
            logger.warning("No se pudieron obtener schemas de integraciones: %s", exc)
            return []

    def _domain_map(self) -> dict[str, tuple[str, ...]]:
        mapping: dict[str, tuple[str, ...]] = dict(TOOL_DOMAINS)
        if self.integrations is not None:
            try:
                mapping.update(self.integrations.dominios_por_tool())
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudieron obtener dominios de integraciones: %s", exc)
        return mapping

    def _is_remote_allowed(self, name: str) -> bool:
        domains = self._domain_map().get(name, ())
        return any(dom in REMOTE_DOMAINS for dom in domains)

    def known_domains(self) -> set[str]:
        domains: set[str] = set()
        for doms in self._domain_map().values():
            domains.update(doms)
        if self.integrations is not None:
            try:
                domains.update(self.integrations.dominios())
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudieron obtener dominios de integraciones: %s", exc)
        if is_remote_turn():
            domains = {dom for dom in domains if dom in REMOTE_DOMAINS}
        return domains

    def get_schemas(self, domains: list[str] | None = None) -> list[dict[str, Any]]:
        """Filtra schemas por dominio solicitado y capacidades activas en sora_settings.json."""
        all_schemas = [s for s in self._raw_schemas() if self.is_tool_enabled(s["function"]["name"])]
        all_schemas.extend(self._integration_schemas())
        if is_remote_turn():
            all_schemas = [s for s in all_schemas if self._is_remote_allowed(s["function"]["name"])]
        if not domains:
            return all_schemas
        clean_domains = {d for d in domains if d and d != "none"}
        if not clean_domains:
            return all_schemas
        domain_map = self._domain_map()
        filtered = [
            s
            for s in all_schemas
            if any(dom in clean_domains for dom in domain_map.get(s["function"]["name"], ()))
        ]
        if not filtered:
            logger.warning("Dominios %s sin herramientas; se exponen todas.", sorted(clean_domains))
        return filtered or all_schemas

    @property
    def schemas(self) -> list[dict[str, Any]]:
        return self.get_schemas(None)

    def _raw_schemas(self) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": "abrir_aplicacion",
                    "description": (
                        "Abre una aplicación de Windows (chrome, edge, notepad, calculadora, "
                        "explorador, vscode, powershell) o una URL web (https://...)."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "aplicacion": {
                                "type": "string",
                                "description": "Nombre de la app (ej. 'chrome') o URL completa.",
                            }
                        },
                        "required": ["aplicacion"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "guardar_recuerdo",
                    "description": "Guarda un hecho, nota o preferencia permanente en la memoria SQLite.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "categoria": {
                                "type": "string",
                                "description": "Categoría breve (ej. 'personal', 'trabajo', 'cita', 'preferencia').",
                            },
                            "contenido": {
                                "type": "string",
                                "description": "Texto del recuerdo a guardar.",
                            },
                        },
                        "required": ["categoria", "contenido"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "actualizar_perfil",
                    "description": "Actualiza un campo de perfil_usuario.json (nombre, correo, telefono, ciudad, horarios_preferidos, preferencias, reglas_personales).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "campo": {"type": "string"},
                            "valor": {"type": "string"},
                        },
                        "required": ["campo", "valor"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "buscar_recuerdos",
                    "description": "Busca recuerdos guardados en la memoria local relacionados con una consulta.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "consulta": {
                                "type": "string",
                                "description": "Palabras o tema que quieres buscar en los recuerdos.",
                            },
                            "limite": {
                                "type": "integer",
                                "description": "Cantidad máxima de resultados, entre 1 y 20.",
                            },
                        },
                        "required": ["consulta"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "olvidar_recuerdo",
                    "description": "Elimina un recuerdo local por su ID o por una frase que lo identifique.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "identificador": {
                                "type": "string",
                                "description": "ID mostrado por buscar_recuerdos o texto distintivo del recuerdo.",
                            },
                        },
                        "required": ["identificador"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "exportar_memoria",
                    "description": "Exporta el perfil y todos los recuerdos locales a un archivo de respaldo JSON.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Ruta opcional del JSON dentro de la carpeta de memoria (si se omite usa fecha/hora).",
                            },
                        },
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "importar_memoria",
                    "description": "Importa perfil y recuerdos desde un archivo de respaldo JSON sin duplicar recuerdos existentes.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_archivo": {
                                "type": "string",
                                "description": "Nombre o ruta del archivo JSON de respaldo a importar.",
                            },
                        },
                        "required": ["ruta_archivo"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "crear_recordatorio",
                    "description": "Programa un recordatorio persistente que avisa por voz al vencer el tiempo indicado.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "mensaje": {
                                "type": "string",
                                "description": "Qué debe recordar Sora al usuario.",
                            },
                            "minutos": {
                                "type": "number",
                                "description": "Tiempo en minutos desde ahora hasta el aviso (ej: 10, 0.5, 45).",
                            },
                        },
                        "required": ["mensaje", "minutos"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "iniciar_pomodoro",
                    "description": "Inicia una sesión Pomodoro persistente con bloque de enfoque y descanso automático.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "minutos_enfoque": {
                                "type": "integer",
                                "description": "Duración del bloque de concentración en minutos (por defecto 25).",
                            },
                            "minutos_descanso": {
                                "type": "integer",
                                "description": "Duración del descanso posterior en minutos (por defecto 5).",
                            },
                            "etiqueta": {
                                "type": "string",
                                "description": "Tema o tarea opcional de la sesión Pomodoro.",
                            },
                        },
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "listar_recordatorios",
                    "description": "Lista los recordatorios y sesiones Pomodoro pendientes con su ID y hora de vencimiento.",
                    "parameters": {
                        "type": "object",
                        "properties": {},
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "cancelar_recordatorio",
                    "description": "Cancela un recordatorio o Pomodoro pendiente por ID, palabra clave, 'pomodoro' o 'todos'.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "id_o_texto": {
                                "type": "string",
                                "description": "ID numérico, texto parcial, 'pomodoro' o 'todos'. Si se omite, cancela el más próximo.",
                            },
                        },
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "escribir_archivo",
                    "description": "Crea o sobrescribe un archivo de código o texto dentro del workspace de proyectos.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Ruta relativa dentro del workspace (ej. 'organizador.py').",
                            },
                            "contenido": {
                                "type": "string",
                                "description": "Contenido completo del archivo.",
                            },
                        },
                        "required": ["ruta_relativa", "contenido"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "leer_archivo",
                    "description": "Lee el contenido de un archivo dentro del workspace de proyectos.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Ruta relativa dentro de workspace_proyectos.",
                            }
                        },
                        "required": ["ruta_relativa"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "ejecutar_comando",
                    "description": "Ejecuta un comando en PowerShell dentro del workspace de proyectos (con timeout de 20s).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "comando": {
                                "type": "string",
                                "description": "Comando a ejecutar (ej. 'python mi_script.py').",
                            }
                        },
                        "required": ["comando"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "buscar_en_web",
                    "description": (
                        "Abre rápidamente una búsqueda en YouTube o Google en el navegador del usuario. "
                        "Úsala siempre que pidan buscar videos en YouTube o buscar información rápida en Google."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "consulta": {
                                "type": "string",
                                "description": "Texto o nombre del video/tema a buscar.",
                            },
                            "sitio": {
                                "type": "string",
                                "description": "'youtube' o 'google' (por defecto 'google').",
                            },
                        },
                        "required": ["consulta"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "agendar_en_web",
                    "description": (
                        "Usa un navegador Chromium controlado por IA (Playwright + Browser-Use) para "
                        "navegar en sitios web, buscar disponibilidad, llenar formularios con datos personales "
                        "y preparar citas médicas o trámites."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "tarea": {
                                "type": "string",
                                "description": "Descripción clara de la tarea web a realizar.",
                            },
                            "url_inicial": {
                                "type": "string",
                                "description": "URL opcional para iniciar la navegación.",
                            },
                        },
                        "required": ["tarea"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "capturar_y_analizar_pantalla",
                    "description": (
                        "Captura una captura real del monitor del usuario y la analiza "
                        "con el modelo de visión para diagnosticar errores, consola o UI."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "pregunta": {
                                "type": "string",
                                "description": "Qué buscar o analizar en la pantalla.",
                            },
                            "monitor_id": {
                                "type": "integer",
                                "description": "Número de monitor (1 = principal).",
                            },
                        },
                        "required": ["pregunta"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "ejecutar_y_autocorregir",
                    "description": (
                        "Ejecuta un comando de prueba/linter en el workspace y, si falla, "
                        "invoca al Arquitecto Senior hasta 3 veces para corregir el archivo."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Archivo relativo al workspace a corregir si falla.",
                            },
                            "comando_prueba": {
                                "type": "string",
                                "description": "Comando de prueba o compilación a ejecutar.",
                            },
                        },
                        "required": ["ruta_relativa", "comando_prueba"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "estado_sistema_y_puertos",
                    "description": (
                        "Consulta uso de RAM/CPU, proceso en primer plano, puertos locales "
                        "escuchando y contenedores Docker activos."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {},
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "crear_documento_word",
                    "description": (
                        "Crea un documento profesional de Microsoft Word (.docx) con formato, "
                        "títulos, subtítulos, párrafos, viñetas y tablas de datos estilizadas. "
                        "Lo abre automáticamente al terminar para el usuario."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Nombre de archivo o ruta (ej. 'informe_mensual.docx' o 'escritorio/resumen.docx').",
                            },
                            "titulo": {
                                "type": "string",
                                "description": "Título principal del documento en portada/encabezado.",
                            },
                            "secciones": {
                                "type": "array",
                                "description": "Lista de secciones del documento con encabezado, contenido, vinetas y/o tabla.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "encabezado": {"type": "string", "description": "Título de la sección."},
                                        "nivel": {"type": "integer", "description": "Nivel de encabezado (1 a 3)."},
                                        "contenido": {"type": "string", "description": "Texto del párrafo explicativo."},
                                        "vinetas": {
                                            "type": "array",
                                            "items": {"type": "string"},
                                            "description": "Puntos clave o viñetas.",
                                        },
                                        "tabla": {
                                            "type": "object",
                                            "description": "Tabla opcional con columnas y filas.",
                                            "properties": {
                                                "columnas": {"type": "array", "items": {"type": "string"}},
                                                "filas": {"type": "array", "items": {"type": "array"}},
                                            },
                                        },
                                    },
                                },
                            },
                            "abrir_al_terminar": {
                                "type": "boolean",
                                "description": "Si debe abrirse en Word/visor por defecto tras crearse (True por defecto).",
                            },
                        },
                        "required": ["ruta_relativa", "titulo", "secciones"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "crear_hoja_calculo_excel",
                    "description": (
                        "Crea una hoja de cálculo de Microsoft Excel (.xlsx) con encabezados con estilo profesional, "
                        "celdas bordeadas, formato numérico y auto-ajuste de columnas. La abre automáticamente."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Nombre de archivo o ruta (ej. 'presupuesto.xlsx' o 'escritorio/balance.xlsx').",
                            },
                            "titulo_hoja": {
                                "type": "string",
                                "description": "Nombre de la pestaña/hoja (ej. 'Finanzas 2026').",
                            },
                            "columnas": {
                                "type": "array",
                                "items": {"type": "string"},
                                "description": "Nombres de las columnas (ej. ['Concepto', 'Categoría', 'Monto']).",
                            },
                            "filas": {
                                "type": "array",
                                "items": {"type": "array"},
                                "description": "Filas de datos. Cada fila es una lista con los valores de cada columna.",
                            },
                            "abrir_al_terminar": {
                                "type": "boolean",
                                "description": "Si debe abrirse en Excel tras crearse (True por defecto).",
                            },
                        },
                        "required": ["ruta_relativa", "columnas", "filas"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "leer_documento_completo",
                    "description": (
                        "Lee y extrae el texto completo y tablas de documentos Word (.docx), "
                        "hojas de cálculo Excel (.xlsx/.xls), archivos PDF (.pdf), CSV, JSON, Markdown y texto plano."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "ruta_relativa": {
                                "type": "string",
                                "description": "Ruta del documento a leer (en workspace, escritorio o documentos).",
                            }
                        },
                        "required": ["ruta_relativa"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "escribir_texto_en_aplicacion",
                    "description": (
                        "Escribe o pega texto en el campo o ventana actualmente en foco en Windows. "
                        "Útil para rellenar campos en apps abiertas (Word, bloc de notas, navegador, etc.)."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "texto": {
                                "type": "string",
                                "description": "Texto exacto que se debe escribir o pegar.",
                            },
                            "presionar_enter": {
                                "type": "boolean",
                                "description": "Si debe presionar Enter después de escribir el texto.",
                            },
                        },
                        "required": ["texto"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "enviar_atajo_teclado",
                    "description": (
                        "Envía un atajo de teclado o tecla especial a la aplicación activa en Windows. "
                        "Ejemplos: 'ctrl+s' (guardar), 'ctrl+c', 'ctrl+v', 'alt+f4', 'enter', 'tab', 'esc', 'win+r'."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "atajo": {
                                "type": "string",
                                "description": "Atajo a enviar (ej. 'ctrl+s', 'alt+f4', 'enter', 'esc').",
                            }
                        },
                        "required": ["atajo"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "hacer_clic_pantalla",
                    "description": "Simula un clic del ratón (izquierdo, derecho o doble clic) en la pantalla o en coordenadas (x, y).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "integer", "description": "Coordenada X en pantalla (opcional)."},
                            "y": {"type": "integer", "description": "Coordenada Y en pantalla (opcional)."},
                            "tipo_clic": {
                                "type": "string",
                                "description": "'izquierdo', 'derecho' o 'medio' (por defecto 'izquierdo').",
                            },
                            "doble_clic": {
                                "type": "boolean",
                                "description": "True para doble clic, False para clic simple.",
                            },
                        },
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "enfocar_ventana",
                    "description": "Trae al frente y enfoca una ventana abierta en Windows por nombre o título de la aplicación.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "titulo_o_app": {
                                "type": "string",
                                "description": "Nombre o parte del título de la ventana (ej. 'Chrome', 'Word', 'Excel', 'Bloc de notas').",
                            }
                        },
                        "required": ["titulo_o_app"],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "listar_ventanas_abiertas",
                    "description": "Obtiene los títulos de todas las ventanas visibles actualmente abiertas en el escritorio.",
                    "parameters": {
                        "type": "object",
                        "properties": {},
                        "required": [],
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "ejecutar_plan_de_tareas",
                    "description": (
                        "Ejecuta de forma autónoma un plan de múltiples pasos para tareas complejas. "
                        "Permite orquestar secuencialmente lectura de archivos, generación de documentos, "
                        "apertura y control de aplicaciones, y comandos de terminal, reportando el progreso paso a paso."
                    ),
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "objetivo": {
                                "type": "string",
                                "description": "Descripción clara de la meta o tarea compleja a lograr.",
                            },
                            "pasos": {
                                "type": "array",
                                "description": "Lista ordenada de pasos con herramienta y parámetros a ejecutar.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "descripcion": {
                                            "type": "string",
                                            "description": "Explicación breve de lo que hace este paso.",
                                        },
                                        "herramienta": {
                                            "type": "string",
                                            "description": "Nombre de la herramienta a invocar (ej. 'leer_documento_completo', 'crear_documento_word', 'abrir_aplicacion').",
                                        },
                                        "parametros": {
                                            "type": "object",
                                            "description": "Diccionario de argumentos para la herramienta.",
                                        },
                                        "es_critico": {
                                            "type": "boolean",
                                            "description": "Si True y el paso falla, el plan se detiene.",
                                        },
                                    },
                                    "required": ["descripcion", "herramienta"],
                                },
                            },
                        },
                        "required": ["objetivo", "pasos"],
                    },
                },
            },
        ]

    async def _guard_command_execution(self, cmd: str) -> str | None:
        blocked, block_reason = is_hard_blocked_command(cmd)
        if blocked:
            return f"Comando bloqueado por seguridad del sistema ({block_reason})."
        dangerous, reason = is_dangerous_command(cmd)
        if dangerous:
            if self.confirmations is None:
                return f"Comando bloqueado por falta de confirmación humana ({reason})."
            approved, msg = await self.confirmations.request_confirmation(
                action_type="comando",
                summary=f"Ejecutar comando crítico ({reason})",
                details=cmd,
            )
            if not approved:
                return f"Acción cancelada por seguridad ({reason}): {msg}"
        return None

    async def execute_async(self, name: str, arguments: dict[str, Any]) -> str:
        if not self.is_tool_enabled(name):
            return f"La capacidad '{name}' está desactivada en la configuración del usuario."
        if is_remote_turn() and not self._is_remote_allowed(name):
            return "Esa herramienta no está permitida en una petición remota."

        if self.integrations is not None:
            try:
                integration_result = await self.integrations.try_execute(name, arguments)
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error despachando integración para '%s'", name)
                return f"Error ejecutando integración {name}: {exc}"
            if integration_result is not None:
                return integration_result

        if name == "ejecutar_comando":
            cmd = str(arguments.get("comando", ""))
            err = await self._guard_command_execution(cmd)
            if err:
                return err

        if name == "agendar_en_web":
            tarea = str(arguments.get("tarea", ""))
            if self.confirmations is not None:
                dangerous, reason = is_dangerous_web_task(tarea)
                if dangerous:
                    approved, msg = await self.confirmations.request_confirmation(
                        action_type="web",
                        summary=f"Acción web sensible ({reason})",
                        details=tarea,
                    )
                    if not approved:
                        return f"Acción web cancelada por seguridad ({reason}): {msg}"
            logger.info("Ejecutando herramienta web '%s' con args=%s", name, redact_args(arguments))
            try:
                return await run_web_task(
                    tarea=str(arguments.get("tarea", "")),
                    url_inicial=arguments.get("url_inicial"),
                    memory=self.memory,
                    ollama_base_url=self.ollama_base_url,
                    model=self.ollama_model,
                    runtime=self.model_runtime,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error ejecutando agendar_en_web")
                return f"Error en navegación web: {exc}"
        if name == "capturar_y_analizar_pantalla":
            logger.info("Ejecutando visión en tiempo real con args=%s", redact_args(arguments))
            try:
                return await capturar_y_analizar_pantalla(
                    pregunta=str(arguments.get("pregunta", "Describe qué ves en pantalla.")),
                    ollama_base_url=self.ollama_base_url,
                    vision_model=self.vision_model,
                    monitor_id=int(arguments.get("monitor_id", 1) or 1),
                    runtime=self.model_runtime,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error ejecutando capturar_y_analizar_pantalla")
                return f"Error analizando pantalla: {exc}"
        if name == "ejecutar_y_autocorregir":
            if self.architect is None:
                return "El cerebro Arquitecto Senior no está configurado para autocorrección."
            cmd_test = str(arguments.get("comando_prueba", ""))
            err = await self._guard_command_execution(cmd_test)
            if err:
                return err
            logger.info("Ejecutando bucle self-healing con args=%s", redact_args(arguments))
            try:
                return await auto_heal_command(
                    workspace_dir=self.workspace_dir,
                    ruta_relativa=str(arguments.get("ruta_relativa", "")),
                    comando_prueba=str(arguments.get("comando_prueba", "")),
                    architect=self.architect,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error ejecutando ejecutar_y_autocorregir")
                return f"Error en autocorrección: {exc}"
        if name == "ejecutar_plan_de_tareas":
            logger.info("Ejecutando plan de tareas complejas con args=%s", redact_args(arguments))
            async def _notificar(msg: str, idx: int, total: int) -> None:
                if self.publish_state:
                    try:
                        await self.publish_state("programando", msg)
                    except Exception as p_exc:
                        logger.warning("No se pudo publicar estado de tarea: %s", p_exc)
            try:
                return await self.planner.ejecutar_plan(
                    objetivo=str(arguments.get("objetivo", "Tarea multi-paso")),
                    pasos=list(arguments.get("pasos", [])),
                    notificador=_notificar,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("Error ejecutando ejecutar_plan_de_tareas")
                return f"Error ejecutando plan de tareas: {exc}"
        return await asyncio.to_thread(self.execute, name, arguments)

    def execute(self, name: str, arguments: dict[str, Any]) -> str:
        logger.info("Ejecutando herramienta '%s' con args=%s", name, redact_args(arguments))
        if not self.is_tool_enabled(name):
            return f"La capacidad '{name}' está desactivada en la configuración del usuario."
        try:
            if name in (
                "abrir_aplicacion",
                "navegar_web",
                "abrir_url",
                "navegar",
                "visitar_sitio",
                "abrir_navegador",
                "ir_a_sitio",
                "abrir_pagina",
            ):
                target = (
                    arguments.get("aplicacion")
                    or arguments.get("app")
                    or arguments.get("url")
                    or arguments.get("sitio")
                    or arguments.get("nombre")
                    or arguments.get("target")
                    or arguments.get("pagina")
                    or arguments.get("nombre_o_url")
                    or ""
                )
                navegador = str(arguments.get("navegador") or arguments.get("browser") or "").strip()
                return self._open_app(str(target), browser=navegador)
            if name == "buscar_en_web":
                return self._search_web(
                    str(arguments.get("consulta", "")),
                    str(arguments.get("sitio", "google")),
                )
            if name == "guardar_recuerdo":
                return self.memory.add_memory(
                    str(arguments.get("categoria", "general")),
                    str(arguments.get("contenido", "")),
                )
            if name == "actualizar_perfil":
                return self.memory.update_profile(
                    str(arguments.get("campo", "")),
                    str(arguments.get("valor", "")),
                )
            if name == "buscar_recuerdos":
                query = str(arguments.get("consulta", "")).strip()
                limit = max(1, min(20, int(arguments.get("limite", 10) or 10)))
                results = self.memory.search_memories(query, limit=limit)
                if not results:
                    return f"No encontré recuerdos relacionados con '{query}'."
                lines = [
                    f"#{record_id} [{category}] {content} ({created_at})"
                    for record_id, category, content, created_at in results
                ]
                return "Recuerdos encontrados:\n" + "\n".join(lines)
            if name == "olvidar_recuerdo":
                return self.memory.delete_memory(str(arguments.get("identificador", "")))
            if name == "exportar_memoria":
                rel = str(arguments.get("ruta_relativa", "")).strip()
                dest = (self.memory.memory_dir / Path(rel).name) if rel else None
                return self.memory.export_memory(dest)
            if name == "importar_memoria":
                raw_path = str(arguments.get("ruta_archivo", "")).strip()
                if not raw_path:
                    return "Debes indicar el archivo JSON de respaldo a importar."
                candidate = Path(raw_path)
                if not candidate.is_absolute():
                    candidate = self.memory.memory_dir / candidate.name
                return self.memory.import_memory(candidate)
            if name == "crear_recordatorio":
                msg = str(arguments.get("mensaje", "")).strip()
                try:
                    mins = float(arguments.get("minutos", 5))
                except (TypeError, ValueError):
                    mins = 5.0
                item = self.reminders.create_reminder(mensaje=msg, minutos=mins)
                return (
                    f"Recordatorio #{item['id']} programado para las {item['vence_en'][11:16]} "
                    f"(en {mins:g} min): {item['mensaje']}."
                )
            if name == "iniciar_pomodoro":
                try:
                    focus = int(arguments.get("minutos_enfoque", 25))
                except (TypeError, ValueError):
                    focus = 25
                try:
                    rest = int(arguments.get("minutos_descanso", 5))
                except (TypeError, ValueError):
                    rest = 5
                etiqueta = str(arguments.get("etiqueta", "")).strip()
                item = self.reminders.start_pomodoro(
                    minutos_enfoque=focus,
                    minutos_descanso=rest,
                    etiqueta=etiqueta,
                )
                return (
                    f"Pomodoro #{item['id']} iniciado: {focus} min de enfoque"
                    + (f" ({etiqueta})" if etiqueta else "")
                    + (f" y {rest} min de descanso automático." if rest > 0 else ".")
                    + f" Finaliza a las {item['vence_en'][11:16]}."
                )
            if name == "listar_recordatorios":
                pending = self.reminders.list_pending()
                if not pending:
                    return "No tienes recordatorios ni sesiones Pomodoro pendientes."
                lines = [
                    f"#{it['id']} [{it['tipo']}] {it['mensaje']} (vence {it['vence_en'][11:16]})"
                    for it in pending
                ]
                return "Recordatorios pendientes:\n" + "\n".join(lines)
            if name == "cancelar_recordatorio":
                raw = str(arguments.get("id_o_texto", "")).strip()
                if raw.lstrip("#").isdigit():
                    return self.reminders.cancel_reminder(reminder_id=int(raw.lstrip("#")))
                return self.reminders.cancel_reminder(query=raw)
            if name == "escribir_archivo":
                return self._write_file(
                    str(arguments.get("ruta_relativa", "")),
                    str(arguments.get("contenido", "")),
                )
            if name == "leer_archivo":
                return self._read_file(str(arguments.get("ruta_relativa", "")))
            if name == "ejecutar_comando":
                return self._run_command(str(arguments.get("comando", "")))
            if name == "estado_sistema_y_puertos":
                return inspect_system_and_ports()
            if name == "crear_documento_word":
                return crear_documento_word(
                    ruta_relativa=str(arguments.get("ruta_relativa", "documento.docx")),
                    titulo=str(arguments.get("titulo", "Documento")),
                    secciones=list(arguments.get("secciones", [])),
                    abrir_al_terminar=bool(arguments.get("abrir_al_terminar", True)),
                    workspace_dir=self.workspace_dir,
                )
            if name == "crear_hoja_calculo_excel":
                return crear_hoja_calculo_excel(
                    ruta_relativa=str(arguments.get("ruta_relativa", "hoja.xlsx")),
                    titulo_hoja=str(arguments.get("titulo_hoja", "Datos")),
                    columnas=list(arguments.get("columnas", [])),
                    filas=list(arguments.get("filas", [])),
                    abrir_al_terminar=bool(arguments.get("abrir_al_terminar", True)),
                    workspace_dir=self.workspace_dir,
                )
            if name == "leer_documento_completo":
                return leer_documento_completo(
                    ruta_relativa=str(arguments.get("ruta_relativa", "")),
                    workspace_dir=self.workspace_dir,
                )
            if name == "escribir_texto_en_aplicacion":
                return escribir_texto_en_aplicacion(
                    texto=str(arguments.get("texto", "")),
                    presionar_enter=bool(arguments.get("presionar_enter", False)),
                )
            if name == "enviar_atajo_teclado":
                return enviar_atajo_teclado(str(arguments.get("atajo", "")))
            if name == "hacer_clic_pantalla":
                x = arguments.get("x")
                y = arguments.get("y")
                return hacer_clic_pantalla(
                    x=int(x) if x is not None else None,
                    y=int(y) if y is not None else None,
                    tipo_clic=str(arguments.get("tipo_clic", "izquierdo")),
                    doble_clic=bool(arguments.get("doble_clic", False)),
                )
            if name == "enfocar_ventana":
                return enfocar_ventana(str(arguments.get("titulo_o_app", "")))
            if name == "listar_ventanas_abiertas":
                return listar_ventanas_abiertas()
            return f"Herramienta desconocida: {name}"
        except Exception as exc:  # noqa: BLE001
            logger.exception("Error ejecutando herramienta %s", name)
            return f"Error al ejecutar {name}: {exc}"

    def _open_app(self, target: str, browser: str = "") -> str:
        clean = target.strip()
        browser_clean = browser.strip().lower()

        parts = clean.split()
        if len(parts) >= 2 and parts[0].lower() in KNOWN_BROWSERS:
            browser_clean = parts[0].lower()
            clean = " ".join(parts[1:]).strip()

        if clean.lower() in SITE_URLS:
            clean = SITE_URLS[clean.lower()]

        if browser_clean and (clean.startswith(("http://", "https://")) or "." in clean):
            url_to_open = clean if clean.startswith(("http://", "https://")) else f"https://{clean}"
            candidates = APP_ALIASES.get(browser_clean, [browser_clean])
            for candidate in candidates:
                if Path(candidate).exists() or shutil.which(candidate):
                    try:
                        subprocess.Popen([candidate, url_to_open], shell=False, creationflags=NO_WINDOW)
                        return f"Abriendo {url_to_open} en {browser_clean.capitalize()}."
                    except Exception as b_exc:
                        logger.warning("Fallo al abrir con %s: %s", candidate, b_exc)

        if not clean and browser_clean:
            clean = browser_clean

        if not clean or clean.lower() in ("navegador", "browser"):
            for b_alias in resolve_browser_order(self.preferred_browser):
                for candidate in APP_ALIASES.get(b_alias, [b_alias]):
                    if Path(candidate).exists() or shutil.which(candidate):
                        subprocess.Popen([candidate], shell=False, creationflags=NO_WINDOW)
                        return f"Abriendo navegador {b_alias.capitalize()}."
            return "No se encontró ningún navegador instalado."

        if clean.startswith(("http://", "https://")):
            self._launch_url(clean)
            return f"Abriendo URL en el navegador: {clean}"

        if "/" not in clean and "\\" not in clean and "." in clean and not clean.lower().endswith(".exe"):
            url = f"https://{clean}"
            self._launch_url(url)
            return f"Abriendo sitio web en el navegador: {url}"

        key = clean.lower()
        candidates = APP_ALIASES.get(key, [clean])
        for candidate in candidates:
            if candidate.endswith(":"):
                try:
                    os.startfile(candidate)
                    return f"Abriendo aplicación: {clean}"
                except OSError:
                    continue
            resolved = shutil.which(candidate)
            if resolved:
                subprocess.Popen([resolved], shell=False, creationflags=NO_WINDOW)
                return f"Aplicación abierta correctamente: {clean}"
            if Path(candidate).exists():
                subprocess.Popen([candidate], shell=False, creationflags=NO_WINDOW)
                return f"Aplicación abierta correctamente: {clean}"

        # Índice cacheado de Menú Inicio de Windows (adaptable a cualquier software instalado)
        for app_name, lnk_path in discover_start_menu_apps().items():
            if key in app_name:
                os.startfile(str(lnk_path))
                return f"Aplicación abierta desde Menú Inicio: {lnk_path.stem}"

        # Último intento vía shell Start-Process en Windows
        proc = subprocess.run(
            ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoProfile", "-NonInteractive", "-Command", f"Start-Process '{clean}'"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=NO_WINDOW,
        )
        if proc.returncode == 0:
            return f"Aplicación iniciada: {clean}"
        return f"No se pudo abrir '{clean}': {proc.stderr.strip() or 'no encontrada'}"

    def _launch_url(self, url: str) -> None:
        """Abre una URL respetando el navegador preferido o el predeterminado de Windows."""
        for b_alias in resolve_browser_order(self.preferred_browser):
            for candidate in APP_ALIASES.get(b_alias, []):
                if Path(candidate).exists() or shutil.which(candidate):
                    try:
                        subprocess.Popen([candidate, url], shell=False, creationflags=NO_WINDOW)
                        return
                    except Exception:
                        pass

        import webbrowser
        try:
            if webbrowser.open(url):
                return
        except Exception:
            pass

        try:
            os.startfile(url)
            return
        except Exception as exc:
            logger.warning("Fallo al abrir URL %s: %s", url, exc)

    def _search_web(self, query: str, site: str) -> str:
        clean_q = query.strip()
        if not clean_q:
            return "No se indicó qué buscar."

        encoded = quote_plus(clean_q)
        if "youtube" in site.lower():
            url = f"https://www.youtube.com/results?search_query={encoded}"
            self._launch_url(url)
            return f"Abriendo búsqueda en YouTube para: {clean_q}"

        url = f"https://www.google.com/search?q={encoded}"
        self._launch_url(url)
        return f"Abriendo búsqueda en Google para: {clean_q}"

    def _write_file(self, relative_path: str, content: str) -> str:
        rel = relative_path.strip().lstrip("/\\")
        if not rel:
            return "Ruta de archivo vacía."

        target = (self.workspace_dir / rel).resolve()
        if not target.is_relative_to(self.workspace_dir.resolve()):
            return "Acceso denegado: la ruta debe permanecer dentro del workspace de proyectos."

        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        return f"Archivo guardado en: {target}"

    def _read_file(self, relative_path: str) -> str:
        rel = relative_path.strip().lstrip("/\\")
        if not rel:
            return "Ruta de archivo vacía."
        target = (self.workspace_dir / rel).resolve()
        if not target.is_relative_to(self.workspace_dir.resolve()):
            return "Acceso denegado: la ruta debe permanecer dentro del workspace de proyectos."
        if not target.exists():
            return f"No existe el archivo: {relative_path}"
        return target.read_text(encoding="utf-8", errors="replace")[:8000]

    def _run_command(self, command: str) -> str:
        cmd = command.strip()
        if not cmd:
            return "Comando vacío."

        proc = subprocess.run(
            [
                "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                cmd,
            ],
            cwd=str(self.workspace_dir),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            creationflags=NO_WINDOW,
        )
        out = proc.stdout.strip()
        err = proc.stderr.strip()
        return (
            f"Código de salida: {proc.returncode}\n"
            f"Salida: {out or '(vacía)'}\n"
            f"Errores: {err or '(ninguno)'}"
        )
