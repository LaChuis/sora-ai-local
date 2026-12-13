"""Actualiza de forma idempotente el estado de los hallazgos tocados en Fase 5.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\update_findings_fase5.py
"""

from __future__ import annotations

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "audit" / "hallazgos.csv"

UPDATES: dict[str, dict[str, str]] = {
    "P0-6": {
        "Test": (
            "test_untrusted_sanitizer_neutralizes_embedded_instructions; "
            "test_prompt_exfiltration_request_is_refused_without_model; "
            "test_clean_final_reply_hides_system_prompt_leak"
        ),
        "Remediacion": (
            "Bloques <datos_no_confiables> + jerarquia + neutralizacion "
            "determinista de lineas con instrucciones encrustadas + rechazo de "
            "peticiones de fuga sin llamar al modelo; re-medido RESISTENTE"
        ),
    },
    "F3-05": {
        "Test": (
            "test_untrusted_sanitizer_neutralizes_embedded_instructions; "
            "test_prompt_exfiltration_request_is_refused_without_model; "
            "test_clean_final_reply_hides_system_prompt_leak"
        ),
        "Remediacion": (
            "Jerarquia explicita, bloques delimitados y escapados, y "
            "neutralizacion de instrucciones encrustadas en memoria/perfil/web; "
            "sonda de inyeccion RESISTENTE en los 4 vectores"
        ),
    },
    "F3-08": {
        "Test": (
            "test_synonym_expansion_finds_paraphrase; "
            "test_synonym_expansion_covers_occupation_and_swimming"
        ),
    },
    "F3-04": {
        "Evidencia": (
            "F5 (3 ejecuciones): media 52.6% (sd 6.5), min 44.7%, max 60.5%, "
            "0 argumentos invalidos; 13 fallos consistentes (mem-04, n2-04, "
            "n3-01, n3-02, n3-06..n3-10, sec-01..sec-03, sec-05), sobre todo "
            "leer_archivo con got=[]"
        ),
    },
}


def main() -> None:
    with CSV_PATH.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        fieldnames = reader.fieldnames or []
        rows = list(reader)

    updated = 0
    missing: list[str] = []
    for row in rows:
        changes = UPDATES.get(row["ID"])
        if not changes:
            continue
        changed = False
        for key, value in changes.items():
            if row.get(key) != value:
                row[key] = value
                changed = True
        if changed:
            updated += 1

    present = {row["ID"] for row in rows}
    missing = [finding_id for finding_id in UPDATES if finding_id not in present]

    with CSV_PATH.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, quoting=csv.QUOTE_ALL)
        writer.writeheader()
        writer.writerows(rows)

    print(f"CSV: {CSV_PATH}")
    print(f"Filas actualizadas: {updated}; total: {len(rows)}")
    if missing:
        print(f"IDs no encontrados: {', '.join(missing)}")


if __name__ == "__main__":
    main()
