# Sora AI Local

Asistente personal y compañera de escritorio **100% local** para Windows. Combina un avatar VRM 3D o 2D interactivo en **Electron + Three.js** con un backend asíncrono en **Python** que integra reconocimiento de voz (Whisper), síntesis de voz con lip-sync (Piper TTS), modelos locales vía **Ollama**, memoria persistente en SQLite (FTS5), recordatorios/Pomodoro y automatización segura del escritorio con confirmación humana para acciones críticas.

## Requisitos previos

- **Sistema operativo:** Windows 10 / 11
- **Python:** 3.12
- **Node.js:** 18 o superior (incluye `npm`)
- **Ollama:** 0.9 o superior, instalado y disponible en el sistema ([ollama.com](https://ollama.com))

## Instalación paso a paso

Ejecuta los pasos en este orden desde PowerShell en la carpeta donde quieras instalar el proyecto:

### 1. Clonar el repositorio

```powershell
git clone https://github.com/LaChuis/sora-ai-local.git
cd sora-ai-local
```

### 2. Descargar los modelos de Ollama

Sora usa modelos con licencia Apache 2.0. El modelo rápido es `qwen3:4b`; si tienes 8 GB o más de VRAM puedes usar `qwen3:8b` como modelo pesado.

```powershell
ollama pull qwen3:4b
ollama pull qwen3:8b         # opcional, equipo con 8 GB+ de VRAM
ollama pull qwen2.5vl:7b     # visión de pantalla
```

Tienes un asistente que hace lo mismo después de crear el entorno virtual: `scripts\download_models.py --ollama --heavy`.

### 3. Configurar el backend (Python)

```powershell
# Si no tienes Python 3.12 instalado:
# py install 3.12

py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt

# Opcional: voces Edge-TTS / Kokoro
pip install -r backend\requirements-optional.txt

# Opcional: navegador para el agente web
playwright install chromium
```

Descarga la voz Piper (obligatoria para la voz offline):

```powershell
.\\.venv\\Scripts\\python.exe scripts\\download_models.py --piper
```

O descarga voz y modelos de Ollama de una vez:

```powershell
.\\.venv\\Scripts\\python.exe scripts\\download_models.py --all
# .\.venv\Scripts\python.exe scripts\download_models.py --all --heavy   (8 GB+ VRAM)
```

### 4. Instalar el frontend (Electron)

```powershell
cd frontend-pet
npm install
cd ..
```

### 5. Avatar (opcional)

Coloca cualquier archivo `.vrm` en la carpeta `avatars/` para cargarlo automáticamente. También puedes importar avatares 2D (PNG/WebP/GIF) o modelos Live2D desde el Panel de Control. Si no hay ningún modelo, Sora inicia con su avatar 3D integrado.

### 6. Verificar la instalación

```powershell
.\.venv\Scripts\python.exe scripts\smoke_test.py
```

El smoke test comprueba Python, configuración, Ollama, modelos, memoria SQLite, WebSocket, voz Piper y Electron. Si todo está correcto, muestra `0 fallo(s)`.

También puedes copiar `.env.example` a `.env` si necesitas sobrescribir modelos, voces o rutas sin editar `sora_settings.json`.

Si ya tenías un `sora_settings.json` con modelos `qwen2.5`, Sora los migra automáticamente a `qwen3` al arrancar y guarda la configuración actualizada.

## Cómo ejecutar

Usa el lanzador unificado (inicia Ollama, la ventana del avatar, el panel de control y el backend de voz):

```powershell
.\iniciar_sora.ps1
```

También puedes hacer doble clic en **`iniciar_sora.bat`**.

## Uso básico y atajos

- **Hablar por voz:** di *"Hey Sora"* o *"Sora"* seguido de tu petición.
- **Chat de texto:** usa la burbuja de chat junto al avatar o la pestaña *Chat* en el Panel de Control.
- **Atajos útiles:**
  - `Alt + S`: activar/desactivar micrófono continuo.
  - `1` / `2` / `3`: cambiar cámara (cuerpo completo, plano medio, rostro).
  - `R` o `0`: centrar encuadre y rotación.
  - `W`: hacer que el avatar dé un paseo por el escritorio.
  - **Arrastrar con clic izquierdo:** mover al avatar (al soltarlo cae sobre la barra de tareas).
  - **Arrastrar con clic derecho:** girar el avatar 360°.

## Estructura del proyecto

```text
sora-ai-local/
├── iniciar_sora.bat / .ps1   # Lanzadores principales
├── .env.example              # Variables de entorno opcionales
├── scripts/
│   ├── download_models.py    # Voz Piper y modelos de Ollama
│   └── smoke_test.py         # Verificación del entorno
├── backend/
│   ├── main.py               # Orquestador principal (STT, TTS, WebSocket, monitores)
│   ├── brain/                # Router cognitivo y clientes de Ollama
│   ├── audio/                # Reconocimiento (Whisper) y voz (Piper TTS)
│   ├── memory/               # Perfil, recuerdos SQLite (FTS5) y recordatorios/Pomodoro
│   ├── tools/                # FastRouter, herramientas locales y confirmación humana
│   ├── server/               # Servidor WebSocket (ws://127.0.0.1:8765)
│   ├── requirements.txt      # Dependencias base
│   ├── requirements-optional.txt
│   └── tests/                # Pruebas automatizadas del backend
└── frontend-pet/             # App Electron, visor VRM/2D/Live2D y Panel de Control
```

## Estado de la arquitectura

- **Núcleo local:** operativo (Ollama, STT, TTS, WebSocket, memoria FTS5, recordatorios y herramientas).
- **Avatar:** implementado con postura natural, manos, físicas, interacción anatómica, expresiones e idle contextual.
- **Sora 2.0:** en desarrollo (motor de personalidad, bus de plugins, MCP, Alexa/Home Assistant y `.soramod`).
- **Distribución:** pendiente (MSIX, firma, legal y Sora Hub).

## Pruebas

Para verificar memoria, recordatorios, atajos rápidos, confirmaciones y WebSocket:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```

El repositorio incluye CI en `.github/workflows/ci.yml` que compila el backend, revisa la sintaxis JavaScript y ejecuta los tests en Windows.

Para descargar los modelos 3D y 2D optimizados, solicita acceso al Drive:

https://drive.google.com/drive/folders/1CNwgHVj53orBIW22ZWH3DBU1nIH8DXxy?usp=sharing
