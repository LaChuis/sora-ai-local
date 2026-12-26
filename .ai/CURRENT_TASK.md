# Tarea activa

- **ID Jira:** KAN-3, proporcionado por el usuario.
- **Título:** Enrutador de modelos: local ligero vs. razonamiento o nube.
- **Estado:** Implementación integrada; suite completa del backend aprobada (125 tests).
- **Rama:** maxDev.

## Objetivo y alcance

Separar Fast Local y Reasoning; ofrecer 100% Local, Híbrido Inteligente y Nube; mantener Nivel 1 ligero; habilitar proveedores externos con respaldo; coordinar descargas locales secuenciales; actualizar Ajustes & Logs.

El plan, la implementación, sus límites y la validación están en TASK.md. Se añadieron backend/brain/model_runtime.py y backend/brain/model_providers.py; se integró el enrutamiento en settings, router, cliente rápido, arquitecto, herramientas locales, servidor HTTP, main y UI.

Validación: `.venv/Scripts/python.exe -m unittest discover -s backend/tests -v` pasó 125 tests; node --check y git diff --check correctos. Se añadieron checks de migración, fallback, descarga secuencial, visión y Gaming. Las llamadas a proveedores reales y el comportamiento con Ollama/VRAM reales no se simularon. Fast Local se estima con metadata y 84% de VRAM total detectada, no VRAM libre en tiempo real.

## Estado de fuentes

Jira confirmó KAN-3 En curso. capture_status informó que MidBrain está configurado; memory_search de KAN-3 falló con HTTP 502. La carpeta .ia/ no existe; el estado operativo está en .ai/. Se preservaron cambios ajenos, no se leyó backend/memory/local_accounts.json y no se hizo commit.
