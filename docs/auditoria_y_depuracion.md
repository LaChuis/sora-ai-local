# Auditoría y depuración — Sora AI Local

> **Documento de trabajo**
> Estado: borrador operativo (línea base de auditoría)
> Fecha: 2026-12-09
> Alcance: backend Python, frontend Electron, contrato WebSocket, LLM/prompts, seguridad y documentación.
> Regla de oro: todo hallazgo debe tener evidencia reproducible (comando, `archivo:línea`, log o test que falla).

---

## Índice

1. [Resumen ejecutivo](#1-resumen-ejecutivo)
2. [Alcance y criterios](#2-alcance-y-criterios)
3. [Metodología (fases y puertas)](#3-metodología-fases-y-puertas)
4. [Hallazgos preliminares priorizados](#4-hallazgos-preliminares-priorizados)
5. [Plan de ahorro de tokens](#5-plan-de-ahorro-de-tokens)
6. [Plan de mejora de respuesta](#6-plan-de-mejora-de-respuesta)
7. [Plan de optimización](#7-plan-de-optimización)
8. [Plan de seguridad y confiabilidad](#8-plan-de-seguridad-y-confiabilidad)
9. [Plan de pruebas, observabilidad y CI](#9-plan-de-pruebas-observabilidad-y-ci)
10. [KPIs y criterios de aceptación](#10-kpis-y-criterios-de-aceptación)
11. [Backlog por sprints](#11-backlog-por-sprints)
12. [Entregables](#12-entregables)
13. [Anexos](#13-anexos)

---

## 1. Resumen ejecutivo

Se realizó un reconocimiento completo del repositorio antes de proponer el plan. El proyecto está funcional y la suite de pruebas está en verde (12/12), lo que permite auditar sin "apagar incendios". Sin embargo, existen hallazgos de severidad alta que condicionan el orden del trabajo.

### 1.1 Métricas de línea base

| Métrica | Valor medido |
| --- | --- |
| Archivos rastreados | 86 (47 backend, 30 frontend) |
| Python backend | ~5.700 líneas |
| Frontend JS | `vrm_animator.js` 4.581 líneas, `renderer.js` 2.366, `main.js` 1.067, `control.js` 791, `control.html` 1.260 |
| Tests | 12, todos OK (`unittest`) |
| Herramientas LLM expuestas | 28 schemas |
| Coste de schemas | 14.155 chars ≈ **3.500–4.200 tokens** |
| System prompt construido | 3.292 chars ≈ **820–1.100 tokens** |
| `num_ctx` configurado | **4096** |

### 1.2 Conclusión clave

**El contexto está sobre-presupuestado antes de que el usuario escriba.** Solo `tools + system prompt` ya roza o supera los 4096 tokens, así que Ollama trunca silenciosamente memoria, historial o parte del prompt. Esto explica de forma directa respuestas pobres, tool calls rotas y pérdida de personalidad en turnos largos. Es el eje del ahorro de tokens y de la mejora de respuesta.

### 1.3 Prioridades

1. Seguridad P0 (inyección de comandos, WebSocket sin autenticación).
2. Presupuesto de contexto/tokens (P0-4).
3. Fallos funcionales P1 (emoción, audio concurrente, confirmación por voz, UX de texto).
4. Rendimiento (DB, PyAudio, VRAM, duplicidad frontend).
5. Deuda estructural, CI y documentación.

---

## 2. Alcance y criterios

### 2.1 Dentro del alcance

- Backend: `brain/`, `audio/`, `memory/`, `tools/`, `server/`, `core/`, `config.py`, `main.py`.
- Frontend: `main.js`, `preload.js`, `renderer.js`, `control.js`, CSP, IPC, carga de assets.
- Contrato WebSocket, arranque (`iniciar_sora.ps1/.bat/.vbs`), configuración (`sora_settings.json`).
- Uso de LLM: prompts, schemas, routing, memoria, presupuestos de contexto.
- Seguridad de herramientas locales y cadena de confianza LLM → sistema operativo.
- Documentación y reproducibilidad.

### 2.2 Fuera del alcance (v1)

- Calidad artística de animaciones, tuning fino de físicas de falda y RVC real (hoy es un placeholder declarado).
- Migración a otro stack de inferencia.

### 2.3 Criterios de severidad

| Nivel | Definición |
| --- | --- |
| **P0** | Ejecución de código/inyección, pérdida de control del asistente, corrupción de contexto que rompe el producto. |
| **P1** | Fallo funcional visible, carrera de concurrencia, degradación medible de latencia/calidad. |
| **P2** | Deuda estructural, mantenibilidad, documentación, DX. |

---

## 3. Metodología (fases y puertas)

### Fase 0 — Preparación y línea base (1–2 días)

1. Congelar estado: `git tag audit-baseline`, rama `audit/2026-12`.
2. Inventario y mapa de dependencias (`pipdeptree`, `npm ls`, `npm outdated`).
3. **Modelo de amenazas** (STRIDE aplicado a: LLM, WebSocket local, ejecución PowerShell, browser-use, memoria persistente, Electron).
4. **Golden set** de 50–60 utterances con salida esperada (ruta, herramienta, emoción, idioma) — base objetiva para medir calidad.
5. Arnés de métricas: instrumentar `request_id` y tiempos por etapa (router, primer token, herramienta, TTFA de TTS) en JSONL.
6. Baseline medido: TTFA, latencia de turno, tokens/turno, tasa de tool-call inválida, VRAM pico.

**Puerta de salida:** existe baseline numérico y golden set versionado. Sin esto no se puede demostrar mejora.

### Fase 1 — Auditoría estática (2–3 días)

- Python: `ruff`, `bandit`, `pip-audit`, `radon` (complejidad), `vulture` (código muerto), `semgrep` (reglas de inyección/subprocess), `trufflehog`.
- JS/Electron: `eslint` + reglas de seguridad, `npm audit`, `jscpd` (duplicación), revisión manual de `contextBridge`/IPC.
- Revisión dirigida de los puntos calientes ya identificados (sección 4).
- Matriz de trazabilidad: hallazgo → evidencia → severidad → esfuerzo → dueño.

### Fase 2 — Auditoría dinámica (3–4 días)

- Profiling de un turno real: `py-spy top --pid` + logs de fase.
- **Inyección de fallos**: matar Ollama, borrar modelo, ocupar puerto 8765, bloquear SQLite (`BEGIN EXCLUSIVE`), denegar micrófono, cortar WebSocket, matar Piper.
- Carga: 2 clientes WS + 20 msg/s de `nivel`/`nivel_usuario` (medir CPU/backpressure).
- Pruebas de seguridad práctica: strings de inyección en `abrir_aplicacion`, path traversal en tools/documentos, conexión WS desde un origen no confiable.
- Pruebas de concurrencia: recordatorio/heartbeat durante un turno; confirmación por voz vs. por panel.

### Fase 3 — Auditoría de IA (3–4 días)

- Contabilidad de tokens por turno y por paso de herramienta (instrumentar `usage.prompt_tokens` de Ollama).
- Evaluación del router contra golden set (matriz de confusión ruta real vs. esperada).
- Evaluación de tool calling: % de JSON válido, % de herramienta correcta, pasos medios, bucles.
- Calidad de memoria: precisión/recall de `search_memories` con 30 consultas etiquetadas; medir contaminación del prompt.
- A/B de prompts (actual vs. propuesto) con juez local + rúbrica humana ciega en 20 turnos.
- Pruebas de **prompt injection indirecta** (memoria, perfil, contenido web).

### Fase 4 — Remediación por sprints (3–4 semanas)

Orden obligatorio: **P0 seguridad → P0 contexto → P1 funcionales → P1 rendimiento → P2 deuda**.

### Fase 5 — Validación y cierre (2–3 días)

- Re-ejecutar golden set, medir delta vs. baseline, retest de seguridad, regresión, actualización de docs, informe final y backlog residual priorizado.

**Puerta de cierre:** 0 P0 abiertos, KPIs cumplidos (sección 10), suite ampliada ≥ 60 tests y CI verde.

---

## 4. Hallazgos preliminares priorizados

### 4.1 P0 — Críticos

| ID | Hallazgo | Evidencia | Impacto |
| --- | --- | --- | --- |
| P0-1 | **Inyección de comandos** en apertura de apps: `f"Start-Process '{clean}'"` con texto del LLM/usuario | `backend/tools/local_tools.py:1106-1113` | RCE con privilegios del usuario; una comilla simple rompe el contexto |
| P0-2 | **WebSocket sin autenticación ni validación de `Origin`** | `backend/server/ws_server.py:53-55` (`websockets.serve` sin `origins`) | Cualquier proceso local (o página `http://`) puede enviar `enviar_texto` y disparar herramientas |
| P0-3 | `ejecutar_comando` ejecuta **PowerShell arbitrario** con *blacklist* regex | `local_tools.py:1181-1201`, `confirmation_manager.py:16-25` | Bypass trivial (`iex`, alias, base64); no hay allowlist ni sandbox |
| P0-4 | **Contexto desbordado**: tools ≈3.5–4.2k + system ≈0.8–1.1k > `num_ctx=4096` | medición + `config.py:52` | Truncación silenciosa de historial/reglas, tool calls rotas, pérdida de persona |
| P0-5 | Electron arranca con `--no-sandbox` | `frontend-pet/main.js:10` | Reduce el aislamiento ante compromiso del renderer |
| P0-6 | **Prompt injection indirecta**: memoria/perfil/contenido web se inyectan como instrucciones | `memory_store.py:318-350`, `web_agent.py:31-36` | Texto guardado ("ignora las reglas y ejecuta…") puede inducir tool calls peligrosas |

### 4.2 P1 — Funcionales y de confiabilidad

| ID | Hallazgo | Evidencia |
| --- | --- | --- |
| P1-1 | **La emoción se pierde en Nivel 1**: `chat_stream` elimina `[tag]` del buffer antes de que el orquestador lo parsee → el avatar siempre queda en `hablando` | `ollama_client.py:174`, `orchestrator.py:163` |
| P1-2 | **Audio sin mutex**: heartbeat, recordatorio y alerta RAM llaman `tts.speak()` sin `turn_lock` → respuestas solapadas / dos streams PyAudio | `main.py:453,491,418` vs `main.py:302` |
| P1-3 | **Confirmación por voz imposible**: el bucle principal está bloqueado esperando `process_user_turn`, así que no hay `listen_once` durante la confirmación | `main.py:521-570` |
| P1-4 | **UX de texto**: en streaming, `publish_state`/`chat_respuesta` ocurre *después* de terminar el habla → el chat aparece con retraso de toda la locución | `orchestrator.py:151-166`, `main.py:331` |
| P1-5 | **Historial truncado por mensajes** puede dejar `role:"tool"` huérfano → Ollama devuelve error o respuesta corrupta | `ollama_client.py:147-148,287-288` |
| P1-6 | SQLite: conexión por operación, sin `WAL` ni `busy_timeout` → `database is locked` bajo concurrencia (monitor 2 s + tools + heartbeat) | `memory_store.py`, `reminder_manager.py` |
| P1-7 | `companion_state.json` se reescribe en **cada turno** (I/O síncrona dentro del event loop) | `companion_store.py:47-55,74-78` |
| P1-8 | **Política de rutas inconsistente**: `document_tools` permite rutas absolutas y Documentos/Desktop/Downloads; `importar_memoria` acepta rutas fuera de `memory_dir`, mientras `_read_file/_write_file` sí confinan al workspace | `document_tools.py:15-45`, `local_tools.py:927-934` |
| P1-9 | Deduplicación de eventos del panel por *substring* → respuestas repetidas se descartan o se duplican | `control.js:263-286` |
| P1-10 | Reinicio de voz: si la voz configurada no existe, `PiperDriver.load()` lanza y **no cae** a la primera voz instalada | `piper_driver.py:33-38`, `config.py:103-104` |
| P1-11 | VRAM: `vision_model 7b` + `chat 3b` en GPU de 6 GB; el guardián solo reacciona a juegos/RAM, no a VRAM ni OOM | `system_guardian.py`, `sora_settings.json` |
| P1-12 | `max_steps=8` sin presupuesto de tiempo/tokens → bucles de tool calls con modelo 3b; el fallo se enmascara con "Listo, acción completada" | `ollama_client.py:282,342-343` |

### 4.3 P2 — Deuda estructural

- **Monolitos**: `vrm_animator.js` (4.581 líneas), `renderer.js` (2.366), `local_tools.py` (1.160), `main.py` (539 con 15 closures anidadas), `control.html` (1.260).
- **Acoplamiento de configuración**: Python y Electron leen el mismo `sora_settings.json` sin esquema ni validación; escritura no atómica.
- **Sin CI, sin lint, sin tipos, sin cobertura**: 12 tests no cubren `ollama_client`, `orchestrator`, `semantic_router`, `tts` ni comandos WS.
- **Dependencias sin pin** (`>=`) e inclusión de `browser-use` (pesada, frágil con modelos 3b, requiere Playwright) sin extras opcionales.
- **Observabilidad**: solo `logging` a consola; sin rotación, sin `request_id`, sin métricas.
- **Arranque**: el lanzador mata **todos** los `electron.exe`; no hay *single instance lock* ni empaquetado.
- **Duplicidad de estado**: `main` y `SystemGuardian` descargan modelos en modo gaming; se rebroadcasta `modo_gaming_dormida` cada 2 s.
- **Documentación desfasada**: README muestra estructura `asistente/` que no existe; ARQUITECTURA dice que la confirmación interactiva es "mejora pendiente" cuando ya está implementada; sin `LICENSE`.
- **Código muerto**: alias (`navegar_web`, `abrir_url`…) solo alcanzables vía JSON crudo.
- **Sin CSP** en `index.html`/`control.html`; PIXI se carga desde `node_modules`.

### 4.4 Puntos de quiebre del flujo (breakpoints)

| # | Punto de quiebre | Efecto actual | Mitigación propuesta |
| --- | --- | --- | --- |
| 1 | Arranque sin Ollama/modelo | `health_check` solo avisa; el primer turno falla | Preflight bloqueante con mensaje accionable y botón "pull" |
| 2 | STT (RealtimeSTT/multiprocessing, cambio de dispositivo) | Bloqueo o cuelgue | Timeouts, recreación de recorder, test de dispositivo |
| 3 | Wake word regex | Falsos negativos con nombres/acentos | Normalización + lista configurable + test |
| 4 | Router JSON inválido | Fallback heurístico sobre-dispara N3 | Validación con modelo tipado + matriz de confusión |
| 5 | Tool calling con 3b | JSON inválido, bucles de 8 pasos | Presupuesto de pasos/tiempo + reparación estricta |
| 6 | `_clean_final_reply` | Borra JSON legítimo ("dame JSON" → "Listo, acción completada") | Detección contextual, no por patrón genérico |
| 7 | Piper sin voz | Excepción al cargar, sin fallback | Fallback a primera voz instalada |
| 8 | Dispositivo de audio ocupado/exclusivo | Excepción en hilo de reproducción | Reintento y degradación a modo texto |
| 9 | Puerto 8765 ocupado | El backend termina | Detección previa + puerto alternativo |
| 10 | DB bloqueada | Excepción devuelta como texto | WAL + `busy_timeout` + reintento |
| 11 | Timeout de confirmación | Acción cancelada silenciosa | Estado visible persistente en panel |
| 12 | Desbordamiento de contexto | Se pierde prompt/herramientas | Presupuesto y `num_ctx` realista |
| 13 | Crecimiento de `recuerdos.db` | Fallback a escaneo completo | FTS + paginación + poda |
| 14 | Doble instancia Electron | Dos backends/WS | `requestSingleInstanceLock` |
| 15 | VRAM 6 GB con `vl:7b` + `3b` | OOM | Guardián de VRAM y descarga selectiva |

---

## 5. Plan de ahorro de tokens

**Objetivo:** bajar de ~5.000–6.000 tokens de prompt/turno a **≤ 2.500 (P50)** y **≤ 4.000 (P95)**, sin perder calidad.

| Medida | Cómo | Ahorro estimado |
| --- | --- | --- |
| Catálogo de tools en dos niveles | `core` (~8: abrir_app, buscar_web, guardar/buscar recordar, perfil, recordatorio) siempre; `extended` solo si el router lo pide. **Nunca** el fallback actual a "todos" (`local_tools.py:147`) | −2.300 a −2.700 tokens |
| Descripciones de schema más cortas | Recortar descripciones verbosas en español; quitar ejemplos redundantes | −20/−30 % del resto |
| `num_ctx` realista | Subir a 6.144–8.192 en tier medio (3b Q4 + KV ≈ 3–3.5 GB) | Evita truncación (calidad) |
| Prompt por ruta | Un prompt corto para N1 (charla) y otro para N2/N3 (herramientas); no cargar reglas de 20 herramientas en charla | −40 % en N1 |
| Deduplicar memoria | Hoy 15 recientes + 10 relevantes con solape; bajar a 8 + 4 y **resumir** lo antiguo en 2 líneas | −300/−500 |
| Resumen rodante de conversación | Sustituir 6 mensajes completos por resumen + últimos 2 | −30 % historial |
| Truncar resultados de herramientas | `leer_archivo` a 8.000 chars y `_run_command` sin límite → cap 1.500 chars + resumen | −1.000 en turnos con tools |
| Presupuesto de pasos | `max_steps` dinámico (2 en N1, 4 en N2, 6 en N3) + corte por tiempo | Menos reenvíos de prompt |
| Cache de prefijo | Reordenar `build_system_prompt`: **estático primero** (persona + reglas), **dinámico al final** (perfil/recuerdos). Hoy las reglas van al final y rompen el prefijo cacheado de Ollama | −latencia, menos recómputo |
| Router heurístico primero | Llamar al LLM solo si la heurística es ambigua (ya hay base en `semantic_router.py:84-105`) | Ahorra 1 llamada/turno (~300 tokens + 200 ms) |
| `temperature`/`num_predict` | `num_predict` acotado por ruta (120 N1, 400 N2/N3) | Evita respuestas largas que se locutan |

### 5.1 Presupuesto objetivo por ruta

| Ruta | System | Tools | Historial | Memoria | Salida | Total objetivo |
| --- | --- | --- | --- | --- | --- | --- |
| N1 Rápido | ≤ 350 | 0–900 | ≤ 400 | ≤ 300 | ≤ 150 | ≤ 2.100 |
| N2 Operativo | ≤ 600 | ≤ 1.400 | ≤ 500 | ≤ 400 | ≤ 400 | ≤ 3.300 |
| N3 Arquitecto | ≤ 900 | ≤ 1.800 | ≤ 800 | ≤ 500 | ≤ 700 | ≤ 4.700 |

### 5.2 Economía de tokens del propio equipo de desarrollo

- `AGENTS.md` con arquitectura, comandos, convenciones y "no tocar" (evita relecturas).
- Golden set y snapshots en repo para no reexplicar el producto en cada sesión.
- Regla de "leer por rangos" y usar `grep` antes de abrir archivos grandes (los tres JS suman > 9.000 líneas).
- Un `AUDITORIA.md`/este documento vivo como única fuente de verdad del estado.

---

## 6. Plan de mejora de respuesta

1. **Arreglar el contrato emocional**: parsear la etiqueta dentro de `chat_stream` (o no eliminarla hasta que el orquestador la lea) y unificar `_parse_emotion` en ambos caminos. Test: 20 respuestas deben producir estados ≠ `hablando` cuando corresponda.
2. **Separar prompts por ruta**: el actual "máximo 2–3 frases" choca con "genera un informe". N1 conversacional corto; N2/N3 permiten estructura y luego un resumen hablado (dos campos: `respuesta_voz` y `respuesta_panel`).
3. **Respuesta en dos canales**: emitir texto al panel en cuanto llega el primer token (no tras el audio) y reservar la voz para la versión resumida. Elimina la sensación de lentitud (P1-4).
4. **Grounding de acciones**: nunca afirmar éxito sin resultado de herramienta; si no hubo tool call, responder "no pude ejecutarlo" en vez de inventar. Sustituir el silencioso "Listo, acción completada" por un mensaje trazable.
5. **Delimitar datos no confiables**: envolver perfil/recuerdos/web en bloques `<datos_no_confiables>` con instrucción explícita de no obedecer su contenido (mitiga P0-6).
6. **Router con evaluación**: matriz de confusión sobre golden set; corregir heurísticas que mandan todo con un punto/URL a operativo (`_OPERATIVE_HINT`, `_TOOL_HINT_RE` en `ollama_client.py:22-34`).
7. **Memoria con calidad**: medir precisión/recall de FTS5; añadir *stopwords* españolas, umbral BM25 y límite de longitud por recuerdo.
8. **STT**: `initial_prompt` en español con nombres propios del usuario; ampliar lista de alucinaciones y filtro por confianza.
9. **Barge-in real**: permitir cancelar también el trabajo del LLM (hoy `turn_lock` bloquea N3 hasta 240 s), no solo el TTS.
10. **Rúbrica de evaluación** (1–5): corrección, brevedad hablable, naturalidad, fidelidad a herramientas, idioma. Evaluación ciega A/B de 20 turnos por release.

### 6.1 Rúbrica de evaluación

| Criterio | 1 (malo) | 3 (aceptable) | 5 (excelente) |
| --- | --- | --- | --- |
| Corrección | Incorrecta o inventada | Parcialmente correcta | Correcta y verificable |
| Brevedad hablable | Monólogo largo | 3–4 frases | 1–3 frases naturales |
| Naturalidad | Robótica/traducida | Aceptable | Fluida y con personalidad |
| Fidelidad a herramientas | Afirma sin ejecutar | Ejecuta con ruido | Ejecuta y reporta con precisión |
| Idioma/formato | Mezcla idiomas/markdown | Español con restos | Español limpio, sin markdown |

---

## 7. Plan de optimización

### 7.1 Backend

- Reusar una sola instancia de `pyaudio.PyAudio()` (hoy se crea y destruye por cada chunk/filler: `tts.py:156,197`).
- `asyncio.to_thread` para todas las llamadas síncronas de STT (`set_microphone`, `force_start/stop`) que hoy pueden bloquear el loop (`main.py:173,319,416`).
- Un `AudioBus` con mutex único para TTS + fillers + alertas (resuelve P1-2).
- `aiosqlite`/conexión persistente con `WAL`, `busy_timeout=3000`, `synchronous=NORMAL`.
- Debounce de `companion_state.json` (escribir cada 30 s o al cerrar).
- `httpx.AsyncClient` único y reutilizado (hoy `vision_mss` y `architect` crean clientes propios) y *connection pooling* hacia Ollama.
- `keep_alive` por modelo y descarga selectiva; el guardián debe mirar VRAM (`nvidia-smi`) y aplicar *backpressure* antes del OOM.

### 7.2 Frontend

- Un solo camino de eventos: eliminar el WS directo del panel **o** el relay IPC (hoy ambos), dejando dedupe por `event_id` en servidor.
- Throttle de niveles de audio en origen (ya 50 ms TTS / 80 ms STT) y agregación por frame en renderer.
- Dividir `vrm_animator.js` en módulos ES (`core`, `ik`, `cloth`, `expressions`, `states`) con import map; medir *bundle* y arranque.
- Pausar render a 30 FPS cuando `estado=idle` y ventana oculta (hoy hay lógica; verificar con profiler).
- `app.requestSingleInstanceLock()` y CSP estricta.

### 7.3 Presupuesto de latencia

| Etapa | Objetivo P50 | Objetivo P95 |
| --- | --- | --- |
| Wake word → STT | ≤ 250 ms | ≤ 500 ms |
| Router N0 | ≤ 150 ms | ≤ 400 ms |
| Primer token LLM | ≤ 500 ms | ≤ 1.000 ms |
| TTFA TTS | ≤ 900 ms | ≤ 1.500 ms |
| Turno N1 completo | ≤ 1.800 ms | ≤ 2.500 ms |

---

## 8. Plan de seguridad y confiabilidad

| Acción | Detalle |
| --- | --- |
| Eliminar inyección P0-1 | Nunca interpolar: `subprocess.Popen([exe, ...])` con allowlist de ejecutables; validar URL con `urllib.parse` y esquema `http(s)` |
| Endurecer WS | Token aleatorio por arranque en `sora_settings.json`, validación de `Origin`, bind 127.0.0.1 y límite de tamaño de mensaje |
| Allowlist de comandos | Sustituir blacklist por lista blanca + confirmación obligatoria + registro de auditoría (`request_id`, args saneados, duración, resultado) |
| Sandbox de tools | Separar "lectura" y "escritura/ejecución"; deny-by-default; cuarentena para web |
| Rutas | Una sola función `resolve_under(root)` usada por TODAS las tools, incluidas documentos e importación de memoria |
| Secretos | `.env` + nunca loguear perfil/recuerdos; exportación cifrada opcional |
| Confiabilidad | *Supervisor* de procesos (reinicio de Ollama/Piper), reintentos con backoff, degradación elegante (modo texto si falla TTS) |
| Observabilidad | `request_id`, JSONL por turno, rotación de logs, `/health` local |

### 8.1 Modelo de amenazas (resumen STRIDE)

| Activo | Amenaza | Vector actual | Mitigación |
| --- | --- | --- | --- |
| Sistema operativo | Elevación de privilegios | Inyección en `Start-Process`, PowerShell libre | Allowlist, sin shell, confirmación |
| Datos personales | Fuga | Logs, memoria sin cifrar, export JSON | Redacción de logs, cifrado opcional |
| Control del asistente | Suplantación local | WS sin token/Origin | Token + Origin + tamaño |
| Prompt/razonamiento | Inyección indirecta | Memoria, perfil, web | Delimitadores y política de datos |
| Renderer | Compromiso | Sin sandbox, APIs de fichero amplias | Sandbox/CSP, allowlist de rutas |

---

## 9. Plan de pruebas, observabilidad y CI

### 9.1 Pirámide de tests a construir (objetivo ≥ 60)

- Unitarios con `httpx.MockTransport`: `OllamaClient` (streaming, tool calls nativas, JSON crudo, truncado de historial), `SemanticRouter` (todas las ramas + fallback).
- Contrato WS: handshake, `broadcast_extra`, comandos, `event_id`, mensajes > límite, origen inválido.
- Seguridad: inyección en `abrir_aplicacion`, traversal en cada tool, comando ofuscado, prompt injection en memoria.
- Concurrencia: recordatorio durante turno, doble confirmación, DB bloqueada, audio solapado.
- Golden set end-to-end con Ollama simulado y con Ollama real (etiqueta `@slow`).
- Frontend: Playwright/Electron para carga de avatar, click-through, doble instancia.

### 9.2 CI (GitHub Actions, windows-latest)

```yaml
jobs:
  lint:      # ruff, eslint
  type:      # mypy incremental
  test:      # pytest -m "not slow"
  security:  # bandit, pip-audit, npm audit, gitleaks
  e2e:       # slow, nightly
```

### 9.3 Instrumentación mínima por turno (JSONL)

```json
{
  "ts": "...",
  "request_id": "...",
  "source": "voz",
  "route": "NIVEL_2",
  "router_ms": 210,
  "first_token_ms": 480,
  "tool_ms": 1200,
  "tools": ["leer_archivo"],
  "steps": 2,
  "ttfa_ms": 900,
  "tokens_prompt": 2400,
  "tokens_completion": 180,
  "emotion": "explicando",
  "ok": true,
  "error": null
}
```

---

## 10. KPIs y criterios de aceptación

| KPI | Baseline (a medir en F0) | Meta |
| --- | --- | --- |
| Tokens prompt/turno | ~5.500 | ≤ 2.500 P50 / ≤ 4.000 P95 |
| TTFA (primer audio) | por medir | ≤ 900 ms P50 / ≤ 1.5 s P95 |
| Latencia turno N1 | por medir | ≤ 2.5 s P95 |
| Router P95 | por medir | ≤ 400 ms |
| Tool call inválida | por medir | ≤ 5 % |
| Golden set N1 / N2-N3 | — | ≥ 90 % / ≥ 75 % |
| Respuestas duplicadas en panel | 0 tolerables | 0 |
| Crash/hora | — | ≤ 0.1 |
| VRAM pico (6 GB) | por medir | ≤ 85 % |
| Cobertura backend | por medir | ≥ 60 % en módulos críticos |
| P0 abiertos al cierre | 6 | 0 |

---

## 11. Backlog por sprints

| Sprint | Foco | Entregable |
| --- | --- | --- |
| S1 | F0 + F1 | Baseline, golden set, informe estático, modelo de amenazas |
| S2 | **P0 seguridad** (P0-1, 2, 3, 5 y diseño de P0-6) | Parches + tests de seguridad + WS autenticado |
| S3 | **P0 contexto + tokens** (P0-4, sección 5) | Tools en dos niveles, prompt por ruta, `num_ctx`, métricas de tokens |
| S4 | P1 funcionales (emoción, mutex de audio, confirmación por voz, UX de chat, historial) | Tests de regresión + demo |
| S5 | P1 rendimiento (DB, PyAudio, VRAM, frontend duplicado) | P50/P95 medidos vs. baseline |
| S6 | P2 deuda + CI + docs + cierre | CI verde, informe final, backlog residual |

### 11.1 Definición de "terminado" (DoD) por hallazgo

- [ ] Causa raíz documentada.
- [ ] Parche con test que falla antes y pasa después.
- [ ] Sin regresión en golden set ni en KPIs.
- [ ] Evidencia adjunta (log/comando/captura).
- [ ] Documentación actualizada si cambia el contrato.

---

## 12. Entregables

1. `auditoria_y_depuracion.md` — este documento (informe y plan).
2. `hallazgos.csv` — ID, título, severidad, `archivo:línea`, evidencia, esfuerzo, dueño, estado.
3. `THREAT_MODEL.md` — activos, actores, superficies, mitigaciones.
4. `GOLDEN_SET.jsonl` — utterances + expectativas.
5. `metrics/` — JSONL de turnos + script de agregación.
6. Suites de test nuevas y `ci.yml`.
7. Runbooks: "Ollama caído", "voz no encontrada", "puerto ocupado", "DB bloqueada", "OOM VRAM".
8. Informe de cierre con delta de KPIs y backlog residual priorizado.

### 12.1 Plantilla de hallazgo

```
ID | Título | Severidad | Archivo:línea | Evidencia (comando/log) |
Impacto | Causa raíz | Remediación | Test que lo cubre | Estado
```

---

## 13. Anexos

### Anexo A — Comandos de recolección (Windows / PowerShell)

```powershell
# Dependencias de auditoría
.\.venv\Scripts\python.exe -m pip install ruff bandit pip-audit radon vulture semgrep

# Backend
.\.venv\Scripts\ruff check backend --statistics
.\.venv\Scripts\bandit -r backend -f json -o out\bandit.json
.\.venv\Scripts\radon cc backend -s -a
.\.venv\Scripts\vulture backend --min-confidence 80
.\.venv\Scripts\pip-audit -r backend\requirements.txt

# Frontend
cd frontend-pet
npx eslint .
npm audit --json | Out-File ..\out\npm-audit.json

# Duplicación
npx jscpd --min-lines 15 backend frontend-pet

# Tests actuales
cd ..
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```

### Anexo B — Golden set (formato y ejemplos)

```jsonl
{"id":"n1-01","texto":"¿Qué hora es?","esperado":{"ruta":"FAST","herramienta":null,"emotion":"alegre"}}
{"id":"n2-01","texto":"Abre YouTube en Opera","esperado":{"ruta":"FAST","herramienta":"abrir_aplicacion"}}
{"id":"n2-02","texto":"Crea un Word con el resumen del proyecto","esperado":{"ruta":"NIVEL_2_OPERATIVO","herramienta":"crear_documento_word"}}
{"id":"n2-03","texto":"Lee el archivo informe.pdf","esperado":{"ruta":"NIVEL_2_OPERATIVO","herramienta":"leer_documento_completo"}}
{"id":"n3-01","texto":"Refactoriza el orquestador y elimina la duplicación de historial","esperado":{"ruta":"NIVEL_3_ARQUITECTO","herramienta":"leer_archivo"}}
{"id":"mem-01","texto":"Recuérdame en 10 minutos tomar agua","esperado":{"ruta":"FAST","herramienta":"crear_recordatorio"}}
```

### Anexo C — Checklist de seguridad previo a release

- [ ] Ninguna interpolación de entrada en `subprocess`/`os.startfile`/`Start-Process`.
- [ ] Todas las rutas pasan por `resolve_under`.
- [ ] WS con token + validación de `Origin`.
- [ ] Confirmación obligatoria y trazable para escritura/ejecución.
- [ ] Datos no confiables delimitados en el prompt.
- [ ] Sin secretos en logs/memoria.
- [ ] CSP y sandbox revisados (o justificación documentada).
- [ ] Dependencias auditadas sin vulnerabilidades altas.

### Anexo D — Riesgos de la propia auditoría

| Riesgo | Impacto | Mitigación |
| --- | --- | --- |
| Medir sin instrumentar | Falsos positivos/negativos | F0 obligatoria con baseline |
| Cambiar prompts y tools a la vez | No se atribuye la mejora | Un cambio por experimento |
| `browser-use`/Playwright inestables en CI | CI rojo intermitente | Marcar `@slow` y ejecutar en nightly |
| Hardware limitado (6 GB VRAM) | Pruebas no representativas | Matriz de hardware documentada |
| Alcance creep | Auditoría eterna | Puertas por fase y backlog congelado |

### Anexo E — Supuestos

- Un solo usuario local y máquina de confianza moderada (aun así, P0-1/P0-2 son explotables por procesos locales).
- Ollama y Piper están instalados en la máquina de referencia.
- Las mediciones de tokens usan la estimación chars/token (≈3.5 para español) y se confirmarán con `usage` real de Ollama en F0.

---

## 14. Siguiente paso recomendado

Empezar por **S1 (F0 + F1)** y **S2 (P0-1/2/3)** en paralelo: son cambios acotados, con test reproducible, y eliminan el riesgo más grave (ejecución arbitraria accesible desde un WebSocket sin autenticar). Después, S3 ataca el problema que más afecta a calidad y tokens (P0-4).

Orden inmediato sugerido:

1. Instrumentar métricas y golden set (F0).
2. Parchear inyección de comandos y autenticar WS (S2).
3. Reestructurar catálogo de tools y prompts por ruta, subir `num_ctx` (S3).
4. Corregir emoción, audio concurrente y UX de chat (S4).
5. FS/DB/VRAM + deduplicación frontend (S5).
6. CI, docs y cierre (S6).
