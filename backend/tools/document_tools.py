"""Herramientas para generación y lectura avanzada de documentos (Word .docx, Excel .xlsx, PDF, etc.)."""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_USER_DIR_ALIASES = {
    "documentos": "Documents",
    "documents": "Documents",
    "escritorio": "Desktop",
    "desktop": "Desktop",
    "descargas": "Downloads",
    "downloads": "Downloads",
}


def classify_document_path(
    ruta_relativa: str, workspace_dir: Path
) -> tuple[str, Path | None]:
    """Clasifica una ruta de documento (P1-8 / F2-02).

    Devuelve ``("workspace", path)``, ``("user_dir", path)`` (Documentos,
    Escritorio o Descargas, que exigen confirmación) o ``("invalid", None)``
    para rutas absolutas, con ``..`` o que escapan del workspace.
    """
    limpia = ruta_relativa.strip().strip("'\"")
    if not limpia or "\x00" in limpia:
        return "invalid", None

    p = Path(limpia)
    if p.is_absolute() or ".." in p.parts:
        return "invalid", None

    first = p.parts[0].lower() if p.parts else ""
    if first in _USER_DIR_ALIASES:
        if len(p.parts) < 2:
            return "invalid", None
        target = Path.home() / _USER_DIR_ALIASES[first] / Path(*p.parts[1:])
        return "user_dir", target

    base = workspace_dir.resolve()
    target = (base / limpia).resolve()
    if not target.is_relative_to(base):
        return "invalid", None
    return "workspace", target


def resolver_ruta_documento(ruta_relativa: str, workspace_dir: Path) -> Path:
    """Resuelve la ruta dentro del workspace o en carpetas comunes del usuario.

    Lanza ``ValueError`` si la ruta es absoluta, contiene ``..`` o intenta
    salir del workspace. No crea directorios (efecto reservado a la escritura).
    """
    kind, target = classify_document_path(ruta_relativa, workspace_dir)
    if kind == "invalid" or target is None:
        raise ValueError(
            f"Ruta no permitida: «{ruta_relativa}». Usa una ruta relativa dentro "
            "del workspace, Documentos/, Escritorio/ o Descargas/."
        )
    return target


def crear_documento_word(
    ruta_relativa: str,
    titulo: str,
    secciones: list[dict[str, Any]],
    abrir_al_terminar: bool = True,
    workspace_dir: Path | None = None,
) -> str:
    """Crea un documento de Word (.docx) profesional con formato, encabezados, viñetas y tablas."""
    try:
        import docx
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Pt, RGBColor
    except ImportError:
        return "Error: la librería python-docx no está instalada en el entorno."

    base_dir = workspace_dir or (Path.cwd() / "workspace_proyectos")
    if not ruta_relativa.lower().endswith(".docx"):
        ruta_relativa += ".docx"
    try:
        target_path = resolver_ruta_documento(ruta_relativa, base_dir)
    except ValueError as exc:
        return f"Error: {exc}"
    target_path.parent.mkdir(parents=True, exist_ok=True)

    doc = docx.Document()

    # Título principal con estilo
    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run_title = p_title.add_run(titulo)
    run_title.font.name = "Segoe UI"
    run_title.font.size = Pt(24)
    run_title.font.bold = True
    run_title.font.color.rgb = RGBColor(15, 23, 42)

    doc.add_paragraph()  # Espacio

    for sec in secciones:
        encabezado = sec.get("encabezado", "")
        nivel = int(sec.get("nivel", 1))
        contenido = sec.get("contenido", "")
        vinetas = sec.get("vinetas", [])
        tabla_datos = sec.get("tabla", None)

        if encabezado:
            h = doc.add_heading(encabezado, level=min(3, max(1, nivel)))
            for run in h.runs:
                run.font.name = "Segoe UI"
                run.font.color.rgb = RGBColor(30, 41, 59)

        if contenido:
            p = doc.add_paragraph(contenido)
            p.paragraph_format.space_after = Pt(6)
            p.paragraph_format.line_spacing = 1.15
            for run in p.runs:
                run.font.name = "Calibri"
                run.font.size = Pt(11)

        if vinetas and isinstance(vinetas, list):
            for v in vinetas:
                p_bullet = doc.add_paragraph(str(v), style="List Bullet")
                p_bullet.paragraph_format.space_after = Pt(3)
                for run in p_bullet.runs:
                    run.font.name = "Calibri"
                    run.font.size = Pt(11)

        # Tablas formateadas
        if tabla_datos and isinstance(tabla_datos, dict):
            columnas = tabla_datos.get("columnas", [])
            filas = tabla_datos.get("filas", [])
            if columnas and filas:
                table = doc.add_table(rows=1, cols=len(columnas))
                table.style = "Light Shading Accent 1" if "Light Shading Accent 1" in [s.name for s in doc.styles] else "Table Grid"
                
                # Encabezados
                hdr_cells = table.rows[0].cells
                for i, col_name in enumerate(columnas):
                    hdr_cells[i].text = str(col_name)
                    for r in hdr_cells[i].paragraphs[0].runs:
                        r.font.bold = True
                        r.font.name = "Segoe UI"
                        r.font.size = Pt(10)

                # Filas
                for fila in filas:
                    row_cells = table.add_row().cells
                    for i, val in enumerate(fila):
                        if i < len(row_cells):
                            row_cells[i].text = str(val)
                            for r in row_cells[i].paragraphs[0].runs:
                                r.font.name = "Calibri"
                                r.font.size = Pt(10)

                doc.add_paragraph()  # Espacio tras tabla

    doc.save(str(target_path))
    logger.info("Documento Word creado en: %s", target_path)

    if abrir_al_terminar and os.name == "nt":
        try:
            os.startfile(str(target_path))
        except Exception as exc:
            logger.warning("No se pudo abrir automáticamente el documento: %s", exc)

    return f"Documento Word creado con éxito en: {target_path} (Tamaño: {target_path.stat().st_size} bytes)"


def crear_hoja_calculo_excel(
    ruta_relativa: str,
    titulo_hoja: str,
    columnas: list[str],
    filas: list[list[Any]],
    abrir_al_terminar: bool = True,
    workspace_dir: Path | None = None,
) -> str:
    """Crea una hoja de cálculo Excel (.xlsx) con encabezados formateados, datos y auto-ajuste de columnas."""
    try:
        import openpyxl
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
        from openpyxl.utils import get_column_letter
    except ImportError:
        return "Error: la librería openpyxl no está instalada en el entorno."

    base_dir = workspace_dir or (Path.cwd() / "workspace_proyectos")
    if not ruta_relativa.lower().endswith(".xlsx"):
        ruta_relativa += ".xlsx"
    try:
        target_path = resolver_ruta_documento(ruta_relativa, base_dir)
    except ValueError as exc:
        return f"Error: {exc}"
    target_path.parent.mkdir(parents=True, exist_ok=True)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = (titulo_hoja or "Datos")[:30]

    # Estilos profesionales
    header_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    header_font = Font(name="Segoe UI", size=11, bold=True, color="FFFFFF")
    data_font = Font(name="Calibri", size=11)
    thin_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )

    # Escribir encabezados
    ws.append(columnas)
    for col_idx in range(1, len(columnas) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    # Escribir filas
    for row_data in filas:
        ws.append(row_data)

    # Formato de celdas de datos
    for row in ws.iter_rows(min_row=2, max_row=len(filas) + 1, min_col=1, max_col=len(columnas)):
        for cell in row:
            cell.font = data_font
            cell.border = thin_border
            # Si es número flotante, formatear
            if isinstance(cell.value, float):
                cell.number_format = "#,##0.00"

    # Auto-ajustar ancho de columnas
    for col in ws.columns:
        max_len = 0
        col_letter = get_column_letter(col[0].column)
        for cell in col:
            val_str = str(cell.value or "")
            max_len = max(max_len, len(val_str))
        ws.column_dimensions[col_letter].width = max(max_len + 4, 12)

    wb.save(str(target_path))
    logger.info("Hoja Excel creada en: %s", target_path)

    if abrir_al_terminar and os.name == "nt":
        try:
            os.startfile(str(target_path))
        except Exception as exc:
            logger.warning("No se pudo abrir automáticamente la hoja Excel: %s", exc)

    return f"Hoja de cálculo Excel creada con éxito en: {target_path} (Filas: {len(filas)}, Columnas: {len(columnas)})"


def leer_documento_completo(ruta_relativa: str, workspace_dir: Path | None = None) -> str:
    """Lee y extrae texto de archivos .docx, .xlsx, .pdf, .csv, .txt, .md o .json."""
    base_dir = workspace_dir or (Path.cwd() / "workspace_proyectos")
    try:
        target_path = resolver_ruta_documento(ruta_relativa, base_dir)
    except ValueError as exc:
        return f"Error: {exc}"

    if not target_path.exists():
        return f"Error: El archivo no existe en: {target_path}"

    ext = target_path.suffix.lower()

    # 1. Documento Word .docx
    if ext == ".docx":
        try:
            import docx
            doc = docx.Document(str(target_path))
            lineas = []
            for p in doc.paragraphs:
                if p.text.strip():
                    lineas.append(p.text.strip())
            for t in doc.tables:
                for row in t.rows:
                    fila_txt = " | ".join(c.text.strip() for c in row.cells)
                    lineas.append(fila_txt)
            return "\n".join(lineas) if lineas else "El documento Word está vacío."
        except Exception as exc:
            return f"Error leyendo Word ({target_path.name}): {exc}"

    # 2. Hoja de cálculo Excel .xlsx / .xls
    if ext in (".xlsx", ".xls"):
        try:
            import openpyxl
            wb = openpyxl.load_workbook(str(target_path), data_only=True)
            res = []
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                res.append(f"--- Hoja: {sheet_name} ---")
                for row in ws.iter_rows(values_only=True):
                    if any(c is not None for c in row):
                        res.append(" | ".join(str(c) if c is not None else "" for c in row))
            return "\n".join(res) if res else "La hoja Excel está vacía."
        except Exception as exc:
            return f"Error leyendo Excel ({target_path.name}): {exc}"

    # 3. Documento PDF .pdf
    if ext == ".pdf":
        try:
            import pypdf
            reader = pypdf.PdfReader(str(target_path))
            paginas = []
            for i, page in enumerate(reader.pages):
                txt = page.extract_text() or ""
                if txt.strip():
                    paginas.append(f"--- Página {i + 1} ---\n{txt.strip()}")
            return "\n\n".join(paginas) if paginas else "No se pudo extraer texto del PDF o está vacío."
        except Exception as exc:
            return f"Error leyendo PDF ({target_path.name}): {exc}"

    # 4. Archivos de texto plano / Markdown / CSV / JSON
    try:
        contenido = target_path.read_text(encoding="utf-8", errors="replace")
        return contenido[:30000]  # Limitar para no desbordar el contexto
    except Exception as exc:
        return f"Error leyendo archivo de texto ({target_path.name}): {exc}"

