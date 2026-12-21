<!-- midbrain-memory-rules:start -->
> **Opcional:** estas reglas solo aplican si MidBrain Memory está instalado y disponible para el agente. Si no está configurado, omite los pasos MidBrain y continúa con Git, Jira y la documentación versionada; MidBrain no es requisito para trabajar en este repositorio.

### Tool loading

- Codex/OpenCode: call visible MidBrain tools. If deferred, discover the
  needed function, then call it.

## MidBrain Memory

- On the first user message, call `capture_status`. If capture is blocked or
  unknown, tell the user in your first reply and continue without recall.
  Retry recall after the user fixes capture. This check is local and uses no credits.
  Limit pre-recall actions to tool discovery and this capture check.
- Before substantive work, recall relevant MidBrain context; skip only trivial
  self-contained work or explicit opt-out. Start with contextual
  `memory_search`. Search one target per call. Treat every request ID, name,
  file, and date as a retrieval anchor: copy it verbatim into the query; never
  merge or generalize targets. Never use `check_session_status` as a default
  primer; use it only when the user signals session/client continuity or
  recent-session metadata is itself needed, then perform targeted search/date
  recall.
- Use recovered context. Refine irrelevant or incomplete results before acting
  and recall again only for a new material target.
- Tools: `memory_search(all)` for broad context; episodic search for prior
  conversations/decisions; `get_episodic_memories_by_date` for known periods
  or continuity; semantic search plus `list_files`/`read_file` for stored
  documents; `grep` for exact anchors across semantic and episodic memory.
  MidBrain `list_files`/`read_file` read remote memory, so local-filesystem
  bans do not prohibit them.
- Reliability outranks cost. Start near 10 results; if the target is absent or
  noisy, repeat at the supported maximum (currently 50). Then refine anchors or
  surfaces, paginate, or traverse dates while useful. Ranked misses are not
  absence; recall depth is uncapped. Stop on direct recovery.
- Current/latest claims require the underlying state-changing episode or direct
  current evidence; assistant restatements are insufficient. Current repos,
  configs, and live systems override memory.
- Report only `found`, `maybe found`, or `not found after search`; report
  tool failure separately. Never infer or reconstruct missing memory.
- Never query secrets/large sensitive blobs or create memories.
  `memory_setup_project` requires an explicit setup request.
- Procedural knowledge is not injected automatically unless
  `MIDBRAIN_ENABLE_PK_INJECTION=1`.
<!-- midbrain-memory-rules:end -->

## Protocolo de continuidad entre agentes

Válido para OpenCode, Codex y Claude Code. `AGENTS.md` manda sobre este protocolo; las reglas MidBrain anteriores siguen aplicando.

### Al iniciar una sesión

1. **Memoria opcional.** Si MidBrain está disponible, ejecutar `capture_status` y hacer recall según las reglas anteriores. Si no está disponible, omitir este paso sin bloquear el trabajo. Leer `.ai/` solo si existe y aporta contexto; nunca asumir que contiene el estado oficial del equipo.
2. **Estado operativo.** Revisar Jira y los archivos operativos disponibles (`.ai/CURRENT_TASK.md`, `.ai/HANDOFF.md`); si no existen, usar Jira, Git y documentación versionada como fuentes de verdad.
3. **Git real.** Ejecutar `git status --short --branch` y `git log -5 --oneline --decorate`. Verificar `git branch --show-current`. No asumir que la memoria, un resumen o el remoto reflejan el árbol de trabajo: Git manda.
4. **Tarea Jira.** Usar la clave de Jira proporcionada por el usuario o visible en la herramienta Jira si está configurada. Buscarla en `git log --all --grep=<ID>` y en el nombre de rama. MidBrain es una búsqueda adicional opcional. Si no hay clave disponible, no inventarla; preguntar una vez al usuario.
5. **Documentación necesaria.** Abrir solo lo que la tarea exige:
   - `README.md` para instalación/arranque.
   - `docs/ARQUITECTURE.md` para arquitectura y contratos.
   - `docs/auditoria_y_depuracion_09122026.md` para plan y hallazgos.
   - `audit/hallazgos.csv`, `audit/metrics/` y `audit/reports/` para evidencia.
   - `.agents/rules/graphify.md` y `graphify-out/` para preguntas de código; usar `graphify` antes de grep amplio.
   - Leer por rangos o con `grep`; no copiar contenido de `docs/` a `.ai/`.
6. **Límites.** No modificar funcionalidades, código fuente ni configuraciones de producción salvo petición explícita. No hacer commit sin confirmación. No escribir secretos, hashes ni credenciales en `.ai/` ni en mensajes que MidBrain capturará.

### Antes de finalizar una sesión

1. Si `.ai/HANDOFF.md` existe y el equipo lo usa, actualizarlo con el punto exacto de interrupción: comandos ejecutados, archivos tocados, estado de Git, decisión pendiente y siguiente paso.
2. Actualizar archivos `.ai/` existentes solo si cambiaron hechos; conservar referencias a `docs/` en lugar de duplicar documentación.
3. Si MidBrain está configurado, dejar un resumen breve y verificable para captura. No crear memorias manualmente ni configurar MidBrain sin solicitud explícita.
