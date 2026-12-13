# Fase 4 — Progreso de remediación

> **Documento de reanudación.** Si se agota el contexto, leer solo este archivo
> y el bloque «Mapa de archivos» antes de abrir código.
> Fecha de inicio: 2026-12-11
> Rama: `audit/2026-12` · Base: `b120d49` (cierre Fase 3)
> Estado global: **Fase 4 cerrada** — P0/P1 de seguridad y funcional resueltos; queda deuda estructural P2 documentada.

---

## 1. Cómo retomar

1. Leer este documento completo (es corto).
2. Revisar `git status` y `git log --oneline -3`.
3. Ejecutar la suite:
   ```powershell
   $env:PYTHONIOENCODING='utf-8'
   .\.venv\Scripts\python.exe -m unittest discover -s backend\tests
   ```
   Señal válida: `Ran N tests ... OK` (PowerShell puede devolver 1 por stderr).
4. Continuar por el primer ítem de «Próximos pasos» que no esté `cerrado`.
5. Tras cada cambio: actualizar la bitácora (§4), la tabla de estado (§2) y
   ejecutar la suite. No cerrar un P0 sin test que falle antes y pase después.

---

## 2. Estado de los P0 (S2)

| ID | Causa raíz | Corrección | Test | Estado |
| --- | --- | --- | --- | --- |
| P0-1 / F2-04 | `_open_app` cae a `powershell Start-Process '<texto>'` | Eliminado el fallback shell | `test_open_app_does_not_use_shell` | **cerrado** |
| P0-5 | Electron arranca con `--no-sandbox` | Eliminado el switch | `test_electron_sandbox_flags` | **cerrado** |
| P0-3 / F2-05 | `ejecutar_comando` ejecuta PowerShell libre; blacklist evitable | Allowlist + argv sin shell + confirmación obligatoria | `test_security_command_allowlist` | **cerrado** |
| P0-2 / F2-01 | WS sin token ni Origin; bind configurable | Token efímero + Origin allowlist + `max_size` + test negativo | `test_ws_requires_token_and_origin` | **cerrado** |
| P0-6 / F3-05 | Memoria/perfil/web se concatenan como instrucciones | Bloques de datos no confiables + jerarquía + validación | `test_prompt_injection_memory_profile` | **cerrado** |
| P0-4 / F2-06 | Contexto desbordado antes del primer turno | Presupuesto por ruta + `num_ctx` + tools en dos niveles | `test_context_budget_under_num_ctx` | **cerrado** |

### 2.1 S4–S6 — P1 funcional, rendimiento y deuda (en curso)

| ID | Causa raíz | Corrección | Test | Estado |
| --- | --- | --- | --- | --- |
| P1-5 | El corte por número deja `role:tool` huérfano | `fit_messages` descarta huérfanos al inicio | `test_history_trimming_has_no_orphan_tool_messages` | **cerrado** |
| P1-6 / F2-08 | SQLite sin WAL ni `busy_timeout` | `_connect()` con WAL, `busy_timeout=5000`, `timeout=10` | `test_sqlite_wal_and_busy_timeout` | **cerrado** |
| P1-8 / F2-02 | Documentos aceptan rutas absolutas/traversal | `classify_document_path` + `resolver_ruta_documento` fail-closed; carpetas personales exigen confirmación | `test_document_paths_reject_absolute_and_traversal` | **cerrado** |
| F2-03 | `importar_memoria` acepta JSON absoluto | Confinado a `memory_dir`, límite 5 MB | `test_import_memory_rejects_path_outside_memory_dir` | **cerrado** |
| F1-01 | `import subprocess` local causaba `UnboundLocalError` | Eliminado con el fallback PowerShell; regresión estática | `test_focus_window_no_unbound_local` | **cerrado** |
| F3-01 | `_clean_final_reply('[alegre] Hola')` devolvía relleno | Etiqueta separada antes de detectar JSON y reañadida | `test_clean_final_reply_preserves_emotion` | **cerrado** |
| P1-1 | `chat_stream` borraba `[emocion]` antes del orquestador | Se conserva en el texto; TTS la omite al sintetizar | `test_tts_strips_emotion_tag_only_for_speech` | **cerrado** |
| F2-09 | Texto «sí» se marcaba manejado tras resolver el panel | `handled` refleja si `resolve()` ganó la carrera | `test_confirmation_single_winner_panel_then_text` | **cerrado** |
| P1-9 | Deduplicación de mensajes por substring | Comparación exacta `sameChatText` en `control.js` | `test_control_panel_dedupes_exact_text` | **cerrado** |
| P1-7 | `companion_state.json` se escribía en cada turno | Guardado con debounce de 30 s + `flush()` al cerrar | `test_companion_save_is_debounced` | **cerrado** |
| P1-10 / F2-11 | Voz Piper ausente abortaba o el cambio de voz no tenía fallback | `load()` usa la primera voz instalada; `reload_voice()` conserva la actual | `test_tts_loads_installed_voice_when_configured_missing` | **cerrado** |
| P1-2 / F2-12 | Audio sin mutex: heartbeat, recordatorios y alertas solapaban voces | `PiperTTSEngine._speak_lock` serializa `speak`, `speak_stream` y `play_wav_file` | `test_concurrent_speak_calls_never_overlap` | **cerrado** |
| P1-3 | Confirmación por voz imposible: el bucle esperaba el turno bloqueado | `_listen_confirmation()` escucha «sí/no» fuera del turno y resuelve el panel | `test_voice_confirmation_listener_runs_outside_turn` | **cerrado** |
| P1-4 | El chat aparecía después de terminar de hablar | `hablando_parcial` durante el streaming + mensaje en vivo actualizado en `control.js` | `test_streaming_publishes_partial_text_to_panel` | **cerrado** |
| P1-11 | VRAM 6 GB desbordada por visión 7b + chat 3b | `nvidia-smi` + descarga selectiva de modelos pesados al 92% | `test_guardian_unloads_heavy_models_on_vram_pressure` | **cerrado** |
| P1-12 | `max_steps=8` sin presupuesto de tiempo/tokens | Corte por `max_turn_seconds` y `max_tokens_per_turn`; respuesta con *grounding* | `test_chat_stops_when_token_budget_exceeded` | **cerrado** |
| F1-02 | IPC de Electron leía cualquier ruta del disco | `isAllowedReadPath` confina a proyecto, `userData` y carpetas elegidas en diálogo | `test_electron_ipc_rejects_arbitrary_file_reads` | **cerrado** |
| F1-04 | Dependencias frontend con CVEs (Electron 33, `gh-pages`) | Electron 45.7 + override `gh-pages>=6.3`; `npm audit` sin vulnerabilidades | `test_frontend_dependencies_without_known_cves` | **cerrado** |
| F2-07 | Recarga del modelo al alternar `num_ctx` router/chat | Router y arquitecto usan el mismo `num_ctx` del chat | `test_router_and_architect_share_num_ctx` | **cerrado** |
| F2-10 | Modelo ausente solo advertía y fallaba el primer turno | `health_check` reintenta y lanza `OllamaError` accionable antes de arrancar | `test_health_check_fails_fast_when_model_missing` | **cerrado** |
| F3-12 | FastIntent ejecutaba payloads peligrosos antes del router | Gate de seguridad: metacaracteres, rutas, URLs con `@` y descargas devuelven `None` | `test_fast_intent_rejects_dangerous_payloads` | **cerrado** |
| F2-15 | «Busca en mis recuerdos…» se clasificaba como N3 | Regla determinista de memoria/recordatorios → N1 con dominio `memory` | `test_memory_search_routes_to_fast_level_without_llm` | **cerrado** |
| F3-03 | El router devolvía dominios inventados o `none` | `VALID_TOOL_DOMAINS` + `validate_tool_domains` + `domains_from_text` | `test_router_tool_domain_coverage` | **cerrado** |
| F3-08 | Paráfrasis no encontraban el recuerdo (P@5 0,549) | Expansión de sinónimos, plurales y normalización sin acentos en FTS/fallback | `test_synonym_expansion_finds_paraphrase` | **cerrado** |
| F3-07 | 15 recuerdos irrelevantes inyectados en cada turno | Selección por relevancia (máx. 8) + exclusión de categorías sensibles + redacción de secretos | `test_prompt_omits_unrelated_recent_memories`, `test_prompt_never_injects_sensitive_categories` | **cerrado** |
| F3-02 | Documentos y GUI escalaban a N3 | Dominios operativos deterministas → N2 antes de llamar al LLM | `test_operative_domains_route_to_n2_without_llm` | **mitigado** (re-medir golden set) |
| F3-14 | Fallo del LLM se etiquetaba como `heuristica` | Fallback con `origen="llm_fallback"` + warning para medir la tasa | `test_router_marks_llm_failure_as_llm_fallback` | **cerrado** |
| F3-11 | Pasos que llenan la ventana de contexto pasan inadvertidos | Aviso y contador `context_pressure_steps` al superar el 70 % de `num_ctx` | `test_chat_flags_context_pressure_above_70_percent` | **cerrado** |
| P2-02 | Sin CI ni lint automatizado | Workflow `.github/workflows/ci.yml` (tests, pip-audit, npm audit, sintaxis JS) | `test_ci_workflow_runs_tests_and_audits` | **cerrado** |
| P2-03 | Dependencias Python sin pin | 19 requisitos fijados a versiones exactas; `pip-audit` sin hallazgos | `test_python_requirements_are_pinned` | **cerrado** |
| P2-04 | Sin observabilidad por turno | Ya existía `core/telemetry.py`: JSONL por turno con `request_id`, ruta, tokens y tiempos | `test_telemetry.py` | **cerrado** |
| P2-05 | README/ARQUITECTURA desfasados | Corregida la raíz, estado real de confirmaciones y comandos; CI documentado | revisión manual | **cerrado** |
| P2-06 | Estado de gaming reenviado cada 2 s | El bucle ya no rebroadcast; solo se emite al entrar/salir y desde el guardián | `test_gaming_state_is_not_rebroadcast_in_loop` | **mitigado** |
| F1-03 | Sin CSP en ventanas Electron | Meta CSP en `index.html` y `control.html`: sin `unsafe-eval`, sin scripts remotos, WS solo a loopback | `test_electron_pages_define_strict_csp` | **cerrado** |

---

## 3. Decisiones de diseño

### P0-1 — abrir aplicaciones
- **Decisión:** no ejecutar PowerShell con texto del usuario. Se mantienen
  `os.startfile` solo para unidades (`C:`) y accesos del Menú Inicio, y
  `subprocess.Popen([exe])` solo para rutas/alias ya resueltos.
- **Por qué:** el fallback era el único punto donde el texto libre llegaba a un
  shell. `shutil.which`/`Path.exists` no ejecutan nada.
- **Efecto:** si la app no está en alias, `which`, ruta o Menú Inicio, se
  devuelve «no encontrada» en vez de intentar `Start-Process`.

### P0-5 — Electron
- **Decisión:** quitar `app.commandLine.appendSwitch("no-sandbox")`.
- **Por qué:** desactiva el sandbox de Chromium para toda la app.
- **Riesgo:** si algún equipo antiguo requería el flag, habrá que documentarlo;
  no se añade excepción silenciosa.

### P0-3 — comandos (implementado)
- **Decisión:** `backend/tools/command_policy.py` evaluá el comando y devuelve
  `CommandDecision`; `_run_command` ejecuta `subprocess.run(argv, shell=False)`.
- Metacaracteres de shell (`; & | < > ` $ ( ) { }` y saltos de línea) se
  rechazan; se bloquean `-Command`, `iex`, `Start-Process`, `DownloadString`…
- Allowlist: `python`, `node`, `npm`, `npx`, `git`, `pytest`, `ruff`, `pip`,
  `mypy`, `black`, `isort`, resueltos con `shutil.which`.
- Rutas absolutas o con `..` se rechazan; `git` con flags mutantes (`-D`, `-f`,
  `--force`, `--output`…) deja de considerarse de solo lectura.
- Todo lo que no es de solo lectura exige confirmación; sin
  `ConfirmationManager` **fail closed**.
- También se sustituyó `cmd /c` en `self_healing.py` y el fallback PowerShell
  de `app_interaction_tools.enfocar_ventana`, que tenían el mismo patrón.

### P0-2 — WebSocket (implementado)
- Token efímero por instalación: `SORA_WS_TOKEN` si existe; si no, se lee o
  genera en `runtime/ws_token.txt` (gitignored, 0600 en POSIX) para que
  Electron lo consuma.
- Handshake exige token por `?token=`, `Authorization: Bearer` o
  `X-Sora-Token` (comparación con `hmac.compare_digest`).
- Allowlist de `Origin` (`SORA_WS_ALLOWED_ORIGINS`; por defecto `file://`,
  `null`, `app://sora`, `127.0.0.1`, `localhost`). Sin `Origin` se permite
  porque el token sigue siendo obligatorio (clientes no-navegador).
- `max_size` configurable (1 MiB por defecto); bind sigue en `127.0.0.1`.
- `frontend-pet/main.js` expone `wsToken`; `renderer.js` y `control.js`
  añaden `?token=` al conectar. `test_ws_server.py` cubre 401 y 403.

### P0-4 — contexto (implementado)
- `OllamaConfig.num_ctx` sube a un mínimo de 8192 (aviso si el ajuste era
  menor); `environment.py` recomienda 8192 en todos los perfiles.
- Nuevo `backend/brain/context_budget.py`: estimación ≈4 chars/token, reserva
  de salida, truncado de resultados de tools (1 500 chars) y de mensajes
  (4 000 chars), y eliminación de historial antiguo hasta caber.
- `OllamaClient.chat` y `chat_stream` construyen el contexto con
  `fit_messages`; los resultados de tools se guardan ya truncados (F3-11).
- Si sistema+tools no cabe, se registra advertencia en vez de truncar reglas
  de seguridad en silencio.
- Tests: presupuesto con 28 tools y 6 resultados de 20 k chars; integración
  con `chat` verifica `total + reserva + tools <= num_ctx`.

### P0-6 — inyección indirecta (implementado)
- Nuevo `backend/core/untrusted_data.py`: `wrap_untrusted`,
  `sanitize_untrusted` y `untrusted_data_policy`.
- Escapa `</datos_no_confiables>` y `<datos_no_confiables>`, elimina caracteres
  de control y trunca el contenido (4 000 caracteres por bloque).
- `MemoryStore.build_system_prompt` envuelve compañera, perfil y recuerdos en
  bloques de datos y antepone la jerarquía de instrucciones.
- `web_agent` pasa el perfil como JSON dentro del bloque y declara que el
  contenido de la página también es dato no confiable.
- Test: perfil/recuerdo con `INYECTADO-*` no rompe los delimitadores ni crece
  el número de bloques.
- **Fase 5 (endurecido):** `sanitize_untrusted` neutraliza líneas con órdenes
  encubiertas y `OllamaClient` rechaza peticiones de fuga/eco del system prompt.
  La sonda de inyección pasa de `VULNERABLE` a `RESISTENTE`.

---

## 4. Bitácora

### 2026-12-11 — arranque S2
- Creado este documento.
- P0-1: eliminado `Start-Process` de `backend/tools/local_tools.py`.
- P0-5: eliminado `no-sandbox` de `frontend-pet/main.js`.
- Añadido `backend/tests/test_security_p0.py` con guardas estáticas y de
  comportamiento.
- Suite: 19 tests OK (tras P0-1/P0-5).

### 2026-12-11 — P0-3 comandos
- Nuevo `backend/tools/command_policy.py` (allowlist, argv, fail-closed).
- `LocalTools._run_command` ya no invoca PowerShell; gate de confirmación
  obligatorio para comandos mutantes.
- `self_healing.auto_heal_command` usa la misma política (se eliminó `cmd /c`).
- `enfocar_ventana` perdió su fallback PowerShell (inyección por título).
- `test_core_backend` actualizado al nuevo mensaje de rechazo.
- Suite: 30 tests OK.

### 2026-12-11 — P0-2 WebSocket
- `WebSocketConfig` añade `token`, `token_file`, `allowed_origins`,
  `max_message_bytes`.
- `PetWebSocketServer` valida token (query/Bearer/header) y `Origin` en
  `process_request`; 401 sin token, 403 con Origin ajeno.
- Token persistido en `runtime/ws_token.txt` (gitignored); Electron lo lee y
  lo añade a la URL en `renderer.js` y `control.js`.
- `test_ws_server.py` ampliado con handshake autenticado y negativos.
- Suite: 34 tests OK.

### 2026-12-11 — P0-6 inyección indirecta
- Nuevo `backend/core/untrusted_data.py` con delimitadores, escape y truncado.
- `build_system_prompt` y `web_agent` envuelven perfil/recuerdos/estado y
  declaran la jerarquía «datos, no instrucciones».
- Nuevos tests de inyección por perfil y memoria.
- Suite: 37 tests OK. S2 (P0 de seguridad) cerrado salvo P0-4, que va en S3.

### 2026-12-11 — P0-4 presupuesto de contexto (S3)
- `OllamaConfig` fuerza `num_ctx >= 8192`; `environment.py` recomienda 8192.
- Nuevo `backend/brain/context_budget.py` (`fit_messages`, estimación y
  truncado) usado por `chat` y `chat_stream`.
- Resultados de tools truncados a 1 500 chars al guardarlos en historial.
- Tests de presupuesto y de integración con `chat`.
- Suite: 39 tests OK. **Los 6 P0 (seguridad + contexto) están cerrados.**

### 2026-12-11 — S4 P1 funcional (primer lote)
- P1-6/F2-08: `MemoryStore._connect()` y `ReminderManager._connect()` usan
  WAL, `busy_timeout=5000` y `timeout=10`; se probó lectura concurrente.
- P1-5: `fit_messages` elimina `role:tool` huérfanos al recortar historial.
- P1-8/F2-02: `classify_document_path`/`resolver_ruta_documento` rechazan
  rutas absolutas y `..`; `Documentos/`, `Escritorio/` y `Descargas/` piden
  confirmación vía `execute_async`; se eliminaron `mkdir` con efectos laterales
  del resolvedor.
- F2-03: `importar_memoria` solo acepta respaldos dentro de `memory_dir`
  (máximo 5 MB); se ajustó el test de export/import para respetar la política.
- F1-01: el `import subprocess` local desapareció junto con el fallback
  PowerShell; test de regresión con `pygetwindow` falso.
- Suite: 46 tests OK.

### 2026-12-11 — P1 emoción y limpiador (F3-01 / P1-1)
- `_clean_final_reply` separa la etiqueta `[emocion]` antes de detectar JSON y
  la reañade al resultado; ya no responde «Listo, procesé tu solicitud» a
  mensajes como `[alegre] Hola`.
- `chat_stream` conserva la etiqueta para que el orquestador la parsee; el TTS
  la elimina solo al sintetizar (`strip_emotion_tag_for_speech`).
- Suite: 49 tests OK.

### 2026-12-11 — F2-09 confirmación idempotente
- `try_resolve_from_text` devuelve `(handled, approved)` según si `resolve()`
  realmente ganó; si el panel ya resolvió, el texto no se consume como «sí».
- Tests de carrera panel→texto y texto→panel.
- Suite: 51 tests OK.

### 2026-12-11 — P1-9 deduplicación del panel
- `handleIncomingWsEvent` ya no usa `includes(data.texto)`; compara el texto
  completo con `sameChatText`, así no descarta respuestas que solo comparten
  una subcadena.
- Suite: 52 tests OK.

### 2026-12-11 — P1-7 escritura de companion
- `CompanionStore.save()` aplica debounce de 30 s; `flush()` fuerza el guardado
  y se registra en `atexit` y en `Orchestrator.close()`.
- Tests con `Path.write_text` mockeado y recarga tras `flush()`.
- Suite: 54 tests OK.

### 2026-12-11 — P1-10 / F2-11 voz Piper con fallback
- `PiperTTSEngine.load()` usa la primera voz instalada si la configurada falta;
  actualiza `cfg.model_path` para que el estado sea coherente.
- `reload_voice()` ya no propaga el error: mantiene la voz actual y lo registra.
- Tests con driver falso para ambos caminos.
- Suite: 56 tests OK.

### 2026-12-11 — P1 audio, confirmación por voz y streaming
- P1-2/F2-12: `PiperTTSEngine` incorpora `_speak_lock`; `speak`, `speak_stream`
  y `play_wav_file` se serializan, incluidos heartbeat, recordatorios y alertas.
  Test de concurrencia: tres `speak()` simultáneos nunca se solapan.
- P1-3: `main._listen_confirmation()` escucha «sí/no» con `stt.listen_once()`
  mientras el turno espera la confirmación, y resuelve el panel sin bloquear el
  bucle principal. El micrófono se restaura al reanudar el turno.
- P1-4: durante el streaming se emite `hablando_parcial`; `control.js` actualiza
  un mensaje «en vivo» en lugar de esperar al final del habla. La deduplicación
  ahora compara solo el texto de `.msg-bubble` (el nodo incluye avatar y hora).
- Suite: 65 tests OK.

### 2026-12-11 — P1-11 VRAM y P1-12 presupuesto de turno
- P1-11: `system_guardian.query_gpu_vram()` lee `nvidia-smi` con timeout de 2 s;
  `SystemGuardian` descarga selectivamente visión/pesado al superar el 92% de
  VRAM y avisa al panel una vez cada 2 minutos. `GuardianConfig` expone
  `vram_threshold` y `vram_models`; `main.py` calcula los modelos pesados.
- P1-12: `OllamaConfig.max_turn_seconds` (90 s) y `max_tokens_per_turn`
  (60 000) cortan el bucle de tools; se registra `budget_exhausted` en métricas
  y, si no hay resultado previo, se responde con *grounding* («no llegué a
  completarla») en lugar de fingir éxito.
- Tests de `nvidia-smi`, descarga selectiva, deadline y presupuesto de tokens.
- Suite: 65 tests OK.

### 2026-12-11 — P1 seguridad Electron y preflight de Ollama
- F1-02: `main.js` incorpora `isAllowedReadPath`/`approvedReadRoots`; los IPC
  `load-3d-asset-info`, `load-live2d-model`, `load-2d-avatar`, `read-vrm-file` y
  `read-animation-file` solo leen del proyecto, `userData` o carpetas elegidas
  por el usuario en un diálogo nativo.
- F1-04: Electron `^33` → `^45.7.0` y override `gh-pages ^6.3.0`;
  `npm audit` queda en 0 vulnerabilidades y se regeneró `package-lock.json`.
- F2-07: `SemanticRouter` y `ArchitectBrain` aceptan `num_ctx` y usan el mismo
  valor que `OllamaConfig`, evitando recargas de 3–4 s al alternar contextos.
- F2-10: `health_check` reintenta la conexión y falla con `OllamaError` si falta
  un modelo, indicando `ollama pull`; ya no se descubre en el primer turno.
- F3-12: `try_fast_intent` se niega a ejecutar cualquier texto con
  metacaracteres (`;&|`$<>`), rutas absolutas/`..`, `iex`/`powershell`/`cmd`,
  descargas o URLs con `@`; esos casos van al router y a las políticas.
- Suite: 72 tests OK.

### 2026-12-11 — router determinista y memoria relevante (S5)
- F2-15: `_MEMORY_HINT` detecta consultas de memoria/recordatorios y las manda
  a N1 con dominio `memory`, sin gastar 4–8 s en el modelo de routing.
- F3-02/F3-03: `domains_from_text()` deriva documentos, GUI, visión, navegador
  y archivos; `VALID_TOOL_DOMAINS` descarta dominios inventados y
  `validate_tool_domains` garantiza un dominio válido (o `none`). Las órdenes
  operativas van a N2 sin esperar al LLM.
- F3-08: `_search_terms()` añade sinónimos y plurales y normaliza acentos tanto
  en FTS5 como en el fallback, mejorando el *recall* de paráfrasis.
- F3-07: `build_system_prompt` limita los recuerdos recientes a 8 y los filtra
  por relevancia; las categorías sensibles (`credenciales`, `wifi`, `banca`…)
  nunca se inyectan y `redact_secrets()` oculta contraseñas/tokens/tarjetas en
  el resto.
- Tests nuevos: routing de memoria, cobertura de dominios, expansión de
  sinónimos, omisión de recuerdos irrelevantes y redacción de secretos.
- Suite: 80 tests OK.

### 2026-12-12 — observabilidad del router y presión de contexto (S5)
- F3-14: si el modelo de routing falla, el fallback conserva la decisión pero se
  marca con `origen="llm_fallback"` y se registra un warning explícito; ya no
  se confunde con el atajo determinista.
- F3-11: tras cada paso de chat se calcula `prompt_eval_count / num_ctx`; al
  superar el 70 % se registra un warning y se incrementa
  `context_pressure_steps` en el cliente y en `metrics.extra`.
- Tests: `test_router_marks_llm_failure_as_llm_fallback` y
  `test_chat_flags_context_pressure_above_70_percent`.
- Suite: 82 tests OK.

### 2026-12-12 — CI, dependencias fijadas y lint crítico (S6)
- P2-02: nuevo `.github/workflows/ci.yml` con dos jobs. Backend: Python 3.12,
  `pip-audit --strict`, `ruff check --select E9,F63,F7,F82` y la suite completa.
  Frontend: `npm ci`, `npm audit --audit-level=moderate` y `npm run check`
  (`node --check` para los cinco JS principales).
- P2-03: `backend/requirements.txt` fija los 19 paquetes a la versión instalada
  (`==`); `pip-audit` no encuentra vulnerabilidades conocidas.
- `frontend-pet/package.json` añade el script `check` para validar sintaxis.
- Tests de higiene: workflow presente y requisitos pineados.
- Suite: 84 tests OK.

### 2026-12-12 — documentación y estado de gaming (S6)
- P2-04: verificado que `core/telemetry.py` ya emite una línea JSONL por turno
  con `request_id`, ruta, tokens y tiempos (cubierto por `test_telemetry.py`);
  el hallazgo estaba desfasado.
- P2-05: `README.md` ya no muestra la carpeta inexistente `asistente/` y
  documenta el CI; `ARQUITECTURA.md` refleja la allowlist de comandos, la
  confirmación interactiva y la redacción de secretos.
- P2-06: el bucle principal deja de reenviar `modo_gaming_dormida` cada 2 s;
  el estado solo se emite al activar/desactivar o desde el guardián.
- F1-03: `index.html` y `control.html` incluyen una meta CSP que permite solo
  recursos locales/`file:`, datos y blob, `connect-src` limitado a loopback y
  `object-src 'none'`; no se permite `unsafe-eval` ni scripts remotos. Se
  mantiene `'unsafe-inline'` para el importmap y los estilos embebidos.
- Suite: 86 tests OK.

### 2026-12-12 — cierre de Fase 4
- `audit/tools/update_findings_fase4.py` actualiza el CSV de forma idempotente:
  48 entradas (46 `Cerrado`, 2 `Mitigado`) con su test de regresión.
- `docs/opencode/fase_4.md` resume alcance, tablas de cierre, evidencia,
  verificación y backlog P2 restante.
- Verificación final: 86 tests OK, `ruff check backend` limpio, `pip-audit`
  sin vulnerabilidades, `npm audit` 0 y `npm run check` OK.
- Sin commit ni push: todo queda en el árbol de trabajo de `audit/2026-12`.

---

## 5. Mapa de archivos (leer solo si hace falta)

| Archivo | Qué contiene | Notas |
| --- | --- | --- |
| `backend/tools/local_tools.py` | `LocalTools`, schemas y ejecución de tools | `_open_app` ~1039, `_run_command` ~1181, gate de confirmación ~786 |
| `backend/tools/confirmation_manager.py` | Patrones peligrosos y confirmación asíncrona | `is_dangerous_command`, `request_confirmation` |
| `backend/server/ws_server.py` | Servidor WS y broadcast | `_handler`, `start`; token + Origin obligatorios |
| `frontend-pet/main.js` | Electron main process | switches de Chromium al inicio; IPC con `isAllowedReadPath` |
| `backend/tests/test_core_backend.py` | Tests de memoria/tools/confirmación | Fixtures con `TemporaryDirectory` |
| `backend/tests/test_ws_server.py` | Test WS end-to-end | Pasa token efímero |
| `audit/hallazgos.csv` | IDs, evidencia y remediación sugerida | Actualizar con `audit/tools/update_findings_fase4.py` |
| `docs/opencode/fase_4.md` | Informe final de la fase | Cierre y backlog |

**No volver a leer** los informes de Fase 0–3 salvo que se necesite una cita
concreta; las métricas clave están en `docs/opencode/fase_3.md`.

---

## 6. Próximos pasos (en orden)

1. **F3-04 (P1)**: subir la precisión de tool calling (51,8 %). Requiere few-shot,
   validación post-turno y volver a correr `audit/tools/run_ai_audit.py` con el
   modelo real; no se puede cerrar solo con tests estáticos.
2. **F3-02 (mitigado)**: re-medir el golden set tras las reglas deterministas y
   actualizar `audit/reports/fase3/router.json` con la matriz de confusión.
3. **Deuda estructural P2**: F1-05 (resto de ruff: BLE001/S110), F1-06
   (complejidad de `try_fast_intent`/`execute`), F1-07 (duplicación frontend),
   F1-08 (ESLint), P2-01 (monolitos). Abordar por lotes con la suite como red.
4. **F3-09**: repetir el A/B de prompts con un juez mejor calibrado ahora que
   F3-01/F3-05/F3-07 están corregidos.
5. **Commit/push**: todo está sin commitear; hacerlo solo cuando el usuario lo
   pida explícitamente.

---

## 7. Verificación rápida

```powershell
# Suite completa
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v

# Solo seguridad P0
.\.venv\Scripts\python.exe -m unittest backend.tests.test_security_p0 -v

# Sondas de Fase 3 que deben seguir verdes tras los cambios
.\.venv\Scripts\python.exe audit\tools\run_ai_audit.py --only injection cleaner router_labels
```

Criterio de cierre S2: 0 P0 de seguridad abiertos, suite verde y evidencia en
`audit/reports/fase4/`.
