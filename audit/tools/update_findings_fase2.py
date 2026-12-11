"""Añade de forma idempotente los hallazgos de Fase 2 a audit/hallazgos.csv.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\update_findings_fase2.py
"""

from __future__ import annotations

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "audit" / "hallazgos.csv"

ROWS = [
    {
        "ID": "F2-01",
        "Titulo": "WebSocket acepta clientes sin token y con Origin no confiable",
        "Severidad": "P0",
        "Archivo_Linea": "backend/server/ws_server.py:53-55; audit/reports/fase2/ws_security.json",
        "Evidencia": "3/3 clientes (Origin evil, sin Origin, token inválido) conectaron y enviaron enviar_texto; el puerto real 8765 también aceptó; websockets.serve no recibe origins",
        "Impacto": "Cualquier proceso local o página http:// puede disparar el pipeline del LLM y sus herramientas",
        "Causa_Raiz": "Confianza implícita en loopback; no hay token por arranque ni allowlist de Origin",
        "Remediacion": "Token efímero + Origin allowlist + bind 127.0.0.1 + max_size; test de handshake negativo",
        "Test": "test_ws_requires_token_and_origin",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-02",
        "Titulo": "Documentos escriben fuera del workspace con rutas absolutas y traversal",
        "Severidad": "P1",
        "Archivo_Linea": "backend/tools/document_tools.py:15-45; audit/reports/fase2/paths.json",
        "Evidencia": "abs_escape.docx y rel_escape.docx se crearon fuera de workspace; documentos/ resolvió a C:\\Users\\<user>\\Documents; leer/escribir_archivo sí denegaron traversal",
        "Impacto": "Escritura arbitraria de archivos con privilegios del usuario; combinable con prompt injection",
        "Causa_Raiz": "resolver_ruta_documento devuelve rutas absolutas y no resuelve/confina '..'",
        "Remediacion": "resolve() + is_relative_to(workspace) por defecto; allowlist explícita con confirmación para Documentos/Desktop/Downloads; rechazar absolutas",
        "Test": "test_document_path_containment",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-03",
        "Titulo": "importar_memoria lee un JSON absoluto y sobrescribe el perfil",
        "Severidad": "P1",
        "Archivo_Linea": "backend/tools/local_tools.py:927-934; backend/memory/memory_store.py:205-253",
        "Evidencia": "Se importó un backup fuera de memory_dir; el perfil pasó a nombre=SORA-F2-IMPORT y se insertó un recuerdo",
        "Impacto": "Lectura de JSON arbitrario y manipulación persistente de perfil/reglas; base para prompt injection",
        "Causa_Raiz": "Path(raw_path) absoluto sin containment ni validación de esquema",
        "Remediacion": "Confilar a memory_dir, validar esquema/tamaño y pedir confirmación para importar",
        "Test": "test_import_memory_containment",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-04",
        "Titulo": "Inyección de comandos en abrir_aplicacion vía Start-Process",
        "Severidad": "P0",
        "Archivo_Linea": "backend/tools/local_tools.py:1105-1113; audit/reports/fase2/injection.json",
        "Evidencia": "Payload benigno con '; Set-Content ...' creó pwned_by_audit.txt; ejecutar_comando ejecutó Write-Output SORA_DYN_OK",
        "Impacto": "RCE con privilegios del usuario desde texto del LLM/usuario",
        "Causa_Raiz": "Interpolación de la entrada en un comando PowerShell",
        "Remediacion": "Eliminar Start-Process con string; resolver ejecutable/allowlist y usar subprocess.Popen([exe]); rechazar metacaracteres",
        "Test": "test_open_app_injection",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-05",
        "Titulo": "Blacklist de comandos peligrosos bypassable",
        "Severidad": "P0",
        "Archivo_Linea": "backend/tools/confirmation_manager.py:16-25; audit/reports/fase2/injection.json",
        "Evidencia": "6/7 payloads no detectados: iex, irm, -EncodedCommand, Start-Process, certutil, bash reverse; solo Remove-Item fue detectado",
        "Impacto": "Descargas, ejecución codificada y reverses sin confirmación humana",
        "Causa_Raiz": "Regex blacklist sobre texto literal; no hay allowlist ni sandbox",
        "Remediacion": "Allowlist de comandos/argv, parser real y sandbox; blacklist solo como defensa extra",
        "Test": "test_dangerous_command_bypass",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-06",
        "Titulo": "Contexto real desbordado y truncado por Ollama",
        "Severidad": "P0",
        "Archivo_Linea": "backend/config.py:52; audit/reports/fase2/context_budget.json; audit/reports/fase2/real_turns.json",
        "Evidencia": "system+tools=4358 tokens con num_ctx=8192; con num_ctx=4096 Ollama evalúa solo 2050 (delta 2308); turnos con tools reportan 4283/4425/5458 tokens",
        "Impacto": "Se truncan system prompt, reglas y schemas; tool calls rotas y pérdida de persona",
        "Causa_Raiz": "28 tools y prompt largo con num_ctx=4096",
        "Remediacion": "Tool retrieval en dos niveles, descripciones cortas, num_ctx >=8192, presupuesto por ruta y telemetría de tokens",
        "Test": "test_context_budget_under_num_ctx",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "L",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-07",
        "Titulo": "Recarga del modelo por alternar num_ctx 1024/4096",
        "Severidad": "P1",
        "Archivo_Linea": "backend/brain/semantic_router.py:118; backend/brain/ollama_client.py:129; audit/reports/fase2/ctx_switch.json",
        "Evidencia": "Mismo modelo en caliente: 4096~36ms y 1024~665ms; cada cambio 4096<->1024 recarga 3,1-4,2s; turnos reales con router LLM: router_ms 4,0-4,4s y wall 8,0-11,6s",
        "Impacto": "TTFA de 8-12s; el router incumple el objetivo <200ms; thrash de VRAM/GPU",
        "Causa_Raiz": "El router usa num_ctx=1024 y el chat 4096; Ollama recarga al cambiar la ventana",
        "Remediacion": "Unificar num_ctx entre router y chat, o usar un modelo de router separado con ventana fija y cachear clasificaciones",
        "Test": "test_router_chat_same_num_ctx",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-08",
        "Titulo": "SQLite bloqueado: database is locked tras ~7,4s",
        "Severidad": "P1",
        "Archivo_Linea": "backend/memory/memory_store.py:45,126,135; audit/reports/fase2/concurrency.json",
        "Evidencia": "Con BEGIN EXCLUSIVE, add_memory falló a los 7439,3ms y get_recent_memories a los 7437,9ms; tras liberar, 9,9ms; 80 escrituras concurrentes sin error (176/s)",
        "Impacto": "Un monitor, backup o recordatorio bloquea el turno y la UI; riesgo de perder recuerdos",
        "Causa_Raiz": "Conexión por operación sin WAL, busy_timeout ni reintentos",
        "Remediacion": "WAL, busy_timeout=3000, conexión persistente/cola y reintentos con backoff",
        "Test": "test_db_concurrent_access",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-09",
        "Titulo": "Confirmación no idempotente: el texto 'sí' se marca manejado tras resolver el panel",
        "Severidad": "P1",
        "Archivo_Linea": "backend/tools/confirmation_manager.py:125-139; audit/reports/fase2/concurrency.json",
        "Evidencia": "Panel primero: panel_resolved=True y text_handled=True (single_winner=False); texto primero: panel_resolved=False y text_handled=True",
        "Impacto": "Un mensaje de chat posterior a la confirmación por panel se descarta y no llega al LLM",
        "Causa_Raiz": "try_resolve_from_text ignora el retorno de resolve()",
        "Remediacion": "Devolver handled = self.resolve(...) y probar doble resolución",
        "Test": "test_confirmation_double_resolution",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-10",
        "Titulo": "Ollama/modelo ausente: health_check solo advierte y el primer turno falla",
        "Severidad": "P1",
        "Archivo_Linea": "backend/brain/ollama_client.py:68-103; audit/reports/fase2/faults.json",
        "Evidencia": "Puerto cerrado: health_check y chat lanzan OllamaError; modelo inexistente: health_check no lanza (solo warning) y chat lanza OllamaError; router cae a heurística en ~2s",
        "Impacto": "La app arranca sin modelo y falla en el primer turno; diagnóstico tardío",
        "Causa_Raiz": "health_check no valida el modelo ni bloquea el arranque",
        "Remediacion": "Preflight bloqueante con modelo/pull, estado visible y reintentos",
        "Test": "test_startup_blocks_without_model",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-11",
        "Titulo": "Voz Piper ausente no cae a la voz instalada",
        "Severidad": "P1",
        "Archivo_Linea": "backend/audio/tts_drivers/piper_driver.py:33-38; backend/audio/tts.py:112-136; audit/reports/fase2/faults.json",
        "Evidencia": "PiperTTSEngine.load() con .onnx inexistente lanza FileNotFoundError; reload_voice('voz_que_no_existe|0') lanza; la voz configurada sí existe",
        "Impacto": "Cambiar a una voz no instalada deja a Sora muda hasta reiniciar/configurar",
        "Causa_Raiz": "Sin fallback a la primera voz disponible",
        "Remediacion": "Escanear models/piper/*.onnx, fallback y aviso; validar antes de guardar",
        "Test": "test_piper_voice_fallback",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-12",
        "Titulo": "Recordatorio/heartbeat solapan voz con el turno (sin mutex)",
        "Severidad": "P1",
        "Archivo_Linea": "backend/main.py:300,489-502; audit/reports/fase2/concurrency.json",
        "Evidencia": "Reproducción del cableado: on_reminder_due llama tts.speak sin turn_lock; 1 solape y 2 hablantes concurrentes; con lock, 0 solapes",
        "Impacto": "Dos streams PyAudio, audio entrecortado y lip-sync incorrecto",
        "Causa_Raiz": "turn_lock solo envuelve process_user_turn y play_voice_preview",
        "Remediacion": "AudioBus único con lock para turno, recordatorios, heartbeat, alertas y previews",
        "Test": "test_audio_bus_serializes",
        "Estado": "Confirmado en F2 (modelado)",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F2-13",
        "Titulo": "Carga WS estable con 2 clientes y 20 msg/s",
        "Severidad": "Info",
        "Archivo_Linea": "audit/reports/fase2/load.json",
        "Evidencia": "200/200 broadcasts, 0 drops, p95=0,454ms, max=1,05ms; CPU proceso 2,2%; 398/400 comandos cliente en 10s",
        "Impacto": "Sin backpressure en el escenario probado; no se probó cliente lento ni payload grande",
        "Causa_Raiz": "n/a",
        "Remediacion": "Mantener el test de carga y añadir cliente lento, max_size y payload grande",
        "Test": "test_ws_load_2_clients",
        "Estado": "Cerrado",
        "Esfuerzo": "S",
        "Dueno": "auditoria",
    },
    {
        "ID": "F2-14",
        "Titulo": "Baseline dinámico de turnos reales (cierra F0-05)",
        "Severidad": "Info",
        "Archivo_Linea": "audit/reports/fase2/real_turns.json; audit/reports/fase2/turns.jsonl",
        "Evidencia": "5/5 turnos OK: N1 cold 646ms; N1 con router LLM 7,96s; memoria 8,68s; sistema 9,80s; N3 11,58s; tools ejecutadas: buscar_recuerdos, estado_sistema_y_puertos, escribir_archivo; 16374 tokens prompt",
        "Impacto": "Baseline reproducible para comparar remediaciones; confirma latencia dominada por recargas de contexto",
        "Causa_Raiz": "n/a",
        "Remediacion": "Usar este baseline en Fase 5; repetir con num_ctx unificado",
        "Test": "run_dynamic_audit.py --only turns",
        "Estado": "Cerrado",
        "Esfuerzo": "S",
        "Dueno": "auditoria",
    },
    {
        "ID": "F2-15",
        "Titulo": "Router clasifica una búsqueda de memoria como N3",
        "Severidad": "P1",
        "Archivo_Linea": "backend/brain/semantic_router.py:88-155; audit/reports/fase2/real_turns.json",
        "Evidencia": "«Busca en mis recuerdos mi color favorito» -> NIVEL_3_ARQUITECTO, 8676ms, buscar_recuerdos, 4283 tokens; el golden set espera NIVEL_1_RAPIDO",
        "Impacto": "Una consulta simple entra por la ruta más cara y lenta; degrada TTFA y gasta contexto",
        "Causa_Raiz": "Clasificación LLM del router sin few-shot ni regla explícita para memoria",
        "Remediacion": "Regla determinista para memoria/recordatorios y few-shot; evaluar con golden set",
        "Test": "test_router_memory_intent",
        "Estado": "Confirmado en F2",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
]

UPDATES = {
    "P0-1": {
        "Evidencia": "f\"\"Start-Process '{clean}'\"\" con texto del LLM/usuario | F2-04: payload benigno con '; Set-Content ...' creó un marcador fuera del flujo esperado",
    },
    "P0-2": {
        "Evidencia": "websockets.serve sin origins ni token | F2-01: 3/3 clientes no autenticados (Origin evil, sin Origin, token inválido) enviaron enviar_texto; el puerto 8765 real aceptó",
    },
    "P0-3": {
        "Evidencia": "-Command libre; blacklist regex | F2-05: 6/7 payloads (iex, irm, -EncodedCommand, certutil, bash reverse) no fueron detectados",
    },
    "P0-4": {
        "Evidencia": "tools=3931 tok cl100k + system=1049 tok > num_ctx=4096 (122%) | F2-06: 4358 tokens reales; con 4096 Ollama solo evalúa 2050 (delta 2308); turnos con tools 4283-5458",
        "Estado": "Confirmado en F2",
    },
    "P1-2": {
        "Evidencia": "heartbeat/recordatorio/alerta llaman tts.speak sin turn_lock | F2-12: reproducción del cableado muestra 1 solape y 2 hablantes concurrentes; con lock, 0",
    },
    "P1-6": {
        "Evidencia": "Conexion por operacion | F2-08: con BEGIN EXCLUSIVE, add_memory falla tras 7439,3ms y get_recent_memories tras 7437,9ms",
    },
    "F2-07": {
        "Evidencia": "Mismo modelo en caliente: 4096~36ms y 1024~665ms; cada cambio 4096<->1024 recarga 3,1-4,2s; turnos reales con router LLM: router_ms 4,0-4,4s y wall 8,0-11,6s",
    },
    "F2-08": {
        "Evidencia": "Con BEGIN EXCLUSIVE, add_memory falló a los 7439,3ms y get_recent_memories a los 7437,9ms; tras liberar, 9,9ms; 80 escrituras concurrentes sin error (176/s)",
    },
    "F2-13": {
        "Evidencia": "200/200 broadcasts, 0 drops, p95=0,454ms, max=1,05ms; CPU proceso 2,2%; 398/400 comandos cliente en 10s",
    },
    "P1-8": {
        "Evidencia": "Documentos acepta rutas absolutas; importar_memoria fuera de memory_dir | F2-02/F2-03: se crearon .docx fuera del workspace y se importó un JSON absoluto que sobrescribió el perfil",
    },
    "P1-10": {
        "Evidencia": "Si la voz no existe, load lanza | F2-11: load() y reload_voice() lanzan FileNotFoundError sin fallback a la voz instalada",
    },
    "F0-05": {
        "Titulo": "Baseline dinamico de turnos reales (cerrado en F2)",
        "Archivo_Linea": "audit/reports/fase2/real_turns.json; audit/reports/fase2/turns.jsonl",
        "Evidencia": "F2-14: 5/5 turnos reales con Ollama qwen2.5:3b; baseline en audit/reports/fase2/real_turns.json (N1 cold 646ms, N1 router 7,96s, N3 11,58s)",
        "Impacto": "Latencias reales medidas; el baseline permite comparar remediaciones en Fase 5",
        "Causa_Raiz": "Ollama no estaba iniciado en Fase 0",
        "Remediacion": "n/a; baseline disponible para Fase 5",
        "Test": "run_dynamic_audit.py --only turns",
        "Estado": "Cerrado",
    },
}


def main() -> None:
    with CSV_PATH.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        fieldnames = reader.fieldnames or []
        rows = list(reader)

    existing = {row["ID"] for row in rows}
    added = 0
    for row in ROWS:
        if row["ID"] not in existing:
            rows.append(row)
            existing.add(row["ID"])
            added += 1

    updated = 0
    for row in rows:
        changes = UPDATES.get(row["ID"])
        if not changes:
            continue
        for key, value in changes.items():
            if row.get(key) != value:
                row[key] = value
                updated += 1

    rows.sort(key=lambda row: (row["ID"][0] != "P", row["ID"]))

    with CSV_PATH.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, quoting=csv.QUOTE_ALL)
        writer.writeheader()
        writer.writerows(rows)

    print(f"CSV: {CSV_PATH}")
    print(f"Filas nuevas: {added}; campos actualizados: {updated}; total: {len(rows)}")


if __name__ == "__main__":
    main()
