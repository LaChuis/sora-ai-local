"""
Extractor seguro de archivos .unitypackage (tar.gz) para importar avatares
(.vrm, .fbx, .glb, Live2D o sprites 2D) en Sora.
"""
from __future__ import annotations

import json
import os
import sys
import tarfile
from pathlib import Path


def safe_join(base_dir: Path, rel_path: str) -> Path | None:
    clean = rel_path.replace("\\", "/").strip().lstrip("/")
    if not clean:
        return None
    target = (base_dir / clean).resolve()
    base_resolved = base_dir.resolve()
    if target == base_resolved or base_resolved in target.parents:
        return target
    return None


def extract_unitypackage(pkg_path: Path, dest_dir: Path) -> dict:
    if not pkg_path.exists():
        return {"ok": False, "error": f"No existe el archivo: {pkg_path}"}

    dest_dir.mkdir(parents=True, exist_ok=True)
    guid_paths: dict[str, str] = {}
    extracted_files: list[str] = []

    try:
        with tarfile.open(pkg_path, "r:*") as tf:
            members = tf.getmembers()
            # Primera pasada: leer todos los <guid>/pathname
            for m in members:
                if not m.isfile():
                    continue
                parts = Path(m.name).parts
                if len(parts) >= 2 and parts[-1] == "pathname":
                    guid = parts[-2]
                    f = tf.extractfile(m)
                    if f is not None:
                        raw = f.read().decode("utf-8", errors="replace")
                        first_line = raw.splitlines()[0].strip() if raw.splitlines() else ""
                        if first_line:
                            guid_paths[guid] = first_line

            # Segunda pasada: extraer cada <guid>/asset a su ruta real
            for m in members:
                if not m.isfile():
                    continue
                parts = Path(m.name).parts
                if len(parts) >= 2 and parts[-1] == "asset":
                    guid = parts[-2]
                    rel = guid_paths.get(guid)
                    if not rel:
                        continue
                    target = safe_join(dest_dir, rel)
                    if target is None:
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    src = tf.extractfile(m)
                    if src is None:
                        continue
                    with open(target, "wb") as out:
                        out.write(src.read())
                    extracted_files.append(str(target))

            # Tercera pasada: guardar también <guid>/asset.meta como <target>.meta (para resolver GUIDs de materiales .mat)
            for m in members:
                if not m.isfile():
                    continue
                parts = Path(m.name).parts
                if len(parts) >= 2 and parts[-1] == "asset.meta":
                    guid = parts[-2]
                    rel = guid_paths.get(guid)
                    if not rel:
                        continue
                    target = safe_join(dest_dir, rel + ".meta")
                    if target is None:
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    src = tf.extractfile(m)
                    if src is not None:
                        with open(target, "wb") as out:
                            out.write(src.read())
    except Exception as exc:
        return {"ok": False, "error": str(exc)}

    # Priorizar modelos compatibles encontrados
    vrms = [p for p in extracted_files if p.lower().endswith(".vrm")]
    live2d = [p for p in extracted_files if p.lower().endswith(".model3.json")]
    glbs = [p for p in extracted_files if p.lower().endswith(".glb")]
    fbxs = [p for p in extracted_files if p.lower().endswith(".fbx")]

    # Ordenar FBX priorizando los que están fuera de carpetas de animaciones/poses
    fbxs.sort(key=lambda p: ("anim" in p.lower() or "pose" in p.lower(), len(p)))

    best = (vrms or live2d or glbs or fbxs or [None])[0]
    return {
        "ok": True,
        "count": len(extracted_files),
        "best": best,
        "vrms": vrms,
        "live2d": live2d,
        "glbs": glbs,
        "fbxs": fbxs,
    }


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Uso: extract_unitypackage.py <archivo.unitypackage> <carpeta_destino>"}))
        sys.exit(1)
    pkg = Path(sys.argv[1])
    dest = Path(sys.argv[2])
    print(json.dumps(extract_unitypackage(pkg, dest), ensure_ascii=False))
