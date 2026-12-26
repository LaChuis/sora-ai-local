# Estado del proyecto — Sora AI Local

## Fuentes

- Rama: maxDev.
- Arquitectura: docs/ARQUITECTURE.md.
- Tarea activa: TASK.md y .ai/CURRENT_TASK.md.
- Handoff: .ai/HANDOFF.md.
- Protocolo: AGENTS.md.

## Git observado al iniciar KAN-3 (2026-12-24)

maxDev estaba alineada con origin/maxDev. KAN-1 está en el historial y su implementación no tenía cambios de código pendientes.

Cambios preexistentes ajenos a KAN-3: .gitignore modificado, ARQUITECTURA.md eliminado, backend/memory/local_accounts.json modificado, docs/opencode/fase_0.md y fase_1.md eliminados, y sin seguimiento .ai/, .codex/, .mcp.json, audit/reports/fase3/, opencode.json y package-lock.json. No abrir ni copiar local_accounts.json.

## Trabajo actual

KAN-3 está implementada en código y documentada en TASK.md. La capa nueva incluye backend/brain/model_runtime.py y backend/brain/model_providers.py; los perfiles, el enrutamiento, fallback, coordinación de VRAM, endpoints protegidos y UI están integrados en backend y frontend-pet. La suite completa del backend pasó 125 tests; node --check para control.js/main.js y git diff --check también pasaron.

Límite del perfil Fast Local: se estima con parámetros, Q4_K_M y tamaño del modelo frente a 84% de VRAM total detectada; el sistema no mide VRAM libre ni garantiza consumo real durante inferencia. La suite no verifica proveedores reales ni consumo real de Ollama/VRAM.

## Reglas

1. Git manda sobre memoria y handoffs; verificar rama/estado antes de concluir.
2. .ai/ es estado operativo breve; docs/ es fuente documental.
3. Preservar cambios ajenos y archivos sensibles.
4. No hacer commit sin confirmación.
