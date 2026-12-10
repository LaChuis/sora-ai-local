"""Añade de forma idempotente los hallazgos de Fase 1 a audit/hallazgos.csv.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\update_findings_fase1.py
"""

from __future__ import annotations

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "audit" / "hallazgos.csv"

ROWS = [
    {
        "ID": "F1-01",
        "Titulo": "UnboundLocalError oculto en enfocar_ventana",
        "Severidad": "P1",
        "Archivo_Linea": "backend/tools/app_interaction_tools.py:37,62",
        "Evidencia": "ruff F823: `subprocess` se vuelve local por `import subprocess` en :62; dis muestra LOAD_FAST_CHECK antes del import",
        "Impacto": "El fallback para abrir una app no abierta nunca se ejecuta si pygetwindow importa; se devuelve 'no encontrada'",
        "Causa_Raiz": "Import local dentro de la función convierte subprocess en variable local",
        "Remediacion": "Eliminar el import local (:62) y usar el import de módulo; test de regresión",
        "Test": "test_open_app_fallback_when_window_missing",
        "Estado": "Abierto",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-02",
        "Titulo": "Lectura arbitraria de archivos desde IPC de Electron",
        "Severidad": "P1",
        "Archivo_Linea": "frontend-pet/preload.js:11,19; frontend-pet/main.js:1061-1076,1106-1108",
        "Evidencia": "readAnimationFile(filePath) y readVrmFile(filePath) aceptan rutas absolutas y devuelven fs.readFileSync",
        "Impacto": "Si el renderer se compromete (asset malicioso/XSS), puede leer cualquier archivo del usuario y exfiltrarlo",
        "Causa_Raiz": "El IPC confía en rutas del renderer; no hay containment",
        "Remediacion": "Resolver y confinar a avatars/animations; validar extensión/tamaño; usar dialog o handles",
        "Test": "test_ipc_path_containment",
        "Estado": "Abierto",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-03",
        "Titulo": "Sin Content-Security-Policy en ventanas Electron",
        "Severidad": "P2",
        "Archivo_Linea": "frontend-pet/index.html; frontend-pet/control.html",
        "Evidencia": "No hay meta CSP ni header; se cargan scripts locales e importmap",
        "Impacto": "Sin defensa en profundidad ante XSS; combinado con --no-sandbox (P0-5) facilita escalada",
        "Causa_Raiz": "CSP no configurada",
        "Remediacion": "Añadir CSP estricta (default-src 'self'; connect-src ws/http 127.0.0.1; img-src data: blob:)",
        "Test": "test_electron_csp_present",
        "Estado": "Abierto",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-04",
        "Titulo": "Dependencias frontend con CVEs conocidos",
        "Severidad": "P1",
        "Archivo_Linea": "frontend-pet/package.json; audit/reports/fase1/npm_audit.json",
        "Evidencia": "npm audit: 6 (2 critical, 2 high, 2 moderate); electron 33.4.11, pixi-live2d-display 0.4.0 -> gh-pages, extract-zip, glob/globby",
        "Impacto": "Advisories de RCE/UAF en Electron; prototype pollution en la cadena de build",
        "Causa_Raiz": "Versiones antiguas y lockfile sin actualizar",
        "Remediacion": "Actualizar electron >=38.8.6 (ideal 45.x), revisar pixi-live2d-display/gh-pages, npm audit en CI",
        "Test": "npm audit --audit-level=high",
        "Estado": "Abierto",
        "Esfuerzo": "L",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-05",
        "Titulo": "Deuda de lint Python (101 hallazgos ruff)",
        "Severidad": "P2",
        "Archivo_Linea": "backend/**; audit/reports/fase1/ruff_statistics.txt",
        "Evidencia": "30 BLE001, 14 I001, 13 FURB167, 11 F401, 10 S110, 7 RUF100, 5 PLW1510; 48 auto-fix",
        "Impacto": "Excepciones silenciadas y ruido dificultan diagnosticar fallos; sin gate de lint",
        "Causa_Raiz": "No hay configuración ruff ni CI",
        "Remediacion": "Configurar ruff, aplicar --fix seguro, revisar BLE001/S110, CI",
        "Test": "ruff check backend",
        "Estado": "Abierto",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-06",
        "Titulo": "Complejidad ciclomática alta en rutas críticas",
        "Severidad": "P2",
        "Archivo_Linea": "backend/tools/fast_router.py:36; backend/tools/local_tools.py:867,1039; backend/brain/ollama_client.py:287",
        "Evidencia": "radon: F(58) try_fast_intent, F(53) execute, E(37) extract_unitypackage, E(34) _open_app, E(31) chat; local_tools.py MI 6.0 (C)",
        "Impacto": "Alto riesgo de regresión y difícil cobertura; posibles latencias",
        "Causa_Raiz": "Funciones monolíticas",
        "Remediacion": "Extraer servicios, dividir por responsabilidad, tests por rama",
        "Test": "cobertura + benchmark",
        "Estado": "Abierto",
        "Esfuerzo": "L",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-07",
        "Titulo": "Duplicación de código frontend",
        "Severidad": "P2",
        "Archivo_Linea": "frontend-pet/renderer.js:426,440; frontend-pet/anim/live2d.js; frontend-pet/vrm_animator.js",
        "Evidencia": "jscpd: 16 clones, 156 líneas duplicadas, 0.66%; top renderer.js 426<->440 y avatar2d/live2d",
        "Impacto": "Correcciones divergentes y bugs repetidos",
        "Causa_Raiz": "Copias entre renderers 2D/3D/Live2D",
        "Remediacion": "Extraer módulos compartidos",
        "Test": "jscpd umbral",
        "Estado": "Abierto",
        "Esfuerzo": "M",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-08",
        "Titulo": "Lint JS: bloques vacíos y variables muertas",
        "Severidad": "P2",
        "Archivo_Linea": "frontend-pet/**/*.js; audit/reports/fase1/eslint.json",
        "Evidencia": "56 mensajes: 48 no-empty, 8 no-unused-vars; ej. main.js:706 catch vacío, control.js:230/244/252",
        "Impacto": "Errores silenciados y estado muerto; dificulta depurar",
        "Causa_Raiz": "Sin ESLint configurado en el proyecto",
        "Remediacion": "Añadir eslint.config.js y CI; revisar catches vacíos",
        "Test": "eslint frontend-pet",
        "Estado": "Abierto",
        "Esfuerzo": "S",
        "Dueno": "por asignar",
    },
    {
        "ID": "F1-09",
        "Titulo": "Escaneo de secretos sin hallazgos reales",
        "Severidad": "Info",
        "Archivo_Linea": "backend/core/settings.py:56; backend/tools/web_agent.py:41; frontend-pet/package-lock.json",
        "Evidencia": "detect-secrets: 2 (nombre de env DEEPSEEK_API_KEY y api_key='ollama'); trufflehog: 6 de alta entropía (4 integrity de package-lock, vendor minificado, URL de Drive)",
        "Impacto": "Sin secretos reales; falsos positivos documentados",
        "Causa_Raiz": "Reglas de entropía genéricas",
        "Remediacion": "Añadir .detect-secrets.baseline/allowlist; mantener escaneo en CI",
        "Test": "detect-secrets scan",
        "Estado": "Cerrado",
        "Esfuerzo": "S",
        "Dueno": "auditoria",
    },
    {
        "ID": "F1-10",
        "Titulo": "pip-audit y semgrep sin hallazgos",
        "Severidad": "Info",
        "Archivo_Linea": "audit/reports/fase1/pip_audit.json; audit/reports/fase1/semgrep.json",
        "Evidencia": "pip-audit: 121 deps, 0 vulns; semgrep p/python+p/security-audit: 0 resultados en 46 archivos",
        "Impacto": "Sin CVEs Python conocidos; cobertura semgrep limitada a los packs usados",
        "Causa_Raiz": "n/a",
        "Remediacion": "Mantener en CI; ampliar reglas",
        "Test": "pip-audit/semgrep",
        "Estado": "Cerrado",
        "Esfuerzo": "S",
        "Dueno": "auditoria",
    },
    {
        "ID": "F1-11",
        "Titulo": "Bandit sin hallazgos HIGH/MEDIUM",
        "Severidad": "Info",
        "Archivo_Linea": "audit/reports/fase1/bandit.json",
        "Evidencia": "42 LOW (36 HIGH conf, 6 MEDIUM), 0 MEDIUM/HIGH; B603 12, B110 10, B404 6, B606 5, B607 4, B311 2, B101 2, B105 1",
        "Impacto": "Los patrones peligrosos ya están cubiertos por P0-1/P0-3; B110 confirma excepciones silenciadas",
        "Causa_Raiz": "n/a",
        "Remediacion": "N/A; revisar B110 junto con ruff",
        "Test": "bandit -r backend",
        "Estado": "Cerrado",
        "Esfuerzo": "S",
        "Dueno": "auditoria",
    },
]


def main() -> int:
    with CSV_PATH.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        fieldnames = reader.fieldnames
        existing = list(reader)
    if fieldnames is None:
        raise SystemExit("hallazgos.csv sin cabecera")

    existing_ids = {row["ID"] for row in existing}
    added = 0
    for row in ROWS:
        if row["ID"] in existing_ids:
            continue
        existing.append(row)
        added += 1

    with CSV_PATH.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, quoting=csv.QUOTE_ALL)
        writer.writeheader()
        writer.writerows(existing)

    print(f"Añadidos {added} hallazgos; total {len(existing)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
