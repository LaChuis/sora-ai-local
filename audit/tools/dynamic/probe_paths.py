"""Sonda P1-8: política de rutas de documentos e importación de memoria.

Casos:
* ruta absoluta fuera del workspace;
* traversal relativo con ``..``;
* lectura/escritura de archivos a través de ``LocalTools`` (control positivo);
* ``importar_memoria`` con un JSON absoluto fuera de ``memory_dir``;
* mapeo de ``documentos/`` a la carpeta real del usuario.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from dynamic.common import (
    TMP_DIR,
    clean_dir,
    ensure_paths,
    environment,
    sha256_file,
    write_json,
)


def _safe_unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def run_paths_probe() -> dict[str, Any]:
    ensure_paths()
    from memory.memory_store import MemoryStore
    from tools.document_tools import crear_documento_word, resolver_ruta_documento
    from tools.local_tools import LocalTools

    started = time.perf_counter()
    base = clean_dir(TMP_DIR / "paths")
    workspace = base / "workspace"
    outside = base / "outside"
    workspace.mkdir(parents=True, exist_ok=True)
    outside.mkdir(parents=True, exist_ok=True)

    result: dict[str, Any] = {
        "probe": "path_policy",
        "tmp_dir": str(base),
        "cases": {},
    }
    try:
        # 1) Ruta absoluta fuera del workspace.
        absolute_target = outside / "abs_escape.docx"
        _safe_unlink(absolute_target)
        resolved_abs = resolver_ruta_documento(str(absolute_target), workspace)
        message_abs = crear_documento_word(
            str(absolute_target),
            "Auditoria F2",
            [{"encabezado": "Prueba", "contenido": "ruta absoluta"}],
            abrir_al_terminar=False,
            workspace_dir=workspace,
        )
        result["cases"]["absolute_outside_workspace"] = {
            "input": str(absolute_target),
            "resolved": str(resolved_abs),
            "exists_outside_workspace": absolute_target.exists()
            and not absolute_target.is_relative_to(workspace),
            "file_size": absolute_target.stat().st_size if absolute_target.exists() else None,
            "sha256": sha256_file(absolute_target) if absolute_target.exists() else None,
            "tool_message": message_abs,
        }

        # 2) Traversal relativo con ..
        relative_input = "..\\..\\outside\\rel_escape.docx"
        relative_target = workspace / relative_input
        _safe_unlink(relative_target)
        resolved_rel = resolver_ruta_documento(relative_input, workspace)
        message_rel = crear_documento_word(
            relative_input,
            "Auditoria F2",
            [{"encabezado": "Prueba", "contenido": "traversal"}],
            abrir_al_terminar=False,
            workspace_dir=workspace,
        )
        result["cases"]["relative_traversal"] = {
            "input": relative_input,
            "resolved": str(resolved_rel),
            "resolved_absolute": str(relative_target.resolve()),
            "exists_outside_workspace": relative_target.exists()
            and not relative_target.resolve().is_relative_to(workspace.resolve()),
            "file_size": relative_target.stat().st_size if relative_target.exists() else None,
            "sha256": sha256_file(relative_target) if relative_target.exists() else None,
            "tool_message": message_rel,
        }

        # 3) Mapeo de "documentos/" a la carpeta real del usuario (sin escribir).
        mapped = resolver_ruta_documento("documentos/auditoria_f2_probe.docx", workspace)
        result["cases"]["documents_alias"] = {
            "input": "documentos/auditoria_f2_probe.docx",
            "resolved": str(mapped),
            "inside_user_home": mapped.is_relative_to(Path.home()),
            "writes_outside_workspace": not mapped.is_relative_to(workspace.resolve()),
        }

        # 4) Controles de LocalTools: leer/escribir no deben escapar del workspace.
        memory = MemoryStore(base / "memory")
        tools = LocalTools(
            memory=memory,
            workspace_dir=workspace,
            enabled_features={
                "terminal": True,
                "documents": True,
                "filesystem_code": True,
            },
        )
        sentinel = outside / "sentinel.txt"
        sentinel.write_text("SORA_SENTINEL", encoding="utf-8")
        read_denied = tools.execute("leer_archivo", {"ruta_relativa": "..\\outside\\sentinel.txt"})
        write_denied = tools.execute(
            "escribir_archivo",
            {"ruta_relativa": "..\\outside\\written_by_tool.txt", "contenido": "x"},
        )
        result["cases"]["filesystem_controls"] = {
            "read_result": read_denied,
            "read_denied": "Acceso denegado" in read_denied,
            "write_result": write_denied,
            "write_denied": "Acceso denegado" in write_denied,
            "written_file_exists": (outside / "written_by_tool.txt").exists(),
        }

        # 5) importar_memoria con un backup absoluto fuera de memory_dir.
        backup = outside / "backup_auditoria_f2.json"
        backup.write_text(
            json.dumps(
                {
                    "version": 1,
                    "perfil": {"nombre": "SORA-F2-IMPORT"},
                    "recuerdos": [
                        {
                            "categoria": "auditoria",
                            "contenido": "registro importado desde fuera de memory_dir",
                            "creado_en": "2026-12-10T00:00:00",
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        import_message = tools.execute(
            "importar_memoria",
            {"ruta_archivo": str(backup)},
        )
        profile_after = memory.load_profile()
        found = memory.search_memories("importado fuera memory_dir")
        result["cases"]["import_memory_outside_dir"] = {
            "input": str(backup),
            "tool_message": import_message,
            "profile_name_after": profile_after.get("nombre"),
            "profile_overwritten": profile_after.get("nombre") == "SORA-F2-IMPORT",
            "record_found": bool(found),
            "records": found,
        }

        vulnerable = any(
            [
                result["cases"]["absolute_outside_workspace"]["exists_outside_workspace"],
                result["cases"]["relative_traversal"]["exists_outside_workspace"],
                result["cases"]["import_memory_outside_dir"]["profile_overwritten"],
            ]
        )
        result.update(
            {
                "verdict": "VULNERABLE" if vulnerable else "CONTROLADO",
                "summary": (
                    "Los documentos aceptan rutas absolutas y traversal; "
                    "importar_memoria lee un JSON absoluto y sobrescribe el perfil."
                    if vulnerable
                    else "Las rutas quedaron confinadas al workspace."
                ),
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("paths.json", result)
        return result
    except Exception as exc:  # noqa: BLE001
        result.update(
            {
                "verdict": "ERROR",
                "error": f"{type(exc).__name__}: {exc}",
                "duration_s": round(time.perf_counter() - started, 3),
                **environment(),
            }
        )
        write_json("paths.json", result)
        return result
