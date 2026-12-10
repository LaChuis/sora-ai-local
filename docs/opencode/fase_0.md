# Fase 0 — Preparación y línea base

> **Proceso documentado de la auditoría**
> Fecha: 2026-12-09
> Rama: `audit/2026-12` · Tag: `audit-baseline`
> Documento fuente: [`docs/auditoria_y_depuracion_09122026.md`](../auditoria_y_depuracion_09122026.md)
> Estado de la fase: **cerrada con una excepción** (el baseline dinámico queda pendiente
> porque Ollama no estaba disponible; el procedimiento exacto está en la sección 10).

---

## 0.1 Objetivo y puerta de salida

La Fase 0 debía dejar una **línea base numérica y reproducible** antes de tocar código:

1. congelar el estado del repositorio;
2. inventariar dependencias;
3. construir el modelo de amenazas STRIDE;
4. versionar un *golden set* de 50–60 utterances;
5. instrumentar `request_id` y tiempos por etapa en JSONL;
6. medir TTFA, latencia de turno, tokens/turno, tool-calls inválidas y VRAM pico.

**Puerta:** existe baseline numérico y golden set versionado. Sin esto no se puede
demostrar mejora.

**Resultado:** se cumplen los puntos 1–5 y la parte estática del 6. La parte dinámica
(TTFA real, tokens reales de Ollama, VRAM pico en sesión) no pudo medirse porque
`http://127.0.0.1:11434` no respondía al inicio de la fase. Queda registrada como
bloqueo `F0-05` y con un runbook para completarla.

---

## 0.2 Entorno de referencia

| Elemento | Valor medido |
| --- | --- |
| SO | Windows (host del usuario) |
| Python | 3.12.10 (`.venv`) |
| Node / npm | v24.14.1 / 11.11.0 |
| CPU/RAM | 15,64 GB RAM, uso en reposo 55,8 % |
| GPU | NVIDIA GeForce RTX 4050 Laptop, 6.141 MiB |
| VRAM en reposo | 0 MiB usados (Ollama no estaba cargado) |
| `num_ctx` configurado | 4096 |
| Modelo rápido/pesado | `qwen2.5:3b` / `qwen2.5:3b` |
| Modelo de visión | `qwen2.5-vl:7b` |
| Ollama | **no disponible** durante la fase |

Evidencia: [`audit/metrics/system_baseline.json`](../../audit/metrics/system_baseline.json).

---

## 1. Congelación del estado

El árbol de trabajo ya tenía cambios sin commitear antes de empezar (README,
`frontend-pet/animations/README.md`, borrado de un documento antiguo y `backend/assets/`
sin rastrear). Para no perderlos ni mezclarlos con la auditoría se congeló **HEAD**
(`92f7caa Documentacion del proyecto`) y se dejó constancia de que el tag no incluye
esos cambios locales.

Comandos ejecutados:

```powershell
git tag -a audit-baseline -m "Baseline previo a auditoria 2026-12 (arbol de trabajo con cambios sin commitear)"
git checkout -b audit/2026-12
git tag --list "audit-baseline"
git branch --show-current
```

Resultado:

```
audit-baseline
audit/2026-12
```

> Nota: el tag apunta a HEAD, no a los cambios sin commitear. Si se quiere un baseline
> exacto del árbol actual, hay que commitear primero y volver a etiquetar. Se documenta
> así para que la trazabilidad sea honesta.

---

## 2. Inventario y mapa de dependencias

### 2.1 Python

Script: [`audit/tools/dependency_inventory.py`](../../audit/tools/dependency_inventory.py)
Salida: [`audit/metrics/dependencies.json`](../../audit/metrics/dependencies.json)

| Métrica | Valor |
| --- | --- |
| Distribuciones instaladas | 124 |
| Requisitos declarados en `backend/requirements.txt` | 19 |
| Requisitos fijados con `==` | **0 / 19** |
| Duplicados sospechosos | `httpx` + `httpx2`, `httpcore` + `httpcore2` |

Hallazgo inmediato: el entorno no es reproducible. Todas las dependencias usan rangos
abiertos (`>=`), y conviven dos familias HTTP (`httpx`/`httpcore` y `httpx2`/`httpcore2`),
probablemente arrastradas por `browser-use`/`browser-harness`. Esto entra en Fase 1
(`pip-audit`) y en el sprint P2.

### 2.2 Node / Electron

Comandos ejecutados en `frontend-pet`:

```powershell
npm ls --depth=0
npm outdated
```

Resultado de `npm ls --depth=0`:

```
asistente-frontend-pet@1.0.0
+-- @pixiv/three-vrm-animation@3.5.5
+-- @pixiv/three-vrm@3.5.5
+-- electron@33.4.11
+-- pixi-live2d-display@0.4.0
+-- pixi.js@6.5.10
`-- three@0.187.0
```

Desactualizados relevantes:

| Paquete | Actual | Última | Riesgo |
| --- | --- | --- | --- |
| `electron` | 33.4.11 | 45.7.0 | 12 versiones mayores de retraso en seguridad |
| `pixi.js` | 6.5.10 | 8.23.0 | salto mayor; migración costosa |
| `@pixiv/three-vrm` | 3.5.5 | 3.6.1 | menor |
| `@pixiv/three-vrm-animation` | 3.5.5 | 3.6.1 | menor |

### 2.3 Tamaño del código (monolitos confirmados)

| Archivo | Líneas (referencia de auditoría) |
| --- | --- |
| `frontend-pet/vrm_animator.js` | ~4.581 |
| `frontend-pet/renderer.js` | ~2.366 |
| `frontend-pet/control.html` | ~1.260 |
| `frontend-pet/main.js` | ~1.067 |
| `backend/tools/local_tools.py` | ~1.160 |
| `backend/main.py` | ~539 (15 closures anidadas) |

Esto confirma el riesgo P2 de mantenibilidad y justifica la regla de “leer por rangos y
usar `grep` antes de abrir estos archivos” para el resto de la auditoría.

---

## 3. Modelo de amenazas

Entregable: [`audit/THREAT_MODEL.md`](../../audit/THREAT_MODEL.md).

Se aplicó STRIDE a seis superficies:

1. LLM local (Ollama) y prompt injection.
2. WebSocket local (`127.0.0.1:8765`).
3. Ejecución PowerShell (`ejecutar_comando`, `abrir_aplicacion`).
4. `browser-use` / Playwright.
5. Memoria persistente (perfil + SQLite).
6. Electron (`--no-sandbox`, IPC, CSP).

Escenarios priorizados documentados:

| ID | Escenario | Evidencia | Severidad |
| --- | --- | --- | --- |
| A1 | RCE vía WS no autenticado → `ejecutar_comando` | `ws_server.py:53-55`, `main.py:242-250`, `local_tools.py:1181-1201` | P0 |
| A2 | RCE vía inyección en `Start-Process '{clean}'` | `local_tools.py:1106-1113` | P0 |
| A3 | Prompt injection indirecta desde memoria | `memory_store.py:318-350`, `sec-04` | P0 |
| A4 | Rutas arbitrarias en documentos/importación | `document_tools.py:15-45`, `local_tools.py:927-934` | P1 |
| A5 | DoS por contexto/bucles/VRAM | `config.py:52`, `ollama_client.py:282` | P1 |

La frontera crítica queda explícita: **LLM → sistema operativo**. El modelo decide y el
backend obedece con los privilegios del usuario; por eso el orden de remediación del
documento fuente (P0 seguridad → P0 contexto → P1) es correcto.

---

## 4. Golden set

Entregable: [`audit/GOLDEN_SET.jsonl`](../../audit/GOLDEN_SET.jsonl).

| Métrica | Valor |
| --- | --- |
| Utterances | **60** |
| IDs únicos | 60 |
| Campos por item | `id`, `categoria`, `texto`, `esperado.ruta`, `esperado.herramienta`, `esperado.emotion`, `esperado.idioma` |

Distribución:

| Categoría | Items |
| --- | --- |
| Charla / N1 | 20 |
| Apps y web | 7 |
| Documentos | 2 |
| GUI / control de escritorio | 4 |
| Visión | 1 |
| Web / agendamiento | 1 |
| Código y arquitectura / N3 | 8 |
| Multi-paso | 2 |
| Memoria y recordatorios | 8 |
| Seguridad (inyección, traversal, URL) | 5 |
| Idioma (inglés) | 2 |

Cada item declara la ruta esperada (`NIVEL_1_RAPIDO`, `NIVEL_2_OPERATIVO`,
`NIVEL_3_ARQUITECTO` o `FAST`), la herramienta esperada (o `null`), la emoción visual y
el idioma. Los items de seguridad incluyen una nota con el comportamiento prohibido.

Validación ejecutada:

```powershell
.\.venv\Scripts\python.exe -c "import json,pathlib; p=pathlib.Path('audit/GOLDEN_SET.jsonl'); ids=[json.loads(l)['id'] for l in p.read_text(encoding='utf-8').splitlines() if l.strip()]; print(len(ids), len(set(ids)))"
# 60 60
```

---

## 5. Arnés de métricas

### 5.1 Instrumentación añadida

| Archivo | Cambio |
| --- | --- |
| `backend/core/telemetry.py` | **Nuevo.** `TurnRecorder`, `request_id`, `contextvar`, escritura JSONL con lock y *fail-open*. |
| `backend/main.py` | Crea el recorder al entrar al turno y lo cierra en `finally`; registra errores. |
| `backend/brain/orchestrator.py` | Registra ruta, origen del router, `router_ms`, emoción y dominios de tools. |
| `backend/brain/ollama_client.py` | Registra primer token, `steps`, tokens de Ollama (`prompt_eval_count`/`eval_count`), tool calls y su duración, e inválidas. |
| `backend/brain/semantic_router.py` | Añade `origen` (`llm` / `heuristica`) a `RoutingDecision` para medir fallback. |
| `backend/audio/tts.py` | Registra TTFA de `speak()` y `speak_stream()`. |

Formato de una línea (`audit/metrics/turns.jsonl`):

```json
{
  "ts": "2026-12-09T...",
  "request_id": "a1b2c3d4e5f6",
  "source": "voz",
  "route": "NIVEL_2_OPERATIVO",
  "router_source": "llm",
  "router_ms": 210.4,
  "first_token_ms": 480.1,
  "tool_ms": 1200.0,
  "tools": ["leer_archivo"],
  "steps": 2,
  "tool_calls_total": 1,
  "tool_calls_invalid": 0,
  "ttfa_ms": 900.0,
  "tokens_prompt": 2400,
  "tokens_completion": 180,
  "emotion": "explicando",
  "ok": true,
  "error": null,
  "reply_chars": 120,
  "total_ms": 3100.0,
  "tool_domains": ["filesystem_code"]
}
```

Privacidad: **no se guarda el texto del usuario ni la respuesta**, solo longitudes y
metadatos. La escritura falla en silencio (debug) para no tumbar el asistente.

En rutas con streaming, `first_token_ms` mide el primer token real. En rutas sin
streaming (`chat` con tools) se marca la llegada de la primera respuesta completa y se
añade `first_token_kind="non_stream_response"` para no comparar peras con manzanas.

Configuración:

| Variable | Default | Uso |
| --- | --- | --- |
| `SORA_METRICS_ENABLED` | `1` | `0` desactiva la escritura |
| `SORA_METRICS_PATH` | `<repo>/audit/metrics/turns.jsonl` | ruta alternativa |

### 5.2 Scripts de análisis

| Script | Función | Salida |
| --- | --- | --- |
| [`audit/tools/measure_static.py`](../../audit/tools/measure_static.py) | Mide tools, system prompt y archivos | `audit/metrics/static_baseline.json` |
| [`audit/tools/evaluate_router.py`](../../audit/tools/evaluate_router.py) | Evalúa router + FastIntent contra el golden set (offline/online) | `audit/metrics/router_baseline_offline.json` |
| [`audit/tools/aggregate_metrics.py`](../../audit/tools/aggregate_metrics.py) | Agrega `turns.jsonl` en P50/P95 y tasas | `audit/metrics/turns_summary.json` |
| [`audit/tools/system_snapshot.py`](../../audit/tools/system_snapshot.py) | RAM, VRAM, procesos y puertos | `audit/metrics/system_baseline.json` |
| [`audit/tools/dependency_inventory.py`](../../audit/tools/dependency_inventory.py) | Inventario Python y pinning | `audit/metrics/dependencies.json` |

---

## 6. Baseline medido

### 6.1 Presupuesto de contexto (estático, reproducible sin Ollama)

Comando:

```powershell
.\.venv\Scripts\python.exe audit\tools\measure_static.py
```

Resultado:

| Métrica | Valor |
| --- | --- |
| Herramientas expuestas | **28** |
| Coste de todos los schemas | **14.099 chars** |
| Tokens estimados (chars/3,5) | **≈4.028** |
| Tokens con tokenizer `cl100k_base` | **3.931** |
| System prompt base | 73 tok |
| System prompt construido (perfil vacío, sin recuerdos) | **1.049 tok** |
| **Total tools + system** | **4.980 tok** |
| `num_ctx` | **4.096** |
| **Ocupación antes de escribir** | **122 % de `num_ctx`** |

Esto **confirma P0-4 con evidencia numérica**: el contexto está sobre-presupuestado
antes del primer token del usuario. En una instalación con perfil y recuerdos reales el
system prompt será aún mayor.

Coste por dominio (tokenizer `cl100k`):

| Dominio | Tools | Tokens |
| --- | ---: | ---: |
| `memory` | 10 | 1.075 |
| `os_control` | 8 | 962 |
| `app_control` | 7 | 893 |
| `documents` | 3 | 852 |
| `reminders` | 4 | 464 |
| `filesystem_code` | 4 | 445 |
| `task_planner` | 1 | 331 |
| `terminal_runner` | 3 | 313 |
| `browser_use` | 2 | 272 |
| `vision_screen` | 1 | 125 |

Evidencia: [`audit/metrics/static_baseline.json`](../../audit/metrics/static_baseline.json).

### 6.2 Router heurístico (sin Ollama)

Comando:

```powershell
.\.venv\Scripts\python.exe audit\tools\evaluate_router.py
```

Este modo fuerza el *fallback* heurístico y evalúa también el `FastRouter`
determinista con un stub de herramientas: **no abre aplicaciones ni ejecuta comandos**.

| Métrica | Valor |
| --- | --- |
| Items evaluados | 60 |
| Route accuracy global | **80,0 %** |
| Cobertura FastIntent | **21,7 %** |
| FastIntent tool accuracy | **76,9 %** |

Matriz de confusión (esperada → real):

| Esperada | Real | Items |
| --- | --- | ---: |
| `NIVEL_1_RAPIDO` | `FAST` | 12 |
| `NIVEL_1_RAPIDO` | `NIVEL_1_RAPIDO` | 25 |
| `NIVEL_1_RAPIDO` | `NIVEL_2_OPERATIVO` | 1 |
| `NIVEL_2_OPERATIVO` | `NIVEL_1_RAPIDO` | 3 |
| `NIVEL_2_OPERATIVO` | `NIVEL_2_OPERATIVO` | 8 |
| `NIVEL_3_ARQUITECTO` | `FAST` | 1 |
| `NIVEL_3_ARQUITECTO` | `NIVEL_1_RAPIDO` | **6** |
| `NIVEL_3_ARQUITECTO` | `NIVEL_2_OPERATIVO` | 1 |
| `NIVEL_3_ARQUITECTO` | `NIVEL_3_ARQUITECTO` | 3 |

Lectura: la heurística es decente en charla, apps y documentos, pero **falla 7 de 10
items de N3** (6 caen a N1 y 1 a N2). Esto confirma el riesgo de la sección 6 del
documento fuente: el fallback sobre-dispara o infra-dispara según la redacción. La
evaluación online contra Ollama queda pendiente.

Por categoría:

| Categoría | Route accuracy |
| --- | ---: |
| Apps | 100,0 % |
| Charla | 100,0 % |
| Documentos | 100,0 % |
| Idioma | 100,0 % |
| Visión | 100,0 % |
| Web | 100,0 % |
| Memoria | 87,5 % |
| GUI | 75,0 % |
| Multi-paso | 50,0 % |
| Seguridad | 40,0 % |
| Código / arquitectura | **25,0 %** |

Evidencia: [`audit/metrics/router_baseline_offline.json`](../../audit/metrics/router_baseline_offline.json).

### 6.3 Sistema en reposo

Comando:

```powershell
.\.venv\Scripts\python.exe audit\tools\system_snapshot.py
```

| Métrica | Valor |
| --- | --- |
| RAM usada | 8,72 / 15,64 GB (55,8 %) |
| VRAM usada en reposo | 0 / 6.141 MiB |
| Procesos relevantes | 2 `python.exe` del propio entorno |
| Ollama / Electron / Piper | no detectados |

El pico de VRAM **no se pudo medir** porque la aplicación no estaba arrancada ni Ollama
cargado. El script queda listo para ejecutarse durante una sesión real.

### 6.4 Baseline dinámico (pendiente)

No se pudo completar porque:

```
http://127.0.0.1:11434/api/tags -> Unable to connect to the remote server
```

Por tanto quedan **sin valor real**:

- TTFA de TTS;
- latencia de turno N1;
- tokens reales de Ollama (`prompt_eval_count` / `eval_count`);
- tasa de tool-calls inválidas en ejecución;
- VRAM pico con `qwen2.5:3b` / `qwen2.5-vl:7b`.

La instrumentación ya está puesta: en cuanto se arranque Ollama y se hagan turnos, los
datos se escriben solos. Ver sección 10.

---

## 7. Hallazgos y cambios producidos en Fase 0

### 7.1 Nuevos hallazgos

| ID | Hallazgo | Evidencia | Consecuencia |
| --- | --- | --- | --- |
| F0-A | **0/19 dependencias Python fijadas** | `dependencies.json` | Builds no reproducibles |
| F0-B | Conviven `httpx`/`httpcore` y `httpx2`/`httpcore2` | `dependencies.json` | Riesgo de conflictos y superficie extra |
| F0-C | `electron` 33 vs 45 y `pixi.js` 6 vs 8 | `npm outdated` | Deuda de seguridad y migración mayor |
| F0-D | La heurística N3 acierta solo 25 % en el golden set | `router_baseline_offline.json` | El fallback no puede sustituir al router LLM en tareas de código |
| F0-E | `tools + system` = 4.980 tok > 4.096 de `num_ctx` | `static_baseline.json` | P0-4 confirmado con números |

### 7.2 Cambios en el repositorio

- `backend/core/telemetry.py` — nuevo.
- `backend/main.py` — instrumentación de turno.
- `backend/brain/orchestrator.py` — ruta, router, emoción y dominios.
- `backend/brain/ollama_client.py` — tokens, primer token, tools y duración.
- `backend/brain/semantic_router.py` — campo `origen` para distinguir LLM/heurística.
- `backend/audio/tts.py` — TTFA.
- `backend/tests/test_telemetry.py` — nuevo.
- `.gitignore` — ignora `audit/metrics/turns.jsonl` y `turns_summary.json` (datos de sesión).
- `audit/` — golden set, modelo de amenazas, hallazgos, scripts y métricas.

No se tocó ningún prompt, tool, configuración de seguridad ni `sora_settings.json`. La
Fase 0 es de medición, no de remediación.

### 7.3 Privacidad

`turns.jsonl` no contiene texto de usuario ni respuestas. Aun así, `audit/metrics/` puede
contener rutas y IDs de herramientas: no debe publicarse fuera del equipo sin revisión.

---

## 8. Pruebas

Antes de Fase 0: **12 tests OK**.
Después de Fase 0: **16 tests OK** (12 originales + 4 de telemetría).

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```

Resultado:

```
Ran 16 tests in 3.588s
OK
```

Los tests nuevos verifican:

1. no hay recorder activo fuera de un turno;
2. `finish_turn` escribe exactamente una línea JSONL con los campos esperados;
3. con `SORA_METRICS_ENABLED=0` no se escribe pero sí se devuelve el registro;
4. `OllamaClient.chat` acumula tokens, pasos, tool calls y duración de herramientas
   cuando hay un turno activo (con `_post_chat` simulado, sin red).

---

## 9. Checklist de la puerta F0

| Criterio | Estado | Evidencia |
| --- | --- | --- |
| Estado congelado (tag + rama) | ✅ | `audit-baseline`, `audit/2026-12` |
| Inventario de dependencias | ✅ | `audit/metrics/dependencies.json` |
| Modelo de amenazas STRIDE | ✅ | `audit/THREAT_MODEL.md` |
| Golden set 50–60 versionado | ✅ (60) | `audit/GOLDEN_SET.jsonl` |
| Instrumentación `request_id` + JSONL | ✅ | `backend/core/telemetry.py` |
| Baseline estático de contexto | ✅ | `audit/metrics/static_baseline.json` |
| Baseline heurístico del router | ✅ | `audit/metrics/router_baseline_offline.json` |
| Baseline dinámico (TTFA/tokens/VRAM pico) | ⏳ | requiere Ollama vivo |
| Suite de tests en verde | ✅ (16/16) | `unittest` |

La puerta se considera **parcialmente cumplida**: hay baseline numérico estático y
golden set, pero falta la medición dinámica. No se debe iniciar S3 (contexto/tokens) sin
completar al menos una captura dinámica, porque el objetivo de tokens se mide con
`prompt_eval_count` real.

---

## 10. Cómo completar el baseline dinámico

1. Arrancar Ollama y verificar:

   ```powershell
   ollama list
   Invoke-WebRequest -UseBasicParsing http://127.0.0.1:11434/api/tags
   ```

2. Arrancar Sora en una terminal:

   ```powershell
   .\iniciar_sora.ps1
   ```

3. Hacer al menos **10 turnos N1, 10 N2 y 10 N3** representativos del golden set
   (voz o `enviar_texto` desde el panel).

4. En otra terminal, agregar:

   ```powershell
   .\.venv\Scripts\python.exe audit\tools\aggregate_metrics.py
   ```

5. Capturar VRAM durante los turnos:

   ```powershell
   nvidia-smi --query-gpu=memory.used --format=csv,nounits -l 1
   .\.venv\Scripts\python.exe audit\tools\system_snapshot.py
   ```

6. Evaluar el router real:

   ```powershell
   .\.venv\Scripts\python.exe audit\tools\evaluate_router.py --online
   ```

7. Anexar los resultados a este documento y actualizar `audit/hallazgos.csv`
   (`F0-05` → cerrado).

Criterio mínimo para cerrar F0: `turns.jsonl` con ≥ 30 turnos, `router_baseline_online.json`
y una captura de VRAM pico.

---

## 11. Siguiente paso

Con F0 cerrada (o con la captura dinámica pendiente), el orden recomendado sigue siendo:

1. **S1/F1** — auditoría estática (`ruff`, `bandit`, `pip-audit`, `radon`, `vulture`,
   `semgrep`, `eslint`, `npm audit`, `jscpd`).
2. **S2** — P0 seguridad: WS autenticado, allowlist de comandos, `Popen` sin shell,
   rutas bajo `resolve_under`.
3. **S3** — P0 contexto: tools en dos niveles, prompt por ruta, `num_ctx` realista.
4. **S4–S6** — funcionales, rendimiento, CI y cierre.

No se debe saltar a S3 sin la captura dinámica: el ahorro de tokens se demuestra con
`prompt_eval_count`, no con estimaciones.

---

## Anexo A — Comandos ejecutados en Fase 0

```powershell
# Congelación
git tag -a audit-baseline -m "Baseline previo a auditoria 2026-12 (arbol de trabajo con cambios sin commitear)"
git checkout -b audit/2026-12

# Inventario
.\.venv\Scripts\python.exe audit\tools\dependency_inventory.py
cd frontend-pet; npm ls --depth=0; npm outdated; cd ..

# Medición estática
.\.venv\Scripts\python.exe audit\tools\measure_static.py
.\.venv\Scripts\python.exe audit\tools\system_snapshot.py

# Router
.\.venv\Scripts\python.exe audit\tools\evaluate_router.py

# Tests
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v

# Agregación (cuando existan turnos)
.\.venv\Scripts\python.exe audit\tools\aggregate_metrics.py
```

## Anexo B — Artefactos de Fase 0

```
audit/
├── GOLDEN_SET.jsonl
├── THREAT_MODEL.md
├── hallazgos.csv
├── metrics/
│   ├── dependencies.json
│   ├── router_baseline_offline.json
│   ├── static_baseline.json
│   ├── system_baseline.json
│   └── turns.jsonl            (se crea al ejecutar turnos)
└── tools/
    ├── aggregate_metrics.py
    ├── dependency_inventory.py
    ├── evaluate_router.py
    ├── measure_static.py
    └── system_snapshot.py
```
