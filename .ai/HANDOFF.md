# Handoff — punto exacto

## Estado de KAN-3

- Fecha: 2026-12-24; cliente Codex.
- Estado: implementación integrada; suite completa de backend aprobada con 125 tests.
- Rama maxDev, alineada con origin/maxDev al inicio.
- Revisados AGENTS.md, Git, arquitectura, graphify-out, configuración, router, orquestador, cliente arquitecto, gestor VRAM y UI Ajustes & Logs.
- Jira confirmó KAN-3 En curso. capture_status configurado; recall de KAN-3 falló con HTTP 502.
- Hallazgo: router y cliente rápido hacen llamadas locales separadas; el arranque precarga Fast; el cliente arquitecto cubre Ollama/API compatible con OpenAI/OpenCode; la descarga existente no confirma salida de /api/ps.
- Implementación: perfiles Fast Local/Reasoning/respaldo; modos Local/Híbrido/Nube; adaptadores OpenAI, Anthropic, Gemini y OpenRouter; fallback con cooldown; coordinador de descarga local que espera confirmación de /api/ps; UI de rutas y credenciales DPAPI; integración con Gaming y consumidores locales.
- Verificación: `.venv/Scripts/python.exe -m unittest discover -s backend/tests -v` terminó con 125 tests OK; `node --check` de control.js/main.js y `git diff --check` correctos.
- Cobertura añadida para migración de schema 4, perfil local con GPU grande, fallback tras fallo no reintentable, descarga secuencial, leases de visión, delegación de Gaming y cierre del coordinador.
- Las llamadas a proveedores reales y el uso de VRAM/Ollama reales no se verificaron; el tamaño Fast Local sigue siendo una estimación basada en metadata y VRAM total detectada.
- El perfil rápido estima cabida con el tamaño reportado por Ollama y un máximo de 84% de VRAM total detectada; no mide VRAM libre ni uso real durante inferencia.
- No se modificó backend/memory/local_accounts.json ni se creó commit.

## Git al inicio

maxDev estaba alineada con origin/maxDev. KAN-1 aparece en el historial y su código no tenía cambios pendientes.

Cambios preexistentes preservados: .gitignore modificado; ARQUITECTURA.md eliminado; backend/memory/local_accounts.json modificado; docs/opencode/fase_0.md y fase_1.md eliminados; sin seguimiento .ai/, .codex/, .mcp.json, audit/reports/fase3/, opencode.json y package-lock.json. No abrir ni copiar backend/memory/local_accounts.json. KAN-3 agrega sus cambios de backend, UI, tests y TASK.md al mismo árbol sin revertir lo anterior.

## Historial KAN-1

El handoff previo reportaba 27 pruebas del módulo hardware_profiler aprobadas, 3 fallos preexistentes en la suite completa y mediciones de CPU debajo de 0.5% con el modelo qwen2.5:3b y en reposo. No se repitieron en esta tarea.
