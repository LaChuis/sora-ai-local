"""Gestor de memoria persistente: perfil_usuario.json + base de datos SQLite."""

from __future__ import annotations

from contextlib import closing
import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from memory.companion_store import CompanionStore
from memory.personality_store import PersonalityStore

DEFAULT_PROFILE: dict[str, Any] = {
    "nombre": "",
    "correo": "",
    "telefono": "",
    "ciudad": "",
    "horarios_preferidos": "tarde",
    "preferencias": [],
    "reglas_personales": [
        "Confirmar antes de enviar formularios finales o realizar acciones destructivas."
    ],
}


class MemoryStore:
    """Administra el perfil estructurado en JSON y recuerdos persistentes en SQLite."""

    def __init__(self, memory_dir: Path) -> None:
        self.memory_dir = memory_dir
        self.memory_dir.mkdir(parents=True, exist_ok=True)
        self.profile_path = self.memory_dir / "perfil_usuario.json"
        self.db_path = self.memory_dir / "recuerdos.db"
        self.companion = CompanionStore(self.memory_dir)
        self.personality = PersonalityStore(self.memory_dir)
        self._init_files()

    def _init_files(self) -> None:
        if not self.profile_path.exists():
            self.profile_path.write_text(
                json.dumps(DEFAULT_PROFILE, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS recuerdos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    categoria TEXT NOT NULL,
                    contenido TEXT NOT NULL,
                    creado_en TEXT NOT NULL
                )
                """
            )
            # Índice FTS5 para búsqueda rápida por relevancia (BM25) con triggers de sincronización
            try:
                conn.execute(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS recuerdos_fts
                    USING fts5(categoria, contenido, content='recuerdos', content_rowid='id')
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS recuerdos_ai AFTER INSERT ON recuerdos BEGIN
                        INSERT INTO recuerdos_fts(rowid, categoria, contenido)
                        VALUES (new.id, new.categoria, new.contenido);
                    END;
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS recuerdos_ad AFTER DELETE ON recuerdos BEGIN
                        INSERT INTO recuerdos_fts(recuerdos_fts, rowid, categoria, contenido)
                        VALUES ('delete', old.id, old.categoria, old.contenido);
                    END;
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS recuerdos_au AFTER UPDATE ON recuerdos BEGIN
                        INSERT INTO recuerdos_fts(recuerdos_fts, rowid, categoria, contenido)
                        VALUES ('delete', old.id, old.categoria, old.contenido);
                        INSERT INTO recuerdos_fts(rowid, categoria, contenido)
                        VALUES (new.id, new.categoria, new.contenido);
                    END;
                    """
                )
                # Reconstruir índice si existían filas previas a FTS5
                conn.execute("INSERT INTO recuerdos_fts(recuerdos_fts) VALUES('rebuild')")
                self._fts_enabled = True
            except sqlite3.OperationalError:
                self._fts_enabled = False
            conn.commit()

    def load_profile(self) -> dict[str, Any]:
        try:
            data = json.loads(self.profile_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except (OSError, json.JSONDecodeError):
            pass
        return dict(DEFAULT_PROFILE)

    def update_profile(self, campo: str, valor: str) -> str:
        profile = self.load_profile()
        if campo in ("preferencias", "reglas_personales"):
            items = profile.get(campo)
            if not isinstance(items, list):
                items = []
            if valor not in items:
                items.append(valor)
            profile[campo] = items
        else:
            profile[campo] = valor

        self.profile_path.write_text(
            json.dumps(profile, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        return f"Perfil actualizado: {campo} = {valor}"

    def add_memory(self, categoria: str, contenido: str) -> str:
        now = datetime.now().isoformat(timespec="seconds")
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute(
                "INSERT INTO recuerdos (categoria, contenido, creado_en) VALUES (?, ?, ?)",
                (categoria.strip() or "general", contenido.strip(), now),
            )
            conn.commit()
        return f"Recuerdo guardado en categoría '{categoria}': {contenido}"

    def get_recent_memories(self, limit: int = 15) -> list[tuple[str, str, str]]:
        with closing(sqlite3.connect(self.db_path)) as conn:
            rows = conn.execute(
                "SELECT categoria, contenido, creado_en FROM recuerdos ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return list(reversed(rows))

    def search_memories(self, query: str, limit: int = 10) -> list[tuple[int, str, str, str]]:
        """Busca recuerdos locales usando FTS5 (BM25) con fallback por coincidencia de palabras."""
        terms = [term for term in re.findall(r"[\wáéíóúüñ]{3,}", query.lower()) if term]
        if not terms:
            return []

        safe_limit = max(1, limit)
        if getattr(self, "_fts_enabled", False):
            fts_query = " OR ".join(f'"{t}"*' for t in terms[:8])
            try:
                with closing(sqlite3.connect(self.db_path)) as conn:
                    rows = conn.execute(
                        """
                        SELECT r.id, r.categoria, r.contenido, r.creado_en
                        FROM recuerdos_fts f
                        JOIN recuerdos r ON r.id = f.rowid
                        WHERE recuerdos_fts MATCH ?
                        ORDER BY bm25(recuerdos_fts), r.id DESC
                        LIMIT ?
                        """,
                        (fts_query, safe_limit),
                    ).fetchall()
                if rows:
                    return [(int(r[0]), str(r[1]), str(r[2]), str(r[3])) for r in rows]
            except sqlite3.OperationalError:
                pass

        with closing(sqlite3.connect(self.db_path)) as conn:
            rows = conn.execute(
                "SELECT id, categoria, contenido, creado_en FROM recuerdos ORDER BY id DESC"
            ).fetchall()

        scored: list[tuple[int, tuple[int, str, str, str]]] = []
        for row in rows:
            record_id, category, content, created_at = row
            haystack = f"{category} {content}".lower()
            score = sum(1 for term in terms if term in haystack)
            if score:
                scored.append((score, (record_id, category, content, created_at)))

        scored.sort(key=lambda item: (-item[0], -item[1][0]))
        return [record for _, record in scored[:safe_limit]]

    def export_memory(self, dest_path: Path | None = None) -> str:
        """Exporta el perfil y todos los recuerdos de SQLite a un archivo JSON."""
        target = dest_path or (self.memory_dir / f"backup_memoria_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json")
        target.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.db_path)) as conn:
            rows = conn.execute(
                "SELECT id, categoria, contenido, creado_en FROM recuerdos ORDER BY id ASC"
            ).fetchall()
        payload = {
            "version": 1,
            "exportado_en": datetime.now().isoformat(timespec="seconds"),
            "perfil": self.load_profile(),
            "recuerdos": [
                {"id": r[0], "categoria": r[1], "contenido": r[2], "creado_en": r[3]}
                for r in rows
            ],
        }
        target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        return f"Memoria exportada correctamente ({len(rows)} recuerdos) en: {target}"

    def import_memory(self, src_path: Path) -> str:
        """Importa perfil y recuerdos desde un respaldo JSON sin duplicar recuerdos existentes."""
        if not src_path.exists():
            return f"No se encontró el archivo de respaldo: {src_path}"
        try:
            data = json.loads(src_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            return f"No se pudo leer el archivo JSON de memoria: {exc}"

        if not isinstance(data, dict):
            return "Formato de respaldo inválido."

        perfil_in = data.get("perfil")
        if isinstance(perfil_in, dict):
            current = self.load_profile()
            for k, v in perfil_in.items():
                if v not in ("", [], None):
                    if isinstance(v, list) and isinstance(current.get(k), list):
                        for item in v:
                            if item not in current[k]:
                                current[k].append(item)
                    else:
                        current[k] = v
            self.profile_path.write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")

        imported = 0
        recuerdos_in = data.get("recuerdos", [])
        if isinstance(recuerdos_in, list):
            with closing(sqlite3.connect(self.db_path)) as conn:
                existing = {
                    (str(r[0]).lower(), str(r[1]).lower())
                    for r in conn.execute("SELECT categoria, contenido FROM recuerdos").fetchall()
                }
                for rec in recuerdos_in:
                    if not isinstance(rec, dict):
                        continue
                    cat = str(rec.get("categoria", "general")).strip() or "general"
                    cont = str(rec.get("contenido", "")).strip()
                    creado = str(rec.get("creado_en", datetime.now().isoformat(timespec="seconds")))
                    if cont and (cat.lower(), cont.lower()) not in existing:
                        conn.execute(
                            "INSERT INTO recuerdos (categoria, contenido, creado_en) VALUES (?, ?, ?)",
                            (cat, cont, creado),
                        )
                        existing.add((cat.lower(), cont.lower()))
                        imported += 1
                conn.commit()

        return f"Importación completada: {imported} recuerdos nuevos añadidos desde {src_path.name}."

    def delete_memory(self, identifier: str) -> str:
        """Elimina un recuerdo por ID o por coincidencia textual única y reciente."""
        clean = identifier.strip()
        if not clean:
            return "No se indicó qué recuerdo olvidar."

        with closing(sqlite3.connect(self.db_path)) as conn:
            row = None
            if clean.isdigit():
                row = conn.execute(
                    "SELECT id, categoria, contenido FROM recuerdos WHERE id = ?",
                    (int(clean),),
                ).fetchone()
            if row is None:
                row = conn.execute(
                    """
                    SELECT id, categoria, contenido
                    FROM recuerdos
                    WHERE lower(contenido) = lower(?)
                       OR lower(contenido) LIKE lower(?)
                    ORDER BY id DESC
                    LIMIT 1
                    """,
                    (clean, f"%{clean}%"),
                ).fetchone()

            if row is None:
                return f"No encontré un recuerdo que coincida con '{clean}'."

            conn.execute("DELETE FROM recuerdos WHERE id = ?", (row[0],))
            conn.commit()

        return f"Recuerdo eliminado (#{row[0]}): [{row[1]}] {row[2]}"

    def build_system_prompt(self, base_prompt: str, current_query: str = "") -> str:
        profile = self.load_profile()
        memories = self.get_recent_memories(limit=15)
        relevant_memories = self.search_memories(current_query, limit=10)

        profile_lines = [
            f"- {k}: {v}"
            for k, v in profile.items()
            if v not in ("", [], None)
        ]
        profile_block = "\n".join(profile_lines) if profile_lines else "- Sin datos personales aún."

        if memories:
            mem_block = "\n".join(f"- [{cat}] {txt}" for cat, txt, _ in memories)
        else:
            mem_block = "- Sin recuerdos guardados aún."

        recent_ids = {content for _, content, _ in memories}
        relevant_only = [item for item in relevant_memories if item[2] not in recent_ids]
        if relevant_only:
            relevant_block = "\n".join(
                f"- #{record_id} [{category}] {content}"
                for record_id, category, content, _ in relevant_only
            )
        else:
            relevant_block = "- Sin recuerdos relevantes para esta petición."

        companion_block = self.companion.build_prompt_injection()
        identity_block = self.personality.build_identity_prompt(base_prompt)
        expr_level = self.personality.get_state().get("expressiveness", 0.85)
        gesture_note = (
            "- Usa gestos expresivos reales al responder (ej. [explicando] si detallas algo, [asentir] si afirmas, [negar] si rechazas, [smug] si bromeas con confianza, [tehepero] si cometes un descuido, [timida] ante un halago, [tsundere] o [puchero] si finges molestia, [deredere] si te pones cariñosa)."
            if expr_level >= 0.45
            else "- Mantén gestos sobrios y discretos ([explicando], [asentir], [pensando] o [neutral]) acorde a tu tono sereno."
        )

        return (
            f"{identity_block}\n\n"
            f"ESTADO DE COMPAÑERA VIRTUAL:\n"
            f"{companion_block}\n\n"
            "DATOS DEL USUARIO (perfil_usuario.json):\n"
            f"{profile_block}\n\n"
            "RECUERDOS RECIENTES (SQLite):\n"
            f"{mem_block}\n\n"
            "RECUERDOS RELEVANTES PARA LA PETICIÓN ACTUAL (SQLite):\n"
            f"{relevant_block}\n\n"
            "FORMATO OBLIGATORIO DE RESPUESTA:\n"
            "- Inicia SIEMPRE tu respuesta con exactamente una etiqueta de emoción entre corchetes acorde a tu tono real, eligiendo entre:\n"
            "  [alegre], [celebrando], [explicando], [pensando], [timida], [tsundere], [puchero], [smug], [tehepero], [deredere], [confundida], [shock_anime], [nya_cat], [llorar], [asentir], [negar], [alerta_sistema] o [neutral].\n"
            f"{gesture_note}\n"
            "- Luego continúa con tu respuesta corta, natural y conversacional. No uses markdown ni listas largas a menos que se te pida explícitamente.\n\n"
            "REGLAS DE HERRAMIENTAS (TIENES ACCESO REAL AL EQUIPO Y A LA WEB):\n"
            "- Eres un agente autónomo con acceso REAL al escritorio Windows, aplicaciones, documentos, navegador web, pantalla, terminal y teclado/ratón. NUNCA digas que estás limitado o que no puedes realizar una acción; SIEMPRE ejecuta la herramienta adecuada.\n"
            "- Si el usuario pide abrir una app (Chrome, Edge, VS Code, Spotify, Discord, WhatsApp, Terminal, Notepad, Calculadora, Word, Excel, etc.) "
            "o entrar a cualquier URL / sitio web (ej. youtube.com, github.com, google.com), usa `abrir_aplicacion`.\n"
            "- Si pide buscar algo rápido en YouTube o Google, usa `buscar_en_web`.\n"
            "- Si el usuario pide crear un documento formal, informe, reporte o resumen en Word (.docx), usa `crear_documento_word`.\n"
            "- Si pide crear una hoja de cálculo, presupuesto, balance o tabla en Excel (.xlsx), usa `crear_hoja_calculo_excel`.\n"
            "- Si pide leer, revisar, resumir o analizar cualquier documento (.docx, .xlsx, .pdf, .csv, .txt, .md, .json), usa `leer_documento_completo`.\n"
            "- Si pide escribir texto, teclear o rellenar un campo en la aplicación o ventana activa, usa `escribir_texto_en_aplicacion`.\n"
            "- Si pide presionar una combinación de teclas o atajo (guardar con ctrl+s, copiar/pegar, alt+f4, enter, tab, win+r), usa `enviar_atajo_teclado`.\n"
            "- Si pide hacer clic en pantalla o coordenadas, usa `hacer_clic_pantalla`.\n"
            "- Si pide cambiar a una app, enfocar una ventana o ver qué programas están abiertos, usa `enfocar_ventana` o `listar_ventanas_abiertas`.\n"
            "- Si el usuario pide una tarea compleja de múltiples pasos, usa `ejecutar_plan_de_tareas` para orquestar la ejecución paso a paso.\n"
            "- Si el usuario te da datos personales o pide recordar algo, usa `actualizar_perfil` o `guardar_recuerdo`.\n"
            "- Si pregunta qué recuerdas, usa `buscar_recuerdos`; si pide olvidar algo, usa `olvidar_recuerdo`.\n"
            "- Si pide leer, crear o modificar código/archivos fuente, usa `leer_archivo` o `escribir_archivo` y si pide ejecutarlo, usa `ejecutar_comando`.\n"
            "- Si pide navegar de forma autónoma en un sitio web, iniciar flujo interactivo o agendar citas, usa `agendar_en_web`.\n"
            "- Si pide ver su pantalla, monitor, consola o UI actual, usa `capturar_y_analizar_pantalla`.\n"
            "- Si pide probar y autocorregir código ante errores, usa `ejecutar_y_autocorregir`.\n"
            "- Si pregunta por consumo de RAM/CPU, puertos abiertos o Docker, usa `estado_sistema_y_puertos`."
        )
