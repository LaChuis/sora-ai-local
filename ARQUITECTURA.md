# Arquitectura técnica de Sora AI Local

## 1. Objetivo

Sora es un asistente de escritorio local para Windows. Su diseño separa responsabilidades en tres procesos o servicios lógicos:

1. **Ollama:** inferencia de modelos locales en `127.0.0.1:11434`.
2. **Backend Python:** escucha, razonamiento, herramientas, memoria, voz y WebSocket.
3. **Electron:** avatar 3D, panel de control, atajos globales y ciclo de vida visual.

La comunicación principal entre Python y Electron es un WebSocket local en `ws://127.0.0.1:8765`. Electron también usa IPC interno entre `main.js`, `preload.js`, `renderer.js` y `control.js`.

## 2. Diagrama de componentes

```mermaid
flowchart LR
    U[Usuario] -->|voz| STT[RealtimeSTT + Whisper]
    U -->|texto| E[Electron]
    U -->|Alt+S| E

    L[iniciar_sora.ps1] --> O[Ollama :11434]
    L --> E
    L --> P[Python backend]

    E --> PET[Ventana mascota 3D]
    E --> CTRL[Panel de control]
    PET <-->|ws://127.0.0.1:8765| WS[PetWebSocketServer]
    CTRL <-->|IPC + eventos| E
    STT --> M[main.py]
    WS --> M

    M --> ORCH[CognitiveOrchestrator]
    ORCH --> FAST[FastRouter]
    ORCH --> ROUTER[SemanticRouter Nivel 0]
    ORCH --> BRAIN[OllamaClient]
    ORCH --> ARCH[ArchitectBrain Nivel 3]
    BRAIN --> O
    ROUTER --> O
    ARCH --> O
    ARCH --> API[API externa opcional]
    ARCH --> CLI[OpenCode CLI opcional]

    BRAIN --> TOOLS[LocalTools]
    TOOLS --> GUI[GUI y aplicaciones]
    TOOLS --> DOC[Documentos]
    TOOLS --> WEB[Browser-Use + Playwright]
    TOOLS --> VIS[Captura + visión]
    TOOLS --> MEM[MemoryStore]
    MEM --> FILES[(JSON + SQLite)]

    M --> TTS[PiperTTSEngine]
    TTS --> AUDIO[Audio + RMS/onsets]
    AUDIO --> WS
    WS --> PET
```

## 3. Arranque

El flujo de `iniciar_sora.ps1` es:

1. Resolver la raíz del proyecto.
2. Consultar `GET /api/tags` de Ollama.
3. Si Ollama no responde, localizar `ollama.exe`, ejecutar `ollama serve` y esperar hasta 15 segundos.
4. Detener instancias Electron previas.
5. Ejecutar `frontend-pet/node_modules/electron/dist/electron.exe`.
6. Ejecutar `.venv/Scripts/python.exe backend/main.py`.
7. Al terminar el backend, cerrar el proceso Electron creado por el lanzador.

Electron puede iniciar el backend por separado desde el panel. Antes de hacerlo comprueba si el puerto WebSocket ya está activo para evitar duplicar procesos.

```mermaid
sequenceDiagram
    participant S as Lanzador
    participant O as Ollama
    participant E as Electron
    participant P as Python
    participant W as WebSocket

    S->>O: GET /api/tags
    alt Ollama apagado
        S->>O: ollama serve
        S->>O: Reintentos de salud
    end
    S->>E: Inicia Electron
    E->>E: Crea petWindow y controlWindow
    S->>P: Ejecuta backend/main.py
    P->>W: Escucha 127.0.0.1:8765
    P->>O: Health check y precarga del modelo
    P->>P: Carga Piper, STT, guardian y heartbeat
    E->>W: Conecta la ventana del avatar
    W-->>E: Estado inicial idle
```

## 4. Backend Python

### 4.1. `main.py`

Es el punto de composición del sistema. Crea y conecta:

- `MemoryStore`.
- `ArchitectBrain`.
- `LocalTools`.
- `OllamaClient`.
- `SemanticRouter`.
- `CognitiveOrchestrator`.
- `PetWebSocketServer`.
- `PiperTTSEngine`.
- `SpeechToTextListener`.
- `SystemGuardian`.

Modelos por defecto: `qwen3:4b` para router, conversación y arquitecto local; `qwen3:8b` en equipos con 8 GB o más de VRAM; `qwen2.5vl:7b` para visión. El razonamiento interno de Qwen3 se desactiva por defecto (`think=False`) para priorizar latencia de voz. El contexto se fija en 8192 tokens en equipos altos y 6144 en medios/eco para evitar el desbordamiento de tools + system prompt detectado en la auditoría (P0-4).

También mantiene el estado de sesión:

- `wake_word_enabled`.
- `awaiting_command`.
- `mic_muted`.
- `gaming_mode`.
- `coworker_continuous_mic`.
- temporizador de ventana de seguimiento.

### 4.2. Entrada de voz y texto

```mermaid
sequenceDiagram
    participant U as Usuario
    participant S as STT
    participant M as main.py
    participant O as Orchestrator
    participant W as WebSocket
    participant T as Piper

    U->>S: Habla
    S->>M: on_speech_start
    M->>W: escuchando
    S->>M: Texto transcrito
    M->>M: Filtra silencio/alucinación/wake word
    M->>O: handle_turn(texto)
    O->>W: pensando o programando
    O->>T: Respuesta final o stream
    T->>W: nivel + onset
    W-->>U: Avatar habla y anima
    O->>W: chat_respuesta + idle
```

`extract_wake_command()` busca palabras como `sora`, `zora`, `xora`, `sohra` y `sorah`. Si el usuario solo pronuncia el nombre, se activa una ventana de seguimiento de 15 segundos.

### 4.3. Barge-in

Cuando `on_listening()` detecta voz mientras Piper está hablando:

1. Comprueba `tts.is_speaking`.
2. Ejecuta `tts.interrupt()`.
3. Publica `escuchando`.
4. Permite procesar la nueva intervención.

Esto evita que el usuario tenga que esperar a que finalice una respuesta larga.

## 5. Enrutamiento cognitivo

```mermaid
flowchart TD
    Q[Petición del usuario] --> F{FastRouter}
    F -->|Coincidencia directa| A[Ejecuta herramienta rápida]
    F -->|Sin coincidencia| R[SemanticRouter Nivel 0]
    R --> J{Ruta JSON}
    J -->|NIVEL_1_RAPIDO| N1[Ollama conversación/herramienta simple]
    J -->|NIVEL_2_OPERATIVO| N2[Ollama force_tools + fillers]
    J -->|NIVEL_3_ARQUITECTO| N3[Herramientas o ArchitectBrain]
    N1 --> OUT[Parseo emocional + TTS]
    N2 --> OUT
    N3 --> OUT
    N2 -->|Error/traceback| ESC[Escalado al arquitecto]
    N3 -->|Error/traceback| ESC
    ESC --> OUT
```

### FastRouter

`tools/fast_router.py` procesa sin LLM:

- Hora y fecha.
- Apertura de apps y URLs conocidas.
- Apertura de un sitio con navegador específico.
- Búsquedas simples de YouTube y Google.

### SemanticRouter

`brain/semantic_router.py` produce `RoutingDecision`:

```python
RoutingDecision(
    complejidad_logica=1..10,
    requiere_herramientas=["none", "documents", "browser_use", ...],
    ruta_seleccionada="NIVEL_1_RAPIDO" | "NIVEL_2_OPERATIVO" | "NIVEL_3_ARQUITECTO",
    respuesta_filler="...",
)
```

Usa atajos heurísticos para órdenes muy cortas y un fallback regex si Ollama falla.

### OllamaClient

Responsabilidades:

- Mantener historial corto.
- Ejecutar `/api/chat` síncrono o streaming.
- Enviar schemas de herramientas.
- Procesar `tool_calls` nativos.
- Recuperar llamadas JSON generadas como texto por modelos locales.
- Ejecutar hasta `max_steps` ciclos de herramientas.
- Limpiar JSON y tags internos antes de enviar la respuesta a voz.

### ArchitectBrain

Soporta tres modos:

- `local_ollama`: usa un modelo local con contexto mayor.
- `external_api`: usa una API compatible con Chat Completions si existe la variable de clave.
- `opencode_cli`: ejecuta `opencode run` en el workspace si el binario está disponible.

## 6. Herramientas

`LocalTools` define los schemas visibles para Ollama y centraliza la ejecución.

| Módulo | Responsabilidad |
| --- | --- |
| `fast_router.py` | Atajos deterministas |
| `local_tools.py` | Schemas, despacho y aplicaciones |
| `app_interaction_tools.py` | Teclado, ratón, ventanas y foco |
| `document_tools.py` | DOCX, XLSX, PDF y texto |
| `web_agent.py` | Navegación autónoma |
| `vision_mss.py` | Captura y análisis de pantalla |
| `task_planner.py` | Planes secuenciales y placeholders |
| `self_healing.py` | Prueba y corrección automática experimental |
| `system_guardian.py` | RAM, IDE, juegos y modo Gaming |
| `vram_manager.py` | Descarga de modelos Ollama |

### Seguridad de herramientas

Las herramientas pueden abrir programas, enviar teclas, escribir archivos y ejecutar PowerShell. Por ello deben mantenerse estas reglas:

- El workspace de código se valida con `Path.is_relative_to()`.
- Las acciones destructivas deben pedir confirmación humana antes de ejecutarse.
- Los formularios web deben detenerse antes del clic final.
- Las claves y contraseñas nunca deben entrar en el prompt o en la memoria persistente.
- Las ejecuciones deben registrar herramienta, argumentos, duración y resultado.

La confirmación interactiva ya está implementada para comandos peligrosos y acciones web sensibles. Sigue pendiente ampliarla a escritura de archivos, control fino de teclado/ratón y auditoría estructurada.

## 7. Audio

### STT

`audio/stt.py` encapsula RealtimeSTT:

- Modelo `small`.
- Idioma español.
- CPU e `int8` por defecto.
- Silero VAD.
- Nivel RMS del micrófono enviado como `nivel_usuario`.
- Filtro de frases alucinadas por silencio o ruido.

### TTS

`audio/tts.py` usa Piper:

1. Sintetiza en memoria.
2. Aplica pitch opcional.
3. Reproduce PCM por PyAudio.
4. Calcula RMS cada aproximadamente 50 ms.
5. Detecta onsets prosódicos.
6. Envía niveles para el lip-sync.

`speak_stream()` sintetiza frases por bloques para reducir la latencia percibida y ya se utiliza en conversaciones del Nivel 1 que no requieren herramientas. Las etiquetas emocionales iniciales se eliminan antes de enviarlas a Piper para que nunca se pronuncien como texto.

### Fillers

`FillerManager` genera audios cortos en `backend/assets/fillers/` para categorías `pensando` y `programando`. Se reproducen mientras se ejecutan tareas pesadas.

### Timbre RVC

`rvc_processor.py` contiene una interfaz experimental. El conversor actualmente funciona como placeholder y no transforma realmente el PCM. La integración completa requiere una implementación RVC compatible y pruebas de latencia/VRAM.

## 8. Memoria

### Archivos

```text
backend/memory/
  perfil_usuario.json       Perfil estructurado
  recuerdos.db              SQLite de recuerdos
  companion_state.json      Afecto, humor, energía y recuerdos clave
```

### Construcción del prompt

`MemoryStore.build_system_prompt(base_prompt, current_query)` combina:

- Prompt base de Sora.
- Estado sentimental.
- Perfil del usuario.
- Los 15 recuerdos más recientes.
- Reglas para seleccionar herramientas.
- Formato de respuesta con etiqueta emocional.

Además de los recientes, busca por palabras clave los recuerdos relacionados con la petición actual. La búsqueda usa el índice FTS5 de SQLite (BM25) con fallback por coincidencia de palabras. Las herramientas `buscar_recuerdos` y `olvidar_recuerdo` permiten consultar resultados con ID y eliminar un recuerdo concreto.

### ReminderManager

`backend/memory/reminder_manager.py` administra `recordatorios.db` (SQLite independiente) para recordatorios y ciclos Pomodoro persistentes que sobreviven a reinicios. Expone un monitor asíncrono (`monitor_loop`) conectado en `backend/main.py` que, al vencer cada temporizador, encadena automáticamente el descanso Pomodoro si aplica, publica el estado visual (`celebrando` o `alerta_sistema`) por WebSocket y reproduce el aviso por voz mediante Piper TTS. Las herramientas `crear_recordatorio`, `iniciar_pomodoro`, `listar_recordatorios` y `cancelar_recordatorio` están integradas en `LocalTools` y cuentan con atajos deterministas en `backend/tools/fast_router.py`.

### CompanionStore

Gestiona:

- Afecto de 0 a 100.
- Humor.
- Energía.
- Última interacción.
- Hasta 20 recuerdos clave de la compañera.

Cada 15 minutos puede evaluar la hora, la ventana activa y la inactividad para generar una iniciativa contextual.

## 9. Frontend Electron y avatar

### Proceso principal

`frontend-pet/main.js`:

- Crea `petWindow` transparente, sin marco y siempre visible.
- Crea `controlWindow` para el panel.
- Registra `Alt+S` globalmente.
- Arranca y detiene el backend.
- Reenvía comandos entre panel, avatar y WebSocket.
- Carga modelos VRM y animaciones mediante IPC.
- Implementa arrastre, gravedad y rebote de la ventana.

### Preload

`preload.js` expone APIs pequeñas mediante `contextBridge`, evitando habilitar Node.js directamente en los renderers. Hay dos namespaces:

- `petAPI`: avatar, estilos, archivos VRM, animaciones y eventos.
- `controlAPI`: backend, comandos, voces, estilos, logs y eventos.

### Renderizado

`renderer.js`:

- Crea escena Three.js, cámara, luces y sombra de contacto.
- Carga VRM o un avatar geométrico fallback.
- Carga VRMA, GLB y FBX.
- Retargetea Mixamo a huesos humanoides VRM.
- Procesa estados WebSocket.
- Gestiona hitboxes, headpats, arrastre y zonas anatómicas.
- Renderiza a 60 FPS durante actividad y aproximadamente 30 FPS en reposo.

### Capas de animación

1. **Vida:** respiración, peso, fidgets y gestos de reposo.
2. **Estado:** animaciones y posturas de escucha, pensamiento, emoción o programación.
3. **Audio:** boca, visemas aproximados, onsets y asentimientos al escuchar al usuario.
4. **Interacción:** mirada al cursor, headpats, cosquillas, arrastre, rotación y aterrizaje.

Los módulos principales son `vrm_animator.js`, `anim/face.js`, `anim/life.js`, `anim/body.js`, `anim/cloth.js`, `anim/audio.js` y `anim/expressions.js`.

## 10. Protocolo WebSocket

### Conexión

```text
ws://127.0.0.1:8765
```

El servidor acepta clientes Electron y envía el estado actual al conectarse. El payload es JSON UTF-8.

### Eventos del backend al frontend

| `estado` | Campos habituales | Uso |
| --- | --- | --- |
| `idle` | `texto?` | Reposo |
| `escuchando` | `texto?` | Micrófono activo |
| `pensando` | `texto?`, `user_message?` | Procesamiento |
| `pensando_arquitectura` | `texto?` | Nivel 3 |
| `programando` | `texto?` | Herramientas/código |
| `navegando_web` | `texto?` | Navegación |
| `hablando` | `texto?`, `nivel?`, `onset?` | Voz y lip-sync |
| `chat_usuario` | `texto` | Mensaje del usuario |
| `chat_respuesta` | `texto` | Respuesta final |
| `confundido` | `texto?` | Error o incertidumbre |
| `alerta_sistema` | `texto` | Alerta de RAM |
| `modo_gaming_dormida` | ninguno | Modelos descargados y asistente dormido |
| `companion_state` | `afecto`, `humor`, `energia`, `etiqueta`, `recuerdos` | Estado sentimental |

Paquetes informativos de audio del usuario usan `estado: null` y `nivel_usuario` para no cambiar la pose actual.

### Comandos del frontend al backend

```json
{"accion":"activar"}
{"accion":"mic","activo":true}
{"accion":"wake_word","activo":true}
{"accion":"gaming","activo":false}
{"accion":"cambiar_voz","voz":"es_MX-claude-high|2"}
{"accion":"enviar_texto","texto":"Abre VS Code"}
{"accion":"chat","texto":"Resume este archivo"}
{"accion":"afecto_evento","tipo":"headpat","puntos":2}
{"accion":"interaccion_anatomica","zona":"belly","reaccion":"cosquillas","puntos":1}
{"accion":"obtener_estado_waifu"}
{"accion":"guardar_recuerdo_waifu","texto":"Le gusta programar de noche"}
```

### Reglas de estado

- `estado` cambia la postura principal.
- Un paquete `hablando` con solo `nivel` no debe pisar emociones expresivas.
- `nivel` controla la envolvente de voz de Sora.
- `nivel_usuario` controla la respuesta corporal de escucha.
- `onset` marca acentos prosódicos para gestos y visemas.

## 11. IPC de Electron

### Canales principales

| Canal | Dirección | Función |
| --- | --- | --- |
| `start-backend` | renderer -> main | Inicia backend con voz y wake word |
| `stop-backend` | renderer -> main | Detiene backend |
| `send-ws-command` | control -> main -> pet | Envía comando al avatar |
| `ws-event` | pet -> main -> control | Reenvía evento del backend al panel |
| `set-ignore-mouse` | pet -> main | Alterna click-through |
| `move-pet-window` | pet -> main | Mueve ventana |
| `release-pet-window` | pet -> main | Ejecuta caída física |
| `update-pet-style` | control -> main -> pet | Actualiza estilo y cámara |
| `backend-log` | main -> control | Muestra logs |
| `backend-status` | main -> control | Estado del proceso Python |
| `hf-list-voices` | control -> main | Lista voces instaladas/catálogo |
| `hf-download-voice` | control -> main | Descarga voz de Hugging Face |

## 12. Guardianes y tareas de fondo

### SystemGuardian

Cada 15 segundos:

- Comprueba RAM y alerta sobre el umbral del 85%.
- Detecta IDE activo.
- Detecta procesos de juegos.
- Libera modelos Ollama cuando un juego pasa a primer plano.
- Activa o desactiva el modo Gaming.

### Heartbeat de compañera

Cada 15 minutos revisa:

- Madrugada y energía baja.
- Ventana de programación.
- Ventana de juego.
- Inactividad superior a tres horas.

Debe mantenerse opcional y configurable para evitar interrupciones no deseadas.

## 13. Mini-juegos y widgets: diseño propuesto

El motor todavía no existe. Se propone añadir:

```text
backend/games/
  game_manager.py
  game_store.py
  protocols.py
  games/
    piedra_papel_tijera.py
    trivia.py
    tres_en_raya.py
    memoria_gestos.py
    pomodoro_quest.py

frontend-pet/games/
  game_overlay.js
  game_overlay.css
  widgets.js
```

### Flujo sugerido

1. Usuario dice `Sora, juguemos trivia` o pulsa un botón del panel.
2. `GameManager` crea una sesión aislada con `game_id` y `session_id`.
3. El backend publica `game.started` y el frontend muestra un overlay.
4. Cada pregunta, turno o puntuación se publica como `game.updated`.
5. El frontend anima la reacción sin modificar directamente la memoria.
6. Al terminar, `game.finished` incluye resultado y recompensa limitada.
7. `GameStore` persiste puntuaciones separadas de `recuerdos.db`.

### Eventos propuestos

```json
{"estado":"game.started","juego":"trivia","session_id":"..."}
{"estado":"game.updated","juego":"trivia","pregunta":"...","opciones":["A","B","C"]}
{"estado":"game.input_required","juego":"trivia","tiempo_segundos":10}
{"estado":"game.finished","juego":"trivia","puntos":3,"afecto_delta":1}
```

### Catálogo inicial

| Juego | Mecánica | Animación o estado |
| --- | --- | --- |
| Piedra, papel o tijera | Voz o botones y poses de mano | `celebrando`, `smug`, `puchero` |
| Trivia rápida | Pregunta con tres opciones | `pensando`, `celebrando` |
| Tres en raya | Tablero clicable | Mirada al tablero y `pensando` |
| Veinte preguntas | Preguntas sí/no | `explicando` y `confundido` |
| Memoria de gestos | Repetir secuencia de poses | Guiños, saludo y sorpresa |
| Coding Sprint | Escritura temporizada | `programando` y récord WPM |
| Wordle/Ahorcado | Letras por voz o teclado | `shock_anime`, `llorar`, `celebrando` |
| Dados D20 / Micro-RPG | Decisiones y tiradas | `shock_anime` en pifia, victoria en crítico |
| Atrapa la estrella | Objetos con física de ratón | Rebote y celebración |
| Pomodoro Quest | XP por sesiones completadas | Nuevos bailes y colores |
| Ritmo de escritorio | Pulsar con audio/onsets | Bailes sincronizados |
| Caza de errores | Analizar captura de código | `explicando` |
| Sora Tamagotchi | Energía, afecto y rutinas | Cambios de humor |

### Restricciones

- Cancelación siempre disponible con `Esc` y voz.
- Sin ejecución de comandos ni escritura de archivos desde un juego.
- Recompensas limitadas y auditables.
- Pausa automática en Modo Gaming, mute o cierre del panel.
- Overlay aislado del canvas principal para no romper el click-through.

## 14. Roadmap técnico ampliado

### Robustez y seguridad

- Confirmación humana para comandos destructivos, pagos y envíos.
- Lista de comandos permitidos y denegados.
- Rate limiting de herramientas y límites de tiempo por tarea.
- Auditoría estructurada con `request_id`, herramienta, argumentos saneados y duración.
- Validación de JSON mediante modelos tipados.
- Recuperación segura ante caída de Ollama, Piper o WebSocket.

### Memoria y conocimiento

- SQLite FTS5 para recuerdos relevantes.
- Embeddings con `nomic-embed-text` local.
- RAG de carpetas seleccionadas.
- Importación/exportación cifrada.
- Versionado y eliminación selectiva de recuerdos.

### Productividad

- Recordatorios persistentes y Pomodoro con notificación hablada.
- Integración de calendario local.
- Control multimedia de Windows y audio ducking.
- Copiloto de portapapeles con `Alt+C`.
- Estadísticas privadas de productividad.

### Avatar

- Visemas derivados de fonemas reales.
- Selección de una región de pantalla con `Alt+V`.
- Webcam opcional para expresiones.
- Widgets de clima, RAM, estado y temporizadores.
- Animaciones específicas por herramienta y progreso.

### Integraciones

- Cliente MCP para herramientas externas.
- Home Assistant local.
- GitHub, Notion o calendario mediante conectores explícitos.
- Modo offline estricto que desactive toda API externa.

## 15. Pruebas recomendadas

Actualmente la validación debe complementarse con pruebas automatizadas. La suite recomendada es:

- Unitarias para `extract_wake_command`, `is_hallucination` y `FastRouter`.
- Unitarias para resolución de rutas y protección contra traversal.
- Tests de contrato para payloads WebSocket.
- Tests de fallback cuando Ollama no responde.
- Tests de memoria y migración de SQLite.
- Tests de herramientas con mocks, nunca contra el escritorio real por defecto.
- Pruebas manuales de audio, barge-in, DPI, múltiples monitores y modo Gaming.
- Prueba de carga del avatar con varios clientes WebSocket y FPS objetivo.

## 16. Riesgos conocidos

- El WebSocket local no tiene autenticación ni validación de origen todavía (Fase 1).
- El control de teclado y ratón depende del foco real de Windows.
- La navegación autónoma puede encontrar interfaces cambiantes.
- Los modelos pequeños pueden generar tool calls imperfectas.
- Ollama puede ignorar `think=false` en `qwen3:4b` (su plantilla añade `<think>` siempre). En equipos medios se recomienda `qwen3:8b` o `qwen3:4b-instruct-2507`.
- El análisis de pantalla puede consumir VRAM y memoria.
- El RVC es experimental y actualmente no realiza una conversión real.
- La lista de dependencias debe mantenerse alineada con los imports opcionales.
- El contenido de memoria es local, pero no está cifrado por defecto.
