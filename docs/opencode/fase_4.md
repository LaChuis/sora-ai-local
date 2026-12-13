# Fase 4 — Remediación de seguridad y deuda (cierre)

> Rama: `audit/2026-12` · Base: `b120d49` (cierre Fase 3)
> Periodo: 2026-12-11 → 2026-12-12
> Estado: **cerrada con backlog P2 documentado** · Suite: **86 tests OK**

---

## 1. Resumen ejecutivo

Se corrigieron los 6 hallazgos P0, los 12 P1 y un lote de P2 de bajo riesgo. Cada
corrección tiene un test de regresión que falla antes y pasa después, salvo las
verificaciones manuales indicadas. No se hizo commit ni push: los cambios están
en el árbol de trabajo.

| Área | Resultado |
| --- | --- |
| P0 seguridad | 6/6 cerrados |
| P1 funcional y rendimiento | 12/12 cerrados |
| Hallazgos F1/F2/F3 asociados | 30 cerrados + 1 mitigado |
| P2 deuda | 5 cerrados + 1 mitigado (resto documentado) |
| Tests | 86 (`Ran 86 tests ... OK`) |
| CI | `.github/workflows/ci.yml` (tests, pip-audit, npm audit, ruff, sintaxis JS) |
| Dependencias | npm audit 0; pip-audit sin vulnerabilidades; requisitos pineados |

---

## 2. P0 — seguridad (6/6)

| ID | Corrección | Test |
| --- | --- | --- |
| P0-1 / F2-04 | `_open_app` sin fallback a PowerShell; solo `os.startfile`, accesos del Menú Inicio y `Popen([exe])` | `test_security_open_app_injection` |
| P0-2 / F2-01 | WS con token efímero, Origin allowlist, bind a loopback y `max_size` | `test_ws_requires_token_and_origin` |
| P0-3 / F2-05 | Comandos por allowlist, `argv` sin shell y confirmación obligatoria | `test_security_command_allowlist` |
| P0-4 / F2-06 | Presupuesto de contexto por ruta, `num_ctx` mínimo 8192 y tools en dos niveles | `test_context_budget_under_num_ctx` |
| P0-5 | Electron sin `--no-sandbox` | `test_electron_sandbox_flags` |
| P0-6 / F3-05 | Memoria/perfil/web como datos no confiables delimitados + jerarquía de instrucciones | `test_prompt_injection_memory_profile` |

---

## 3. P1 — funcional, audio y rendimiento (12/12)

| ID | Corrección | Test |
| --- | --- | --- |
| P1-1 / F3-01 | El limpiador conserva la etiqueta de emoción; TTS la omite solo al hablar | `test_clean_final_reply_preserves_emotion`, `test_tts_strips_emotion_tag_only_for_speech` |
| P1-2 / F2-12 | `PiperTTSEngine._speak_lock` serializa voz, streaming y WAV | `test_concurrent_speak_calls_never_overlap` |
| P1-3 | Confirmación por voz fuera del turno bloqueado | `test_voice_confirmation_listener_runs_outside_turn` |
| P1-4 | `hablando_parcial` + mensaje en vivo en el panel | `test_streaming_publishes_partial_text_to_panel` |
| P1-5 | `fit_messages` elimina `role:tool` huérfanos | `test_history_trimming_has_no_orphan_tool_messages` |
| P1-6 / F2-08 | SQLite con WAL, `busy_timeout=5000` y `timeout=10` | `test_sqlite_wal_and_busy_timeout` |
| P1-7 | `companion_state.json` con debounce de 30 s y `flush()` al cerrar | `test_companion_save_is_debounced` |
| P1-8 / F2-02 | Rutas de documentos fail-closed; carpetas personales exigen confirmación | `test_document_paths_reject_absolute_and_traversal` |
| P1-9 | Deduplicación exacta `sameChatText` (lee `.msg-bubble`) | `test_control_panel_dedupes_exact_text` |
| P1-10 / F2-11 | Piper usa la primera voz instalada; `reload_voice` conserva la actual | `test_tts_loads_installed_voice_when_configured_missing` |
| P1-11 | `nvidia-smi` + descarga selectiva de modelos al 92 % de VRAM | `test_guardian_unloads_heavy_models_on_vram_pressure` |
| P1-12 | Corte por `max_turn_seconds`/`max_tokens_per_turn` con respuesta *grounded* | `test_chat_stops_when_token_budget_exceeded` |

---

## 4. Hallazgos F1/F2/F3 y P2 cerrados

| ID | Corrección | Test |
| --- | --- | --- |
| F1-01 | Eliminado el fallback PowerShell que causaba `UnboundLocalError` | `test_focus_window_no_unbound_local` |
| F1-02 | IPC de Electron confinado a proyecto, `userData` y carpetas aprobadas | `test_electron_ipc_rejects_arbitrary_file_reads` |
| F1-03 | CSP estricta en `index.html`/`control.html` (sin scripts remotos ni `unsafe-eval`) | `test_electron_pages_define_strict_csp` |
| F1-04 | Electron 45.7 + override `gh-pages>=6.3`; `npm audit` = 0 | `test_frontend_dependencies_without_known_cves` |
| F2-03 | `importar_memoria` confinado a `memory_dir` y 5 MB | `test_import_memory_rejects_path_outside_memory_dir` |
| F2-07 | Router y arquitecto comparten el `num_ctx` del chat | `test_router_and_architect_share_num_ctx` |
| F2-09 | Confirmación con un solo ganador en la carrera panel/texto | `test_confirmation_single_winner_panel_then_text` |
| F2-10 | `health_check` reintenta y falla rápido si falta un modelo | `test_health_check_fails_fast_when_model_missing` |
| F2-15 | Consultas de memoria/recordatorios van a N1 con dominio `memory` | `test_memory_search_routes_to_fast_level_without_llm` |
| F3-02 | Documentos/GUI se enrutan a N2 por reglas deterministas | `test_operative_domains_route_to_n2_without_llm` |
| F3-03 | Dominios validados contra el catálogo y derivados de la intención | `test_router_tool_domain_coverage` |
| F3-07 | Recuerdos filtrados por relevancia; categorías sensibles excluidas; secretos redactados | `test_prompt_never_injects_sensitive_categories` |
| F3-08 | Sinónimos, plurales y normalización sin acentos en la búsqueda | `test_synonym_expansion_finds_paraphrase` |
| F3-11 | Aviso y contador al superar el 70 % de `num_ctx` en un paso | `test_chat_flags_context_pressure_above_70_percent` |
| F3-12 | FastIntent rechaza metacaracteres, traversal, `iex`/`cmd`, descargas y URLs con `@` | `test_fast_intent_rejects_dangerous_payloads` |
| F3-14 | Fallback del router marcado como `llm_fallback` | `test_router_marks_llm_failure_as_llm_fallback` |
| P2-02 | CI con tests, auditorías y lint crítico | `test_ci_workflow_runs_tests_and_audits` |
| P2-03 | 19 requisitos Python pineados | `test_python_requirements_are_pinned` |
| P2-04 | Telemetría JSONL por turno ya existente y verificada | `backend/tests/test_telemetry.py` |
| P2-05 | README/ARQUITECTURA alineados con el estado real | revisión manual |
| P2-06 | Sin rebroadcast de `modo_gaming_dormida` cada 2 s | `test_gaming_state_is_not_rebroadcast_in_loop` |

---

## 5. Evidencia y verificación

```powershell
$env:PYTHONIOENCODING='utf-8'

# Suite completa (señal válida: Ran N tests ... OK)
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v

# Seguridad P0/P1
.\.venv\Scripts\python.exe -m unittest backend.tests.test_security_p0 -v

# Dependencias y lint
.\.venv\Scripts\python.exe -m pip_audit -r backend\requirements.txt --strict
.\.venv\Scripts\python.exe -m ruff check backend

# Frontend
npm --prefix frontend-pet audit --audit-level=moderate
npm --prefix frontend-pet run check
```

Artefactos de auditoría de fases previas se conservan en `audit/reports/` y
`audit/tools/`; el estado del CSV se actualiza con:

```powershell
.\.venv\Scripts\python.exe audit\tools\update_findings_fase4.py
```

---

## 6. Backlog restante (no bloquea el cierre de seguridad)

| ID | Motivo por el que queda abierto |
| --- | --- |
| F3-04 (P1) | La precisión de tool calling (51,8 %) exige few-shot y re-medición con el modelo real; no se valida con tests estáticos |
| F3-02 | Mitigado con reglas; falta volver a correr el golden set y guardar la matriz de confusión |
| F1-05 | Quedan BLE001/S110/PLW1510; el CI ya bloquea errores críticos y se aplicaron 91 auto-fixes seguros |
| F1-06 | Complejidad de `try_fast_intent`, `execute` y `_open_app`; requiere extracción de servicios |
| F1-07 | Duplicación frontend (16 clones, 0,66 %); requiere módulos compartidos |
| F1-08 | ESLint no está instalado; los `catch` vacíos son deuda cosmética |
| F3-09 | A/B de prompts debe repetirse con juez mejor calibrado |
| P2-01 | Monolitos (`vrm_animator`, `renderer`, `main`); refactor de mayor alcance |

---

## 7. Decisiones y límites

- **No commit/push**: por instrucción del usuario. Todo queda en el árbol de
  trabajo de `audit/2026-12`.
- **CSP conservadora**: se permite `'unsafe-inline'` para el importmap y los
  estilos embebidos, y `file:` para los recursos locales; se bloquean scripts
  remotos y `unsafe-eval`.
- **Redacción agresiva**: ante duda se oculta contexto de más antes que filtrar
  una credencial al modelo.
- **Edición segura**: los cambios de texto se hicieron con la herramienta de
  edición; nunca con reemplazos masivos de PowerShell (evita BOM/mojibake).
