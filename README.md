# Sora AI Local

Asistente personal y compañera de escritorio 3D **100% local** para Windows. Combina un avatar VRM interactivo en **Electron + Three.js** con un backend asíncrono en **Python** que integra reconocimiento de voz (Whisper), síntesis de voz con lip-sync (Piper TTS), modelos locales vía **Ollama**, memoria persistente en SQLite (FTS5), recordatorios/Pomodoro y automatización segura del escritorio con confirmación humana para acciones críticas.

## Requisitos previos

- **Sistema operativo:** Windows 10 / 11
- **Python:** 3.12
- **Node.js:** 18 o superior (incluye `npm`)
- **Ollama:** instalado y disponible en el sistema ([ollama.com](https://ollama.com))

## Instalación paso a paso

Ejecuta los pasos en este orden desde PowerShell en la carpeta donde quieras instalar el proyecto:

### 1. Clonar el repositorio

```powershell
git clone https://github.com/LaChuis/sora-ai-local.git
cd sora-ai-local
```

### 2. Descargar los modelos de Ollama

Todos los modelos recomendados utilizan licencia Apache 2.0 (aptos para uso personal y comercial):

```powershell
# Modelo principal ligero y rápido (~2.5 GB, recomendado por defecto)
ollama pull qwen3:4b

# Modelo de visión para captura y análisis de pantalla
ollama pull qwen2.5-vl:7b
```

(Opcional) Si cuentas con 8 GB de VRAM o más y buscas mayor razonamiento en tareas complejas:

```powershell
ollama pull qwen3:8b
```

### 3. Configurar el backend (Python)

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
```

### 4. Instalar el frontend 3D (Electron)

```powershell
cd frontend-pet
npm install
cd ..
```

### 5. Avatar 3D (opcional)

Coloca cualquier archivo `.vrm` en la carpeta `avatars/` para cargarlo automáticamente. Si la carpeta está vacía, Sora inicia con su avatar 3D integrado.

## Cómo ejecutar

Usa el lanzador unificado (inicia Ollama, la ventana del avatar 3D, el panel de control y el backend de voz):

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

## Monitor de hardware

El backend inicia automáticamente un perfilador de hardware para consultar la memoria disponible de las GPU, la RAM y los modelos activos en Ollama. En equipos NVIDIA utiliza `nvidia-smi`; si no detecta un proveedor de GPU compatible, informa el modo CPU-only y continúa monitoreando la RAM y Ollama.

El perfilador detecta si un modelo de Ollama está en GPU, CPU o repartido entre ambos. Cuando encuentra ejecución parcial o solo en CPU, emite una alerta. Es de solo lectura: no descarga ni cambia modelos. La VRAM libre se toma del driver, por lo que ya refleja el consumo de Windows y otras aplicaciones.

Consulta Ollama en `http://127.0.0.1:11434` por defecto. El intervalo de consulta cambia según haya modelos activos: 5 segundos con actividad y 30 segundos en reposo. Se puede ajustar mediante variables de entorno `SORA_HW_PROFILER_*`, entre ellas `ACTIVE_INTERVAL`, `IDLE_INTERVAL`, `GPU_INTERVAL` y `REPORT_INTERVAL`.

Los procesos externos se ejecutan sin abrir ventanas de consola. Para validar el perfilador de forma aislada:

```powershell
.\.venv\Scripts\python.exe -m unittest backend.tests.test_hardware_profiler -v
```

## Estructura del proyecto

```text
asistente/
├── iniciar_sora.bat / .ps1   # Lanzadores principales
├── backend/
│   ├── main.py               # Orquestador principal (STT, TTS, WebSocket, monitores)
│   ├── brain/                # Router cognitivo y clientes de Ollama
│   ├── audio/                # Reconocimiento (Whisper) y voz (Piper TTS)
│   ├── memory/               # Perfil, recuerdos SQLite (FTS5) y recordatorios/Pomodoro
│   ├── integrations/         # Capa de integraciones (teclas multimedia; Spotify tras flag)
│   ├── tools/                # FastRouter, herramientas locales y confirmación humana
│   ├── server/               # Servidor WebSocket (ws://127.0.0.1:8765)
│   └── tests/                # Pruebas automatizadas del backend
└── frontend-pet/             # App Electron, visor 3D VRM (Three.js) y Panel de Control
```

## Pruebas

Para verificar memoria, recordatorios, atajos rápidos, confirmaciones y WebSocket:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s backend\tests -v
```
