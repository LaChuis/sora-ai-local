# Plan de implementación — KAN-3

**Tarea:** Enrutador de modelos: local ligero vs. razonamiento o nube
**Fecha:** 2026-12-24
**Estado:** Implementación integrada; validación completa aprobada
**Rama:** maxDev

## Objetivo

Separar el perfil rápido del perfil de razonamiento, mantener la charla cotidiana en el modelo ligero, permitir elegir 100% Local, Híbrido Inteligente o Nube y cambiar una sola vez al respaldo configurado si el proveedor principal falla o agota cuota.

## Hallazgos de la base actual

- Ajustes & Logs vive en frontend-pet/control.html y control.js; actualmente expone modelo de chat y modelo de tareas. Guardar persiste sora_settings.json y avisa que se requiere reinicio.
- core/settings.py mantiene schema_version 3 y campos heredados router_model, model, heavy_model y architect.local_model. config.py crea OllamaConfig y ArchitectConfig al iniciar.
- main.py construye SemanticRouter, OllamaClient y ArchitectBrain. El arranque invoca fast_brain.health_check(), que precarga el modelo rápido.
- orchestrator.py enruta Nivel 1 a fast_brain y Nivel 3 a ArchitectBrain. semantic_router.py llama Ollama directamente y retiene su propio keep_alive.
- vram_manager.py descarga con keep_alive: 0, pero no espera a que /api/ps confirme descarga ni coordina solicitudes concurrentes; unload_all_models se usa en Gaming.
- Existen otros consumidores directos de /api/chat: visión, salas, evolución, exportador de persona y rutas HTTP. Fase 1 definirá cuáles compiten por la VRAM del turno.
- ArchitectBrain admite Ollama, endpoint compatible con OpenAI y OpenCode CLI. SecretStore ya ofrece DPAPI para credenciales.

## Semántica prevista

- **100% Local:** router, charla y razonamiento usan Ollama. Nivel 1 siempre usa Fast Local. Nivel 3 usa Reasoning local si está configurado; si no, usa Fast Local con aviso de capacidad degradada. El respaldo queda dentro de local.
- **Híbrido Inteligente:** router y charla cotidiana se quedan en Fast Local. Solo Nivel 3/escalados usan Reasoning configurado (local grande o proveedor externo). El respaldo puede cruzar local/nube solo cuando el usuario lo configure.
- **Nube:** clasificación generativa y respuestas usan proveedor externo y su respaldo externo. No degrada a local silenciosamente; local requiere configuración explícita de respaldo.
- Las llamadas auxiliares conservan responsabilidad actual; toda llamada local concurrente que comparta Ollama debe coordinar uso de modelos.

## Alcance y decisiones de diseño

- Perfiles Fast Local (3B–8B, Q4_K_M, debe caber entero en VRAM) y Reasoning (local recomendado con 12+ GB VRAM, o proveedor externo). Validar metadatos disponibles; no inferir cuantización solo por el nombre ni descargar modelos automáticamente.
- Proveedores mediante adaptadores explícitos: Ollama, OpenAI, Anthropic, Gemini y OpenRouter. sora_settings.json solo contiene preferencias/modelos no sensibles; credenciales de UI se guardan cifradas en SecretStore/DPAPI.
- El fallback se limita a un intento por turno, conserva la decisión efectiva durante el turno y no registra claves, texto completo ni URL con secreto. Clasificar timeout/conexión, 429/cuota, 5xx y errores de configuración.
- Coordinador asíncrono por base_url: espera fin de inferencia activa, solicita keep_alive: 0, confirma ausencia del anterior en /api/ps con polling acotado y luego carga el siguiente. Si no confirma descarga, no inicia carga simultánea.
- Mantener herramientas, contexto, streaming, visión y Gaming. El Reasoning no se precarga ni se comprueba con una inferencia al iniciar.

## Plan por fases

### 1. Inventario y contratos
Trazar Nivel 1/2/3, escalados y todos los consumidores directos de Ollama; definir proveedores, modos, errores y fallback; revisar la ruta de persistencia UI→Electron/backend sin abrir credenciales locales.

### 2. Settings y migración
Extender defaults/migración desde schema 3; separar fast, reasoning y fallback sin perder modelos de visión ni preferencias existentes; conservar variables de entorno compatibles; recomendar modelos acordes a hardware y VRAM.

### 3. Enrutamiento
Mantener Nivel 1 en Fast Local en Local/Híbrido; seleccionar Reasoning únicamente para Nivel 3/escalado. En Nube enrutar clasificación generativa y respuesta a nube, conservando atajos deterministas. Preservar dominios de tools y política de turnos remotos.

### 4. Proveedores y resiliencia
Introducir contrato común y adaptadores para los proveedores previstos. Añadir timeouts, clasificación de errores, fallback único y pausa/circuit breaker breve; logs sanitizados con proveedor/ruta/motivo/resultado.

### 5. Ciclo de vida local
Añadir exclusión mutua y confirmación de descarga antes de cambiar modelo. Integrar Fast, Reasoning y llamadas concurrentes identificadas; coordinar con Gaming; cancelar limpiamente ante error o cierre.

### 6. Ajustes & Logs
Añadir selector de modo, Fast Local, Reasoning, respaldo, avisos de VRAM/cuantización y configuración de proveedor. Enmascarar claves y guardarlas cifradas. Mantener el requisito de reinicio existente o implementar una recarga segura; reflejar en logs ruta y proveedor efectivos.

### 7. Validación
Validación completada: suite completa de backend con 125 tests aprobados; AST correcto en los módulos Python modificados, sintaxis de control.js y main.js correcta y git diff --check correcto. Los tests cubren migración/settings, herramientas, fallback, coordinación secuencial, visión, Gaming, telemetría, ciclo de vida y WebSocket. Las llamadas a proveedores reales y el comportamiento con Ollama/VRAM reales no se simularon en esta suite.

## Implementación integrada

- Schema 4 separa Fast Local, proveedor/modelo de razonamiento y respaldo; la migración conserva el endpoint externo heredado y usa razonamiento local por defecto solo con 12+ GB detectados.
- El backend enruta clasificación y charla ligera a Fast Local en Local/Híbrido, evita precargar Reasoning y permite Nube sin cargar Ollama al iniciar.
- Adaptadores para OpenAI, Anthropic, Gemini y OpenRouter normalizan texto y tools; credenciales de la UI se guardan en SecretStore/DPAPI y las rutas nunca las devuelven.
- El runtime serializa llamadas locales, solicita keep_alive: 0 y espera que /api/ps confirme la descarga antes de cambiar; Gaming usa el mismo coordinador.
- Los consumidores locales de evolución, exportación de persona, API HTTP, servidor API independiente y Modo Sala aceptan el coordinador de modelos.
- Ajustes & Logs expone modo, perfiles, proveedor, respaldo y almacenamiento de clave. Requiere reiniciar el motor.
- El selector Fast Local calcula compatibilidad estimada con parámetros, Q4_K_M y tamaño hasta el 84% de la VRAM total detectada. No conoce VRAM libre en tiempo real ni garantiza el uso efectivo durante inferencia.
- Se corrigieron los tags recomendados de visión a `qwen2.5vl` y el mínimo de `num_ctx` a 6144 para defaults/migraciones, conservando el contrato previo de herramientas.
- El cliente rápido registra pasos, conteo de tokens y tiempo/nombre de tools en la telemetría local sin almacenar prompts ni resultados.

## Resultado de validación

- Python AST: 19 archivos parseados correctamente.
- JavaScript: `node --check frontend-pet/control.js` y `node --check frontend-pet/main.js` correctos.
- `git diff --check`: correcto; Git solo avisó que normalizará finales de línea de TASK.md y del archivo sensible preexistente `backend/memory/local_accounts.json`.
- Se añadieron pruebas para schema 4, fallback, descarga secuencial, visión, Gaming y cierre; no se leyeron los datos de `backend/memory/local_accounts.json` ni se creó commit.

## Criterios de terminado

Los criterios de enrutamiento, perfiles, respaldo, UI y compatibilidad están integrados y cubiertos por validación de ejecución del backend.

- [x] Ajustes & Logs permite elegir y persistir los tres modos.
- [x] Fast Local se configura y muestra estimación/recomendación para 3B–8B, Q4_K_M y VRAM detectada.
- [x] Los turnos simples de Local/Híbrido usan Fast Local; Reasoning no se precarga al iniciar.
- [x] Nivel 3 usa Reasoning local configurado o proveedor externo configurado.
- [x] Cambio local confirma descarga antes de iniciar la siguiente inferencia.
- [x] Fallo/cuota del principal activa una vez el respaldo configurado, sin incluir credenciales en logs.
- [x] El modo y los perfiles configurados se reflejan en Ajustes & Logs; el arranque registra la ruta configurada.
- [x] Settings previos, herramientas, visión, Gaming y cierre conservan compatibilidad en ejecución.

## Restricciones y riesgos

Local no sale a la nube ante fallos; Nube no degrada local silenciosamente. Solo configuración explícita permite cruzar esos límites. Ollama puede tardar en actualizar /api/ps, por lo que descarga y polling necesitan timeout y error visible. No tocar datos sensibles ni hacer commit sin confirmación. Los cambios preexistentes de Git se preservan.

## Contexto operativo

KAN-3 y criterios fueron entregados por el usuario. Jira confirmó que KAN-3 sigue En curso. memory_search de MidBrain falló con HTTP 502; Git y el issue actual son fuentes de verdad. Existe .ai/, no .ia/.
