# Fase 1 — Auditoría estática

> **Proceso documentado de la auditoría**
> Fecha: 2026-12-09
> Rama: `audit/2026-12` · Commit de partida: `752b055`
> Documento fuente: [`docs/auditoria_y_depuracion_09122026.md`](../auditoria_y_depuracion_09122026.md)
> Estado de la fase: **cerrada**. Se ejecutaron todas las herramientas previstas,
> se registraron 11 hallazgos nuevos y **no se modificó comportamiento de producción**.
> Los P0 de seguridad y contexto siguen abiertos y se revalidaron con evidencia nueva.

---

## 1.1 Objetivo y puerta de salida

La Fase 1 debía pasar de la línea base a una **radiografía estática** del código:

1. ejecutar lint, seguridad, dependencias, complejidad, código muerto y duplicación;
2. revisar manualmente la superficie `contextBridge`/IPC de Electron;
3. contrastar los puntos calientes ya identificados en la Fase 0;
4. dejar una matriz de trazabilidad `hallazgo → evidencia → severidad → esfuerzo → dueño`.

**Puerta:** todas las herramientas ejecutadas con salida reproducible, hallazgos
con `archivo:línea`/comando y matriz actualizada. No se exige corregir en esta fase.

**Resultado:** puerta cumplida. Las herramientas externas no encontraron un P0 nuevo,
pero sí confirmaron los P0 existentes y destaparon un fallo funcional real
(`F1-01`) y dos riesgos de endurecimiento (`F1-02`, `F1-04`).

---

## 1.2 Entorno aislado y versiones

Para no contaminar `.venv` ni las dependencias del producto, la auditoría se ejecutó
en un entorno propio, ignorado por git:

```powershell
.\.venv\Scripts\python.exe -m venv .audit-venv
.\.audit-venv\Scripts\python.exe -m pip install --upgrade pip
.\.audit-venv\Scripts\python.exe -m pip install ruff bandit pip-audit radon vulture semgrep detect-secrets trufflehog
```

`.gitignore` incorpora `.audit-venv/` para que no se versione.

| Herramienta | Versión | Uso |
| --- | --- | --- |
| Python | 3.12.10 (`.venv` y `.audit-venv`) | runtime de auditoría |
| ruff | 0.17.6 | lint Python |
| bandit | 1.9.4 | seguridad Python |
| pip-audit | 2.10.1 | CVEs en dependencias Python |
| radon | 6.0.1 | complejidad y maintainability index |
| vulture | 2.16 | código muerto |
| semgrep | 1.189.0 | patrones de seguridad |
| detect-secrets | 1.5.0 | secretos |
| trufflehog | 2.2.1 (PyPI) | secretos en historial git |
| Node / npm | v24.14.1 / 11.11.0 | frontend |
| ESLint | 10.16.0 | lint JS |
| jscpd | 5.4.3 | duplicación |

> `trufflehog` 2.2.1 es la versión que distribuye PyPI y es antigua. Se usó con
> `--repo_path` y se documenta su ruido en la sección 1.4.7. La recomendación es
> migrar a la binaria v3 en CI.

---

## 1.3 Método y reproducibilidad

Se añadió un runner para las herramientas de backend/CLI, que guarda la salida cruda
y **nunca aborta la fase** si una herramienta falla. Las herramientas de frontend
(ESLint, `npm audit`, jscpd) se ejecutaron con los comandos de la sección 1.11 y sus
salidas viven en el mismo directorio:

- [`audit/tools/run_static_audit.py`](../../audit/tools/run_static_audit.py)
- [`audit/tools/summarize_static_audit.py`](../../audit/tools/summarize_static_audit.py)
- [`audit/tools/update_findings_fase1.py`](../../audit/tools/update_findings_fase1.py)

Comando principal:

```powershell
$env:PYTHONIOENCODING='utf-8'
.\.audit-venv\Scripts\python.exe audit\tools\run_static_audit.py
.\.venv\Scripts\python.exe audit\tools\summarize_static_audit.py
.\.venv\Scripts\python.exe audit\tools\update_findings_fase1.py
```

Salidas crudas en `audit/reports/fase1/` y resumen agregado en
[`audit/metrics/static_audit_fase1.json`](../../audit/metrics/static_audit_fase1.json).

### 1.3.1 Incidencias del primer intento

El proceso se documenta completo porque el primer runner falló y hubo que corregirlo:

| Incidencia | Causa | Corrección |
| --- | --- | --- |
| `semgrep --config auto --metrics off` falla | Semgrep exige métricas para construir `auto` | Usar packs explícitos `p/python` + `p/security-audit` con `--metrics off` |
| `detect-secrets --all-files` se colgó | Escaneó `node_modules`/`.venv` al no aplicar bien las exclusiones | Escanear solo archivos rastreados por git y excluir `package-lock.json` |
| `trufflehog` sin `git_url` | La CLI 2.x exige el argumento posicional aunque se use `--repo_path` | Pasar `--repo_path . "file://."` y guardar JSONL |
| El runner abortaba si una herramienta fallaba | No había `try/except` por herramienta | Cada ejecución registra `rc`, `error`, duración y sigue |

El manifiesto final [`audit/reports/fase1/run_manifest.json`](../../audit/reports/fase1/run_manifest.json)
conserva comando, código de salida, duración y validez del JSON de cada herramienta
de backend/CLI.
El error original de Semgrep queda como evidencia en
[`semgrep_first_attempt.stderr.txt`](../../audit/reports/fase1/semgrep_first_attempt.stderr.txt).

---

## 1.4 Resultados por herramienta

### 1.4.1 Ruff — 101 hallazgos

Evidencia: [`audit/reports/fase1/ruff.json`](../../audit/reports/fase1/ruff.json) y
[`ruff_statistics.txt`](../../audit/reports/fase1/ruff_statistics.txt).

| Regla | Cantidad | Lectura |
| --- | ---: | --- |
| `BLE001` blind-except | 30 | excepciones demasiado amplias |
| `I001` unsorted-imports | 14 | ruido mecánico |
| `FURB167` regex-flag-alias | 13 | ruido mecánico |
| `F401` unused-import | 11 | código muerto |
| `S110` try-except-pass | 10 | errores silenciados |
| `RUF100` unused-noqa | 7 | supresiones obsoletas |
| `PLW1510` subprocess-run-without-check | 5 | no se revisa el resultado |
| `PIE810` | 3 | simplificación |
| `F823` undefined-local | **1** | **bug real, ver F1-01** |
| Otras (`UP017`, `UP035`, `PLR1730`, `PERF102`, `SIM117`, `UP037`, `UP041`) | 1 c/u | ruido |

Archivos con más hallazgos:

| Archivo | Hallazgos |
| --- | ---: |
| `backend/tools/document_tools.py` | 17 |
| `backend/tools/local_tools.py` | 16 |
| `backend/tools/confirmation_manager.py` | 14 |
| `backend/tools/app_interaction_tools.py` | 11 |
| `backend/audio/rvc_processor.py` | 4 |
| `backend/audio/tts.py` | 4 |

**Lectura:** 48 hallazgos son auto-corregibles con `--fix` (4 requieren `--unsafe-fixes`). Los importantes no
son los de estilo, sino los `BLE001`/`S110`: hay errores que se tragan sin log,
lo que explica por qué algunos fallos de herramientas solo se ven como “no encontrado”.
Ejemplos:

- `backend/brain/ollama_client.py:251` — `try/except/pass`
- `backend/core/environment.py:49,127` — `try/except/pass`
- `backend/main.py:46` — `try/except/pass`
- `backend/memory/companion_store.py:157` — `try/except/pass`
- `backend/tools/app_interaction_tools.py:43,133` — `try/except/pass`
- `backend/tools/local_tools.py:1126,1133` — `try/except/pass`

### 1.4.2 Bandit — 42 avisos LOW, 0 HIGH/MEDIUM

Evidencia: [`audit/reports/fase1/bandit.json`](../../audit/reports/fase1/bandit.json).

| Métrica | Valor |
| --- | ---: |
| Resultados | 42 |
| Severidad HIGH | 0 |
| Severidad MEDIUM | 0 |
| Severidad LOW | 42 |
| Confianza HIGH | 36 |
| Confianza MEDIUM | 6 |

| Test | Cantidad | Significado |
| --- | ---: | --- |
| `B603` subprocess call | 12 | ejecución de procesos; revisar entrada |
| `B110` try/except/pass | 10 | errores silenciados |
| `B404` import subprocess | 6 | superficie de ejecución |
| `B606` start process without shell | 5 | ejecución directa |
| `B607` partial executable path | 4 | depende de `PATH` |
| `B311` random | 2 | no criptográfico (esperado en fillers) |
| `B101` assert | 2 | solo en tests |
| `B105` hardcoded password | 1 | falso positivo (`non_stream_response`) |

**Lectura:** Bandit no añade un P0 nuevo, pero confirma que la superficie de
`subprocess` está concentrada en `local_tools.py`, `app_interaction_tools.py`,
`system_guardian.py`, `document_tools.py` y `environment.py`. Los `B603`/`B607`
refuerzan P0-1 y P0-3. Los `B110` coinciden con los `S110` de Ruff.

### 1.4.3 pip-audit — 121 dependencias, 0 vulnerabilidades

Evidencia: [`audit/reports/fase1/pip_audit.json`](../../audit/reports/fase1/pip_audit.json).

| Métrica | Valor |
| --- | ---: |
| Dependencias resueltas | 121 |
| Dependencias con CVE | 0 |
| Fixes sugeridos | 0 |

**Lectura:** buena noticia puntual, pero **no demuestra reproducibilidad**: el
resultado se calculó sobre el entorno actual y `backend/requirements.txt` sigue con
0/19 requisitos fijados (P2-03). Mañana una resolución distinta puede cambiar el
resultado. Hay que fijar versiones y repetir en CI.

### 1.4.4 Radon — complejidad y maintainability

Evidencia: [`radon_cc.json`](../../audit/reports/fase1/radon_cc.json) y
[`radon_mi.json`](../../audit/reports/fase1/radon_mi.json).

Complejidad ciclomática (263 bloques):

| Rango | Bloques |
| --- | ---: |
| A (1–5) | 202 |
| B (6–10) | 34 |
| C (11–20) | 17 |
| D (21–30) | 5 |
| E (31–40) | 3 |
| F (41+) | 2 |

Top 10 por complejidad:

| CC | Rango | Ubicación | Función |
| ---: | :---: | --- | --- |
| 58 | F | `backend/tools/fast_router.py:36` | `try_fast_intent` |
| 53 | F | `backend/tools/local_tools.py:867` | `execute` |
| 37 | E | `backend/tools/extract_unitypackage.py:25` | `extract_unitypackage` |
| 34 | E | `backend/tools/local_tools.py:1039` | `_open_app` |
| 31 | E | `backend/brain/ollama_client.py:287` | `chat` |
| 28 | D | `backend/brain/orchestrator.py:112` | `handle_turn` |
| 28 | D | `backend/tools/document_tools.py:48` | `crear_documento_word` |
| 27 | D | `backend/tools/document_tools.py:232` | `leer_documento_completo` |
| 25 | D | `backend/tools/app_interaction_tools.py:17` | `enfocar_ventana` |
| 21 | D | `backend/main.py:63` | `run_assistant` |

Maintainability Index (48 archivos): 47 en A y **1 en C**:
`backend/tools/local_tools.py` con **MI 6.0**. Los siguientes peores son
`ollama_client.py` (21.4), `main.py` (24.1), `memory_store.py` (28.3) y
`config.py` (32.3).

**Lectura:** `local_tools.py` es el punto más frágil del backend: mezcla
ejecución de procesos, rutas, apps, memoria y comandos. `fast_router.try_fast_intent`
y `ollama_client.chat` son también candidatos claros a extracción y tests por rama.

### 1.4.5 Vulture — 5 imports muertos

Evidencia: [`vulture.txt`](../../audit/reports/fase1/vulture.txt).

```text
backend/tools/document_tools.py:5: unused import 'csv' (90% confidence)
backend/tools/document_tools.py:58: unused import 'Inches' (90% confidence)
backend/tools/document_tools.py:60: unused import 'OxmlElement' (90% confidence)
backend/tools/document_tools.py:61: unused import 'qn' (90% confidence)
backend/tools/local_tools.py:23: unused import 'obtener_estado_pantalla' (90% confidence)
```

Ruff detecta 11 `F401`; Vulture solo reporta los de alta confianza. La diferencia
es esperable: Ruff incluye imports usados solo en anotaciones o reexportados.
**Lectura:** deuda menor, pero conviene limpiar para que el lint sea señal y no ruido.

### 1.4.6 Semgrep — 0 resultados con packs explícitos

Evidencia: [`semgrep.json`](../../audit/reports/fase1/semgrep.json).

Comando final:

```powershell
.\.audit-venv\Scripts\semgrep.exe `
  --config p/python --config p/security-audit `
  --json --quiet --metrics off `
  --exclude backend/tests --exclude audit backend
```

Resultado: **0 hallazgos** en 46 archivos escaneados.

**Lectura:** es una señal buena, no una prueba de ausencia. Los packs genéricos no
conocen el contrato LLM→tool ni la lógica de confirmaciones; por eso la revisión
manual de la sección 1.5 es imprescindible. Además, `--config auto` no es compatible
con `--metrics off`; si se quiere usar `auto`, hay que aceptar métricas o usar un
config versionado.

### 1.4.7 Secretos — 0 reales, 8 falsos positivos

#### detect-secrets

Evidencia: [`detect_secrets.json`](../../audit/reports/fase1/detect_secrets.json).

| Archivo:línea | Texto | Veredicto |
| --- | --- | --- |
| `backend/core/settings.py:56` | `"api_key_env": "DEEPSEEK_API_KEY"` | falso positivo: nombre de variable de entorno |
| `backend/tools/web_agent.py:41` | `api_key="ollama"` | falso positivo: clave dummy del endpoint local |

#### trufflehog

Evidencia: [`trufflehog.jsonl`](../../audit/reports/fase1/trufflehog.jsonl).

| Archivo | Hallazgos | Veredicto |
| --- | ---: | --- |
| `README.md` | 1 | URL de Google Drive de alta entropía, no es credencial |
| `frontend-pet/vendor/live2dcubismcore.min.js` | 1 | JS minificado del SDK, entropía normal |
| `frontend-pet/package-lock.json` | 4 | hashes `integrity` de npm, no son secretos |

**Lectura:** no hay secretos reales en el historial escaneado. El ruido es alto por
usar trufflehog 2.x con `--entropy` sobre `package-lock.json` y vendor minificado.
Recomendación: migrar a trufflehog v3, excluir `package-lock.json`/vendor y versionar
un `.detect-secrets.baseline` con allowlist explícita.

### 1.4.8 ESLint — 56 avisos

Evidencia: [`eslint.json`](../../audit/reports/fase1/eslint.json).
Configuración de auditoría: [`eslint.config.mjs`](../../audit/reports/fase1/eslint.config.mjs).

| Regla | Mensajes |
| --- | ---: |
| `no-empty` | 48 |
| `no-unused-vars` | 8 |
| **Total** | **56** |

Se escanearon 19 archivos JS (sin `node_modules`, vendor ni animaciones de assets).
Ejemplos:

- `frontend-pet/main.js:706` — `catch {}` vacío al autogenerar settings.
- `frontend-pet/control.js:230,244,252` — errores de WebSocket silenciados.
- `frontend-pet/renderer.js` — múltiples `catch {}` en carga de assets.
- `frontend-pet/anim/live2d.js` — 20 bloques vacíos.
- Variables muertas: `control.js`/`renderer.js` con estado que ya no se usa.

**Lectura:** no hay errores de sintaxis ni de seguridad directa. El patrón dominante
es “fallar en silencio”, que oculta problemas de carga de avatar, WebSocket o settings.
La configuración usada es **solo para auditoría**; el proyecto no tiene ESLint
versionado, así que esto también es deuda P2.

### 1.4.9 npm audit — 6 vulnerabilidades (2 critical, 2 high, 2 moderate)

Evidencia: [`npm_audit.json`](../../audit/reports/fase1/npm_audit.json).

| Paquete | Severidad | Tipo | Rango afectado | Fix sugerido |
| --- | --- | --- | --- | --- |
| `electron` | high | directa | `<=42.11.15` / 43 betas | 45.7.0 (major) |
| `extract-zip` | high | transitiva | `*` | vía electron 45.7.0 |
| `pixi-live2d-display` | critical | directa | `0.4.0-beta – 0.4.0` | 0.3.1 (major/downgrade) |
| `gh-pages` | critical | transitiva | `<=6.1.1` | vía pixi-live2d-display 0.3.1 |
| `glob` | moderate | transitiva | `<=14.0.5` | vía pixi-live2d-display 0.3.1 |
| `globby` | moderate | transitiva | `<=10.0.2` | vía pixi-live2d-display 0.3.1 |

**Lectura:** Electron 33.4.11 acumula advisories de RCE/UAF que ya están corregidos
en versiones modernas. `pixi-live2d-display@0.4.0` arrastra `gh-pages` con prototype
pollution crítica (principalmente cadena de build). El “fix” de npm para
`pixi-live2d-display` es bajar a 0.3.1, lo que puede romper Live2D: hay que evaluar
un override de `gh-pages`/`globby` o una alternativa antes de aceptar el downgrade.

### 1.4.10 jscpd — 16 clones, 0,66 % de líneas duplicadas

Evidencia: [`jscpd-report.json`](../../audit/reports/fase1/jscpd-report.json).

| Métrica | Valor |
| --- | ---: |
| Archivos analizados | 63 |
| Líneas | 23.765 |
| Clones | 16 |
| Líneas duplicadas | 156 |
| Tokens duplicados | 1.099 |
| Porcentaje de líneas | **0,66 %** |

Top clones:

| Tokens | Líneas | Ubicación A | Ubicación B |
| ---: | ---: | --- | --- |
| 108 | 10 | `renderer.js:426` | `renderer.js:440` |
| 100 | 7 | `anim/avatar2d.js:180` | `anim/live2d.js:765` |
| 79 | 8 | `anim/live2d.js:810` | `anim/live2d.js:849` |
| 78 | 20 | `anim/live2d.js:104` | `anim/live2d.js:132` |
| 73 | 10 | `main.js:597` | `main.js:623` |
| 71 | 7 | `vrm_animator.js:1307` | `vrm_animator.js:4093` |
| 70 | 11 | `vrm_animator.js:4508` | `vrm_animator.js:4726` |
| 64 | 11 | `server/ws_server.py:62` | `server/ws_server.py:82` |

**Lectura:** el porcentaje global es bajo, pero está concentrado en los renderers
2D/3D/Live2D y en el arrastre de ventana. Ahí una corrección se aplica en un sitio y
se olvida en el otro. No es el problema principal; es deuda P2.

---

## 1.5 Revisión manual de `contextBridge` e IPC

### 1.5.1 Lo que está bien

`frontend-pet/main.js` crea las ventanas con:

```js
contextIsolation: true,
nodeIntegration: false,
```

en `main.js:443-445` y `main.js:478-481`. `preload.js` expone APIs acotadas con
`contextBridge` en lugar de `window.require`. Esa base es correcta y hay que
preservarla.

### 1.5.2 Hallazgo F1-02 — rutas arbitrarias en IPC

`preload.js` expone funciones que reciben una ruta cruda del renderer:

- `readVrmFile(filePath)` — `preload.js:11`
- `readAnimationFile(filePath)` — `preload.js:19`
- `load3dAssetInfo(filePath)` — `preload.js:12`
- `load2dAvatar(filePath)` — `preload.js:13`
- `loadLive2dModel(filePath)` — `preload.js:14`

En el proceso principal:

```js
// frontend-pet/main.js:1106-1108
ipcMain.handle("read-animation-file", (_e, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath);
});
```

`read-vrm-file` es menos directo, pero también termina leyendo una ruta arbitraria
si existe (`main.js:1061-1076`). No hay `path.resolve` + comprobación de prefijo,
allowlist de extensiones ni límite de tamaño.

**Impacto:** si el renderer se compromete (avatar/modelo malicioso, dependencia
comprometida o un futuro XSS), el atacante puede leer cualquier archivo del usuario
y exfiltrarlo por el WebSocket. `contextIsolation` no protege de una API que
deliberadamente acepta rutas absolutas.

**Remediación:** canonicalizar con `path.resolve`, exigir que el resultado empiece
por `avatars/` o `animations/`, validar extensión y tamaño, y no aceptar rutas
arbitrarias desde el renderer. Para archivos elegidos por el usuario, usar el
`dialog` y devolver un identificador opaco.

### 1.5.3 Hallazgo F1-03 — falta CSP

Ni `frontend-pet/index.html` ni `frontend-pet/control.html` declaran
`Content-Security-Policy`. Cargan scripts locales e importmap, y estilos inline.
No se encontró `webSecurity: false`, lo cual es bueno, pero no hay defensa en
profundidad si aparece un XSS. Combinado con `--no-sandbox` (P0-5), la escalada
sería más fácil.

**Remediación:** añadir CSP estricta, por ejemplo:

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self';
               script-src 'self';
               style-src 'self' 'unsafe-inline';
               img-src 'self' data: blob:;
               connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*;
               object-src 'none'; base-uri 'none'; frame-ancestors 'none'">
```

Ajustar `script-src` si Three.js/Pixi requieren `unsafe-eval`; idealmente eliminar
esa necesidad.

### 1.5.4 Revalidación de P0-2 — WebSocket sin autenticación ni Origin

`backend/server/ws_server.py:54`:

```python
self._server = await websockets.serve(self._handler, self.cfg.host, self.cfg.port)
```

No hay `origins`, token de arranque ni comprobación de `Origin`. El handler acepta
cualquier JSON y lo pasa a `_on_client_command` (`ws_server.py:34-49`). En
`backend/main.py:243-250`, la acción `enviar_texto` dispara `process_user_turn`, es
decir, el pipeline completo del LLM y sus tools. También existen `confirmar_accion`
y `activar`.

El frontend se conecta directamente:

- `frontend-pet/control.js:232` — `new WebSocket(runtimeWsUrl)`
- `frontend-pet/renderer.js:1294` — `new WebSocket(WS_URL)`

**Impacto:** cualquier página web abierta en el navegador puede intentar
`ws://127.0.0.1:8765` y enviar `{"accion":"enviar_texto","texto":"..."}`. WebSocket
no está sujeto a CORS; el origen no se valida. Esto mantiene P0-2 como el riesgo
más alto del proyecto.

**Remediación:** token efímero generado al arrancar y pasado al frontend por un canal
de confianza; validar `Origin`; bind explícito a `127.0.0.1`; `max_size`; y
confirmación explícita para acciones peligrosas.

### 1.5.5 Revalidación de P0-1/P0-3 — ejecución de comandos

Bandit marca `B603`/`B607` en `backend/tools/local_tools.py:1057,1069,1093,1096,1106,1124,1186`.
La revisión manual confirma:

- `_open_app` termina en
  `subprocess.run(["powershell", ..., f"Start-Process '{clean}'"], ...)`
  (`local_tools.py:1106`) — interpolación directa de texto del LLM/usuario.
- `_run_command` ejecuta `powershell -Command <cmd>` con el comando completo
  (`local_tools.py:1186`), sin allowlist.

No hay cambios respecto a Fase 0: siguen siendo P0. La única novedad es que ahora
hay evidencia de herramienta y de revisión manual, no solo lectura de código.

### 1.5.6 Hallazgo F1-01 — `UnboundLocalError` silenciado

`backend/tools/app_interaction_tools.py`:

```python
import subprocess            # línea 10 (módulo)

def enfocar_ventana(...):
    ...
    subprocess.Popen([p], shell=False)   # línea 37
    ...
    except Exception as exc:
        ...
        try:
            import subprocess            # línea 62
            res = subprocess.run(...)    # línea 75
```

El `import subprocess` de la línea 62 convierte `subprocess` en variable **local**
de toda la función. Por eso la línea 37 lanza `UnboundLocalError`, que es capturado
por el `except Exception: pass` de la línea 43 y **se traga**. Resultado: si
`pygetwindow` importa correctamente (está instalado), el fallback para abrir una
aplicación que no está abierta nunca se ejecuta; el usuario recibe “No se encontró
ninguna ventana…” aunque la app esté instalada.

Evidencia:

- `ruff` regla `F823` en `backend/tools/app_interaction_tools.py:37`.
- `dis` muestra `LOAD_FAST_CHECK 10 (subprocess)` antes de cualquier `IMPORT_NAME`;
  salida en [`audit/reports/fase1/f823_dis.txt`](../../audit/reports/fase1/f823_dis.txt).
- `pygetwindow` está instalado en `.venv`, así que la rama es alcanzable.

**Remediación:** eliminar el `import subprocess` local de la línea 62 y usar el
import de módulo. Añadir un test que simule una ventana ausente y verifique que se
intenta abrir la app. Es un cambio de una línea, pero requiere test de regresión.

---

## 1.6 Matriz de trazabilidad

### 1.6.1 Hallazgos nuevos de Fase 1

| ID | Título | Sev. | Evidencia | Esfuerzo | Estado |
| --- | --- | :---: | --- | :---: | --- |
| F1-01 | `UnboundLocalError` oculto en `enfocar_ventana` | P1 | `app_interaction_tools.py:37,62`; Ruff F823; `f823_dis.txt` | S | Abierto |
| F1-02 | Lectura arbitraria de archivos desde IPC | P1 | `preload.js:11,19`; `main.js:1061-1076,1106-1108` | M | Abierto |
| F1-03 | Sin CSP en ventanas Electron | P2 | `index.html`; `control.html` | S | Abierto |
| F1-04 | Dependencias frontend con CVEs | P1 | `npm_audit.json`: 6 (2 critical/2 high/2 moderate) | L | Abierto |
| F1-05 | Deuda de lint Python (101 Ruff) | P2 | `ruff_statistics.txt` | M | Abierto |
| F1-06 | Complejidad alta en rutas críticas | P2 | `radon_cc.json` / `radon_mi.json` | L | Abierto |
| F1-07 | Duplicación frontend | P2 | `jscpd-report.json`: 16 clones, 0,66 % | M | Abierto |
| F1-08 | Lint JS: 48 bloques vacíos, 8 vars muertas | P2 | `eslint.json` | S | Abierto |
| F1-09 | Escaneo de secretos sin hallazgos reales | Info | `detect_secrets.json`; `trufflehog.jsonl` | S | Cerrado |
| F1-10 | pip-audit y semgrep sin hallazgos | Info | `pip_audit.json`; `semgrep.json` | S | Cerrado |
| F1-11 | Bandit sin HIGH/MEDIUM | Info | `bandit.json`: 42 LOW | S | Cerrado |

La tabla completa, con impacto, causa raíz, remediación y test propuesto, está en
[`audit/hallazgos.csv`](../../audit/hallazgos.csv) (40 filas: 29 previas + 11 nuevas).

### 1.6.2 Hallazgos previos revalidados

| ID | Evidencia nueva de Fase 1 | Estado |
| --- | --- | --- |
| P0-1 | Bandit `B603`/`B607` + revisión de `local_tools.py:1106` | Abierto |
| P0-2 | `ws_server.py:54` sin `origins`/token; `main.py:243-250`; `control.js:232`/`renderer.js:1294` | Abierto |
| P0-3 | `_run_command` con PowerShell libre (`local_tools.py:1186`) | Abierto |
| P0-5 | `main.js:10` `appendSwitch("no-sandbox")` | Abierto |
| P2-03 | `pip-audit` 121/0 pero `requirements.txt` 0/19 pinneado; `npm audit` 6 CVEs | Abierto |
| P2-06 | Vulture 5 imports muertos / Ruff 11 `F401` | Abierto |

**No se cerró ningún P0.** La fase estática no cambia el orden obligatorio:
P0 seguridad → P0 contexto → P1 funcionales → P1 rendimiento → P2 deuda.

---

## 1.7 Pruebas y regresión

Comando:

```powershell
$env:PYTHONPATH='backend'
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```

Resultado: **16/16 OK**.

```text
Ran 16 tests in 3.085s
OK
```

> En PowerShell el comando puede devolver `Exit code: 1` porque `unittest` escribe
> parte del progreso por `stderr` y PowerShell lo interpreta como error. El
> resultado real es `OK`; no hay fallos.

No se tocó código de producción en Fase 1. Solo se añadieron artefactos de auditoría,
el entorno `.audit-venv` (ignorado) y scripts de medición. Los tests siguen verdes.

---

## 1.8 Interpretación y prioridad

1. **No hay un P0 nuevo**, pero los cuatro P0 de seguridad/contexto siguen abiertos.
   El más grave sigue siendo P0-2: WebSocket local sin autenticación ni Origin.
2. **F1-01 es el hallazgo funcional más rentable**: una línea, un test, y arregla un
   fallback que hoy falla en silencio. Debería entrar en el primer sprint de fixes.
3. **F1-02 y F1-04 son seguridad de defensa en profundidad**: no son RCE directos,
   pero amplían mucho el impacto de un renderer comprometido o de un Electron viejo.
4. **La deuda P2 es grande pero mecánica**: 48 fixes automáticos de Ruff, 48 bloques
   vacíos de ESLint y 5 imports muertos. El valor está en convertir esto en un gate
   de CI, no en corregirlo a mano una vez.
5. **La calidad estática es aceptable**: Semgrep 0, pip-audit 0, Bandit 0 HIGH/MEDIUM.
   El problema del proyecto no es “código obviamente vulnerable” según reglas
   genéricas, sino arquitectura de confianza (LLM→tools, WS, IPC) y deuda estructural.

---

## 1.9 Limitaciones de la fase

- **Semgrep** usó packs genéricos; no modela el contrato LLM→tool ni la lógica de
  confirmaciones. 0 hallazgos no equivale a “sin vulnerabilidades”.
- **trufflehog 2.2.1** es antiguo y ruidoso; escanea todas las ramas y marca hashes
  de `package-lock.json`. Migrar a v3 antes de meterlo en CI.
- **ESLint** se ejecutó con una configuración de auditoría, no con la configuración
  del proyecto (no existe). Los 56 avisos son una línea base, no un estándar.
- **npm audit** incluye dependencias de build y transitivas; la severidad de
  `pixi-live2d-display`/`gh-pages` no implica explotación en runtime.
- **No se aplicaron fixes.** Fase 1 es diagnóstico; los cambios van en el sprint de
  corrección para no mezclar auditoría con comportamiento.

---

## 1.10 Próximos pasos (Fase 2)

La Fase 2 es dinámica y debe atacar lo que el análisis estático no puede probar:

1. **Baseline real con Ollama** (pendiente F0-05): TTFA, tokens, tool-calls inválidas,
   VRAM pico, latencia por etapa.
2. **Prueba de P0-2 desde un origen no confiable**: abrir una página local y enviar
   `enviar_texto`/`confirmar_accion` al WS; verificar que hoy se acepta.
3. **Path traversal en tools**: `abrir_aplicacion`, `documentos`, `importar_memoria`,
   y el IPC `read-animation-file` con una ruta fuera del workspace.
4. **Concurrencia**: recordatorio/heartbeat durante un turno; confirmación por voz
   vs. panel; SQLite bloqueada.
5. **Inyección de fallos**: matar Ollama, borrar modelo, ocupar 8765, denegar micrófono,
   cortar WebSocket, matar Piper.
6. **Carga**: 2 clientes WS + 20 msg/s de `nivel`/`nivel_usuario`.

Antes de Fase 2 conviene decidir si se corrige F1-01 (S) y si se añade el gate de
Ruff/ESLint, porque ambos reducen ruido para las pruebas dinámicas.

---

## 1.11 Comandos reproducibles

```powershell
# 1. Entorno aislado
.\.venv\Scripts\python.exe -m venv .audit-venv
.\.audit-venv\Scripts\python.exe -m pip install --upgrade pip
.\.audit-venv\Scripts\python.exe -m pip install ruff bandit pip-audit radon vulture semgrep detect-secrets trufflehog

# 2. Auditoría completa
$env:PYTHONIOENCODING='utf-8'
.\.audit-venv\Scripts\python.exe audit\tools\run_static_audit.py

# 3. Resumen y matriz
.\.venv\Scripts\python.exe audit\tools\summarize_static_audit.py
.\.venv\Scripts\python.exe audit\tools\update_findings_fase1.py

# 4. Frontend
npx --yes eslint --config audit/reports/fase1/eslint.config.mjs --format json frontend-pet
npx --yes jscpd backend frontend-pet `
  --ignore "**/node_modules/**,**/.venv/**,**/.audit-venv/**,**/audit/**,**/package-lock.json,**/backend/memory/**" `
  --reporters json --output audit/reports/fase1 --silent

# 5. npm audit (desde frontend-pet)
npm audit --json | Out-File -Encoding utf8 ..\audit\reports\fase1\npm_audit.json

# 6. Tests
$env:PYTHONPATH='backend'
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```

---

## 1.12 Artefactos de la fase

| Artefacto | Contenido |
| --- | --- |
| [`audit/reports/fase1/run_manifest.json`](../../audit/reports/fase1/run_manifest.json) | comandos, rc, duración y validez de cada herramienta |
| [`ruff.json`](../../audit/reports/fase1/ruff.json) / [`ruff_statistics.txt`](../../audit/reports/fase1/ruff_statistics.txt) | 101 hallazgos y resumen por regla |
| [`bandit.json`](../../audit/reports/fase1/bandit.json) | 42 avisos LOW |
| [`pip_audit.json`](../../audit/reports/fase1/pip_audit.json) | 121 deps, 0 CVEs |
| [`radon_cc.json`](../../audit/reports/fase1/radon_cc.json) / [`radon_mi.json`](../../audit/reports/fase1/radon_mi.json) | complejidad y MI |
| [`vulture.txt`](../../audit/reports/fase1/vulture.txt) | 5 imports muertos |
| [`semgrep.json`](../../audit/reports/fase1/semgrep.json) | 0 resultados en 46 archivos |
| [`detect_secrets.json`](../../audit/reports/fase1/detect_secrets.json) | 2 falsos positivos |
| [`trufflehog.jsonl`](../../audit/reports/fase1/trufflehog.jsonl) | 6 falsos positivos de entropía |
| [`eslint.json`](../../audit/reports/fase1/eslint.json) / [`eslint.config.mjs`](../../audit/reports/fase1/eslint.config.mjs) | 56 avisos JS y configuración usada |
| [`npm_audit.json`](../../audit/reports/fase1/npm_audit.json) | 6 vulnerabilidades npm |
| [`jscpd-report.json`](../../audit/reports/fase1/jscpd-report.json) | 16 clones, 0,66 % |
| [`f823_dis.txt`](../../audit/reports/fase1/f823_dis.txt) | evidencia bytecode de F1-01 |
| [`audit/metrics/static_audit_fase1.json`](../../audit/metrics/static_audit_fase1.json) | resumen agregado |
| [`audit/hallazgos.csv`](../../audit/hallazgos.csv) | matriz de 40 hallazgos (29 previos + 11 nuevos) |
| [`audit/tools/run_static_audit.py`](../../audit/tools/run_static_audit.py) | runner reproducible |
| [`audit/tools/summarize_static_audit.py`](../../audit/tools/summarize_static_audit.py) | agregador |
| [`audit/tools/update_findings_fase1.py`](../../audit/tools/update_findings_fase1.py) | actualización idempotente de la matriz |
