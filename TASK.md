# Plan de implementación — KAN-1

**Tarea:** Monitoreo de hardware y cálculo de VRAM disponible  
**Fecha:** 2026-12-21  
**Estado:** Implementado y validado  
**Repositorio:** Sora AI Local (`maxDev`)

## Objetivo

Medir la memoria de video y RAM disponibles antes y durante el uso de modelos locales, mostrar qué modelos de Ollama están activos y avisar cuando un modelo esté repartido entre GPU y RAM del sistema. El monitor debe funcionar en Windows sin abrir ventanas de consola y mantener un consumo promedio inferior a 0.5% de CPU.

## Alcance y puntos de integración

- Añadir `backend/tools/hardware_profiler.py` para reunir el estado de GPU, RAM y Ollama en un snapshot tipado.
- Integrar su ciclo de vida en `backend/main.py`: iniciar al arrancar el backend, emitir actualizaciones/alertas y cancelar ordenadamente al cerrar.
- Reutilizar `psutil` y la configuración local de Ollama existentes.
- Mantener `backend/tools/system_guardian.py` como dueño de las alertas actuales de RAM y del modo gaming. Evitar duplicar esas reglas; acordar una única ruta de notificación si el perfilador necesita elevar una alerta.
- `backend/brain/vram_manager.py` ya existe y descarga modelos vía `/api/ps`; no moverlo ni mezclar su responsabilidad de descarga con la lectura del hardware.
- `backend/config/feature_flags.json` contiene preferencias de interfaz. No usarlo como única fuente de una flag de backend. Si se determina que el monitor necesita activación opcional, registrar la flag en `backend/core/feature_flags.py` y conectar su persistencia/UI de forma coherente.

## Plan por fases

### Fase 1 — Definir el contrato y el presupuesto

1. Definir estructuras inmutables para el snapshot, cada GPU y cada modelo activo. Representar explícitamente estados `available`, `unsupported`, `unavailable` y `error`; no convertir errores de lectura en valores cero.
2. Incluir timestamp, proveedor, nombre de GPU, memoria total/usada/libre, uso de RAM, modelos activos, ubicación de cómputo conocida y motivo de cualquier dato desconocido.
3. Tratar la memoria libre reportada por el driver como presupuesto disponible actual. Esa cifra ya descuenta el uso global de Windows, navegador y demás aplicaciones; la lista por proceso será atribución informativa, no un segundo descuento.

### Fase 2 — Detectar hardware y consultar memoria

1. Implementar proveedor NVIDIA mediante `nvidia-smi` con salida estructurada y timeout acotado.
2. Detectar herramientas/proveedores ROCm y Vulkan disponibles sin asumir que están instalados. Si no hay proveedor compatible, devolver un estado CPU-only claro y seguir reportando RAM y Ollama.
3. Manejar varias GPU como dispositivos independientes y calcular el total disponible sin ocultar dispositivos con errores parciales.
4. Ejecutar procesos externos sin shell y con `CREATE_NO_WINDOW` en Windows. Un comando ausente, timeout o permiso insuficiente debe producir diagnóstico recuperable.

### Fase 3 — Consultar Ollama y detectar offload

1. Consultar `GET /api/ps` con el `base_url` configurado y un timeout corto; esta API corresponde al listado de modelos activos de `ollama ps`.
2. Leer `size` y `size_vram` cuando estén disponibles. Clasificar como GPU completa cuando el modelo está en GPU, como CPU/GPU parcial cuando VRAM es menor que el tamaño total, y como CPU cuando no hay memoria VRAM asignada. Si faltan campos, informar `unknown` en vez de inferir.
3. Emitir una alerta clara en español cuando se detecte uso mixto o CPU. Evitar repetir la misma alerta en cada ciclo: notificar al cambiar el estado y aplicar un periodo de enfriamiento.
4. No descargar ni cambiar modelos automáticamente como parte de KAN-1.

### Fase 4 — Monitoreo adaptativo e integración

1. Ejecutar lecturas síncronas de hardware fuera del event loop (por ejemplo, con `asyncio.to_thread`) para no bloquear la voz ni el WebSocket.
2. Empezar con intervalos configurables de 5 s cuando haya actividad de modelo y 30 s en reposo; aumentar el intervalo temporalmente tras errores repetidos. Ajustar los valores con medición de CPU.
3. Publicar cambios de snapshot solo cuando cambien datos relevantes o al cumplirse el intervalo de reporte; no producir logs/notificaciones por cada muestra idéntica.
4. Integrar el arranque y la cancelación junto a las tareas de `SystemGuardian`, conservando apagado limpio del backend.

### Fase 5 — Validación de aceptación

1. Probar parseo de datos capturados/mock de GPU de 4 GB, 6 GB y 8 GB, incluida una RTX 2060, y un equipo sin GPU dedicada.
2. Probar varios adaptadores, datos incompletos, herramienta ausente, timeout, respuesta inválida de Ollama y fallo HTTP.
3. Probar los estados GPU completa, CPU completa, mixto CPU/GPU y desconocido para modelos Ollama.
4. Medir el proceso del backend durante al menos cinco minutos en reposo y con un modelo cargado; el promedio del monitor debe ser menor a 0.5% de CPU.
5. Confirmar que ninguna ruta de `nvidia-smi`, ROCm, Vulkan u Ollama abre ventana de consola en Windows.
6. Verificar que detener el backend cancela el monitor y que el perfilador no altera el comportamiento existente de `SystemGuardian` ni de `unload_all_models`.

## Criterios de terminado

- [x] Un snapshot identifica GPU disponible, proveedor, VRAM total/usada/libre y RAM; en equipos sin GPU informa modo CPU-only.
- [x] Fixtures de 4 GB, 6 GB y 8 GB, incluida RTX 2060, se interpretan correctamente.
- [x] Ollama activo se consulta con timeout y se muestra si está en GPU, CPU o repartido; los datos insuficientes quedan como desconocidos.
- [x] El offload a RAM genera una alerta clara y no repetitiva.
- [x] La frecuencia disminuye en reposo y el consumo medio medido permanece por debajo de 0.5% de CPU.
- [x] Los procesos externos no muestran ventanas de consola en Windows.
- [x] El monitor inicia y se detiene limpiamente junto con el backend.
- [x] La lógica existente de descarga de modelos y modo gaming conserva su contrato.

## Implementación realizada

- `backend/tools/hardware_profiler.py`: contrato inmutable (`HardwareSnapshot`, `GpuInfo`, `RamInfo`, `ActiveModelInfo`, `HardwareAlert`), estados explícitos, presupuesto por memoria libre del driver, proveedor NVIDIA por `nvidia-smi`, detección ROCm/Vulkan y modo CPU-only, lectura de RAM con `psutil`, consulta `GET /api/ps` de solo lectura con fallback controlado a `ollama ps`, clasificación GPU/CPU/mixto/desconocido, alertas con cambio de estado y enfriamiento, sondeo adaptativo 5 s/30 s con backoff y publicación solo de cambios o reporte periódico.
- Cliente HTTP persistente y cierre ordenado; lectura de GPU vía `nvidia-smi` cacheada 90 s y refrescada al cambiar el conjunto de modelos activos para mantener el presupuesto de CPU. Intervalos y parámetros configurables en `backend/config.py` (`HardwareProfilerConfig`, overrides `SORA_HW_PROFILER_*`).
- Integración en `backend/main.py`: inicio y cancelación de `hardware_task` junto a `SystemGuardian`, publicación de snapshots/alertas por WebSocket y cierre del cliente en `finally`. No se modificó la descarga de modelos ni el modo gaming. No hizo falta flag de interfaz.
- Pruebas en `backend/tests/test_hardware_profiler.py` con `unittest` (fixtures 4/6/8 GB y RTX 2060, sin GPU, multi-GPU, errores, timeouts, respuestas inválidas de Ollama, clasificación, alertas, intervalos, `CREATE_NO_WINDOW`, cliente reutilizado y cancelación).

## Resultados de validación

- Pruebas del módulo: `.\\.venv\\Scripts\\python.exe -m unittest backend.tests.test_hardware_profiler -q` → `Ran 27 tests`, `OK`.
- Suite completa: `.\\.venv\\Scripts\\python.exe -m unittest discover -s backend\\tests -q` → `Ran 121 tests`, `FAILED (failures=2, errors=1)`. Los 3 fallos son preexistentes ajenos a `KAN-1` (también presentes en la línea base de 94 pruebas): `test_chat_instrumentation_records_tokens_steps_and_tools` (`extra_options` inesperado en `FakeOllama._post_chat`) y los dos checks de `recommended_vision_model` con prefijo `qwen2.5vl:`.
- `ruff` y `py_compile`: sin errores en `backend/tools/hardware_profiler.py` y `backend/tests/test_hardware_profiler.py`; `config.py` y `main.py` conservan avisos preexistentes.
- Medición real en Windows (RTX 4050 Laptop, 6141 MB VRAM, 16 GB RAM; Python 3.12.10; Ollama 0.40.25), contando el árbol de procesos completo del monitor (Python + `nvidia-smi` + `conhost`):
  - **300 s con `qwen2.5:3b` cargado en GPU completa:** 0.9688 s de CPU total → **0.3229 % de un núcleo** (Python 0.5469 s, `nvidia-smi` 0.2969 s, `conhost` 0.125 s). El modelo ya existía localmente; se descargó al terminar y no se modificó ni descargó nada.
  - **300 s en reposo sin modelo:** 0.6406 s de CPU total → **0.2135 % de un núcleo** (Python 0.25 s, `nvidia-smi` 0.3281 s, `conhost` 0.0625 s). `/api/ps` quedó vacío.
  - Cancelación limpia observada: tarea cancelada, cliente HTTP cerrado, último snapshot `provider=nvidia`, `gpu_state=available`, `ollama_state=available`, `active_models=0`, intervalo final 30 s.
- Sin commit: los cambios de `KAN-1` quedan en el árbol de trabajo para revisión del usuario.

## Riesgos y decisiones a conservar

- `nvidia-smi` puede no exponer detalle por proceso en todos los controladores/modos de Windows. La memoria libre global sigue siendo la fuente del presupuesto; el detalle por proceso puede quedar como no disponible.
- La presencia de herramientas ROCm/Vulkan no garantiza que Ollama las use. Separar detección de capacidad del proveedor de la ubicación real reportada por Ollama.
- No sumar memoria total de varias GPU como si fuera un único bloque contiguo. Mostrar el presupuesto por dispositivo y una cifra agregada solo como resumen.
- No identificar offload a partir del tamaño del modelo si `size_vram` no existe; en ese caso usar `ollama ps` como fallback solo si se puede invocar y parsear de manera controlada.
- Mantener el monitor de solo lectura; KAN-1 no cambia configuración de modelos, no los descarga y no ajusta automáticamente context length.

## Referencias

- Arquitectura local: `docs/ARQUITECTURE.md`.
- Código actual: `backend/tools/system_guardian.py`, `backend/brain/vram_manager.py`, `backend/main.py`, `backend/core/feature_flags.py`.
- API de modelos activos de Ollama: [List running models](https://docs.ollama.com/api/ps).
- Referencia de la columna `PROCESSOR` para identificar reparto CPU/GPU: [Ollama context length and model offloading](https://docs.ollama.com/context-length).

