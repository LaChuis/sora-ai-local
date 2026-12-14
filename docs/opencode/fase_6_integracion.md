# Fase 6 — Integración de V2 (`develop`) sobre la auditoría

> Rama: `integration/v2-audit` · Base: `audit/2026-12` (`1ca09bd`) + `origin/develop` (`2266d07`)
> Fecha: 2026-12-13 · Estado: **integrada y verificada**

---

## 1. Estrategia

`develop` nació de `34d23a8`, antes de las fases 2–5 de la auditoría, y su
commit V2 revertía los módulos de seguridad (`command_policy`, `context_budget`,
`untrusted_data`, `telemetry`, `test_security_p0`). Por eso **no se fusionó
`develop` en frío**: la auditoría se usó como tronco y V2 se portó encima,
re-aplicando los controles y usando la suite como puerta.

## 2. Regresiones de `develop` corregidas en la integración

| ID | Regresión | Corrección |
| --- | --- | --- |
| P0-1 | `_open_app` volvía a `Start-Process '<texto>'` | Se conserva la versión sin shell |
| P0-2 | WS sin token ni Origin allowlist | `ws_server.py` de auditoría + token leído por Electron (`runtime/ws_token.txt`) |
| P0-3 | `ejecutar_comando` con PowerShell libre | `command_policy` (allowlist, argv, confirmación) |
| P0-4 | Sin presupuesto de contexto | `context_budget` + `num_ctx` mínimo 8192 |
| P0-5 | `--no-sandbox` en Electron | Eliminado |
| P0-6 | Sin delimitación de datos no confiables | `untrusted_data` en memoria/perfil/web |
| P1-8 | Rutas de documentos sin validar | `classify_document_path` fail-closed |
| P1-3/P1-11/P1-12 | Sin confirmación por voz, VRAM ni presupuesto de turno | Restaurados en `main.py` |
| F1-02 | IPC leía cualquier ruta | `isAllowedReadPath` en handlers de avatar/animación |
| F1-03 | CSP eliminada | Restaurada en `index.html` y `control.html` |
| F1-04 | Electron 33 y deps sin pinear | Electron ^45.7, overrides, `requirements.txt` pineado |
| P2-03 | Dependencias `>=` | Versiones exactas |

Además:

- `hub-read-pack`/`hub-remove-pack` sanean el `slug` (path traversal).
- `hub_session.json` se cifra con `safeStorage` de Electron (con fallback 0600).
- `local_accounts.json`, `hub_session.json`, `personality.json` y `runtime/`
  quedan fuera de git.
- El `system_prompt` de un pack remoto se inserta como **dato no confiable**
  delimitado; no puede anular reglas de seguridad ni confirmaciones.
- El motor TTS por defecto vuelve a **Piper** (offline). Edge/Kokoro quedan
  como opcionales en `backend/requirements-optional.txt`.

## 3. Funciones V2 conservadas

Personalidad y packs (CharacterCard v3), Sora Hub (catálogo, PKCE, sync,
instalación verificada por SHA-256), auth local con scrypt, nuevos motores TTS
+ RVC, avatar/UI renovados, boot stages, gestos emocionales, empaquetado NSIS +
release a R2 y `win_hardening` (Job Objects).

## 4. Verificación

```text
Ran 98 tests ... OK        # incluye los 71 de test_security_p0
ruff check backend         # All checks passed
npm audit --audit-level=high  # 0 vulnerabilidades
node --check (JS)          # main, preload, control, renderer, vrm_animator, hub_client, auth_store
```

## 5. Pendiente (requiere decisión/acción del usuario)

1. **Rotar la contraseña** de la cuenta local filtrada en `local_accounts.json`
   (hash scrypt commiteado en `develop`).
2. Si el repo es público, purgar ese archivo del historial con
   `git filter-repo`/BFG (reescribe historial; no se hizo sin confirmación).
3. Instalar `backend/requirements-optional.txt` si se quiere Edge/Kokoro.
4. Medir de nuevo tool calling y N3 tras la integración (backlog F3-04/N3).
