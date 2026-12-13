"""Actualiza de forma idempotente el estado de los hallazgos cerrados en Fase 4.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\update_findings_fase4.py
"""

from __future__ import annotations

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "audit" / "hallazgos.csv"

# ID -> (Estado, test de regresión o evidencia)
CLOSED: dict[str, tuple[str, str]] = {
    "P0-1": ("Cerrado", "test_security_open_app_injection"),
    "P0-2": ("Cerrado", "test_ws_requires_token_and_origin"),
    "P0-3": ("Cerrado", "test_security_command_allowlist"),
    "P0-4": ("Cerrado", "test_context_budget_under_num_ctx"),
    "P0-5": ("Cerrado", "test_electron_sandbox_flags"),
    "P0-6": ("Cerrado", "test_prompt_injection_memory_profile"),
    "P1-1": ("Cerrado", "test_tts_strips_emotion_tag_only_for_speech"),
    "P1-2": ("Cerrado", "test_concurrent_speak_calls_never_overlap"),
    "P1-3": ("Cerrado", "test_voice_confirmation_listener_runs_outside_turn"),
    "P1-4": ("Cerrado", "test_streaming_publishes_partial_text_to_panel"),
    "P1-5": ("Cerrado", "test_history_trimming_has_no_orphan_tool_messages"),
    "P1-6": ("Cerrado", "test_sqlite_wal_and_busy_timeout"),
    "P1-7": ("Cerrado", "test_companion_save_is_debounced"),
    "P1-8": ("Cerrado", "test_document_paths_reject_absolute_and_traversal"),
    "P1-9": ("Cerrado", "test_control_panel_dedupes_exact_text"),
    "P1-10": ("Cerrado", "test_tts_loads_installed_voice_when_configured_missing"),
    "P1-11": ("Cerrado", "test_guardian_unloads_heavy_models_on_vram_pressure"),
    "P1-12": ("Cerrado", "test_chat_stops_when_token_budget_exceeded"),
    "F1-01": ("Cerrado", "test_focus_window_no_unbound_local"),
    "F1-02": ("Cerrado", "test_electron_ipc_rejects_arbitrary_file_reads"),
    "F1-03": ("Cerrado", "test_electron_pages_define_strict_csp"),
    "F1-04": ("Cerrado", "test_frontend_dependencies_without_known_cves"),
    "F2-02": ("Cerrado", "test_document_paths_reject_absolute_and_traversal"),
    "F2-03": ("Cerrado", "test_import_memory_rejects_path_outside_memory_dir"),
    "F2-04": ("Cerrado", "test_security_open_app_injection"),
    "F2-05": ("Cerrado", "test_security_command_allowlist"),
    "F2-06": ("Cerrado", "test_context_budget_under_num_ctx"),
    "F2-07": ("Cerrado", "test_router_and_architect_share_num_ctx"),
    "F2-08": ("Cerrado", "test_sqlite_wal_and_busy_timeout"),
    "F2-09": ("Cerrado", "test_confirmation_single_winner_panel_then_text"),
    "F2-10": ("Cerrado", "test_health_check_fails_fast_when_model_missing"),
    "F2-11": ("Cerrado", "test_tts_loads_installed_voice_when_configured_missing"),
    "F2-12": ("Cerrado", "test_concurrent_speak_calls_never_overlap"),
    "F2-15": ("Cerrado", "test_memory_search_routes_to_fast_level_without_llm"),
    "F3-01": ("Cerrado", "test_clean_final_reply_preserves_emotion"),
    "F3-02": ("Mitigado", "test_operative_domains_route_to_n2_without_llm"),
    "F3-03": ("Cerrado", "test_router_tool_domain_coverage"),
    "F3-05": ("Cerrado", "test_prompt_injection_memory_profile"),
    "F3-07": ("Cerrado", "test_prompt_never_injects_sensitive_categories"),
    "F3-08": ("Cerrado", "test_synonym_expansion_finds_paraphrase"),
    "F3-11": ("Cerrado", "test_chat_flags_context_pressure_above_70_percent"),
    "F3-12": ("Cerrado", "test_fast_intent_rejects_dangerous_payloads"),
    "F3-14": ("Cerrado", "test_router_marks_llm_failure_as_llm_fallback"),
    "P2-02": ("Cerrado", "test_ci_workflow_runs_tests_and_audits"),
    "P2-03": ("Cerrado", "test_python_requirements_are_pinned"),
    "P2-04": ("Cerrado", "backend/tests/test_telemetry.py"),
    "P2-05": ("Cerrado", "revisión manual README/ARQUITECTURA"),
    "P2-06": ("Mitigado", "test_gaming_state_is_not_rebroadcast_in_loop"),
}


def main() -> None:
    with CSV_PATH.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        fieldnames = reader.fieldnames or []
        rows = list(reader)

    updated = 0
    missing = []
    for row in rows:
        item = CLOSED.get(row["ID"])
        if not item:
            continue
        estado, test = item
        if row.get("Estado") != estado or row.get("Test") != test:
            row["Estado"] = estado
            row["Test"] = test
            updated += 1

    for finding_id in CLOSED:
        if finding_id not in {row["ID"] for row in rows}:
            missing.append(finding_id)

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
