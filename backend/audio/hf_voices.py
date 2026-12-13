"""Descarga y gestión de voces entrenadas y pistas de audio desde Hugging Face."""

from __future__ import annotations

import json
import logging
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)

HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

# Catálogo verificado de voces entrenadas Piper en Hugging Face (rhasspy/piper-voices)
HF_PIPER_CATALOG: dict[str, dict[str, str]] = {
    "es_MX-claude-high": {
        "label": "Claude (es_MX Femenina - Alta calidad)",
        "onnx": f"{HF_BASE}/es/es_MX/claude/high/es_MX-claude-high.onnx?download=true",
        "json": f"{HF_BASE}/es/es_MX/claude/high/es_MX-claude-high.onnx.json?download=true",
    },
    "es_AR-daniela-high": {
        "label": "Daniela (es_AR Femenina - Alta calidad)",
        "onnx": f"{HF_BASE}/es/es_AR/daniela/high/es_AR-daniela-high.onnx?download=true",
        "json": f"{HF_BASE}/es/es_AR/daniela/high/es_AR-daniela-high.onnx.json?download=true",
    },
    "es_MX-ald-medium": {
        "label": "Ald (es_MX Masculina - Media)",
        "onnx": f"{HF_BASE}/es/es_MX/ald/medium/es_MX-ald-medium.onnx?download=true",
        "json": f"{HF_BASE}/es/es_MX/ald/medium/es_MX-ald-medium.onnx.json?download=true",
    },
    "es_ES-davefx-medium": {
        "label": "DaveFX (es_ES Masculina - Media)",
        "onnx": f"{HF_BASE}/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx?download=true",
        "json": f"{HF_BASE}/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx.json?download=true",
    },
    "es_ES-sharvard-medium": {
        "label": "Sharvard (es_ES Multi-speaker - Media)",
        "onnx": f"{HF_BASE}/es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx?download=true",
        "json": f"{HF_BASE}/es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx.json?download=true",
    },
    "es_ES-mls_9972-low": {
        "label": "MLS 9972 (es_ES Ligera)",
        "onnx": f"{HF_BASE}/es/es_ES/mls_9972/low/es_ES-mls_9972-low.onnx?download=true",
        "json": f"{HF_BASE}/es/es_ES/mls_9972/low/es_ES-mls_9972-low.onnx.json?download=true",
    },
    "es_ES-carlfm-x_low": {
        "label": "CarlFM (es_ES Ultrarrápida)",
        "onnx": f"{HF_BASE}/es/es_ES/carlfm/x_low/es_ES-carlfm-x_low.onnx?download=true",
        "json": f"{HF_BASE}/es/es_ES/carlfm/x_low/es_ES-carlfm-x_low.onnx.json?download=true",
    },
    "kokoro-82m-v1": {
        "label": "Kokoro-82M v1.0 (Motor Offline Natural - ef_dora / af_heart)",
        "onnx": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
        "json": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
    },
}


@dataclass(frozen=True)
class InstalledVoice:
    id: str
    filename: str
    size_mb: float


def list_installed_voices(piper_dir: Path) -> list[dict[str, Any]]:
    """Lista modelos Piper (.onnx) instalados localmente."""
    piper_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for onnx_path in sorted(piper_dir.glob("*.onnx")):
        voice_id = onnx_path.stem
        size_mb = round(onnx_path.stat().st_size / (1024 * 1024), 1)
        meta = HF_PIPER_CATALOG.get(voice_id)
        items.append(
            {
                "id": voice_id,
                "label": meta["label"] if meta else voice_id,
                "size_mb": size_mb,
            }
        )
    return items


def _normalize_hf_resolve_url(url: str) -> str:
    """Convierte URLs /blob/ de Hugging Face en URLs directas /resolve/."""
    clean = url.strip()
    if "huggingface.co/" in clean and "/blob/" in clean:
        clean = clean.replace("/blob/", "/resolve/", 1)
    return clean


def _download_file(client: httpx.Client, url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with client.stream("GET", url, follow_redirects=True) as resp:
        resp.raise_for_status()
        with tmp.open("wb") as f:
            for chunk in resp.iter_bytes(chunk_size=65536):
                if chunk:
                    f.write(chunk)
    tmp.replace(dest)
    return dest


def download_from_huggingface(
    target: str,
    piper_dir: Path,
    audio_refs_dir: Path,
    rvc_dir: Path | None = None,
) -> dict[str, Any]:
    """Descarga una voz del catálogo, Kokoro-82M o una URL directa (.onnx, .pth, .index o audio)."""
    piper_dir.mkdir(parents=True, exist_ok=True)
    audio_refs_dir.mkdir(parents=True, exist_ok=True)
    if rvc_dir is None:
        rvc_dir = piper_dir.parent / "rvc"
    rvc_dir.mkdir(parents=True, exist_ok=True)

    if target == "kokoro-82m-v1":
        from audio.tts_drivers.kokoro_driver import download_kokoro_weights

        return download_kokoro_weights(piper_dir.parent / "kokoro")

    with httpx.Client(timeout=httpx.Timeout(180.0)) as client:
        if target in HF_PIPER_CATALOG:
            entry = HF_PIPER_CATALOG[target]
            onnx_dest = piper_dir / f"{target}.onnx"
            json_dest = piper_dir / f"{target}.onnx.json"
            _download_file(client, entry["onnx"], onnx_dest)
            _download_file(client, entry["json"], json_dest)
            return {
                "ok": True,
                "kind": "piper_voice",
                "voice_id": target,
                "label": entry["label"],
                "path": str(onnx_dest),
            }

        url = _normalize_hf_resolve_url(target)
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or "huggingface.co" not in (parsed.netloc or "").lower():
            return {
                "ok": False,
                "error": "Ingresa un ID del catálogo o una URL válida de huggingface.co.",
            }

        filename = Path(parsed.path).name
        if not filename:
            return {"ok": False, "error": "La URL de Hugging Face no apunta a un archivo descargable."}

        lower_name = filename.lower()
        if lower_name.endswith(".onnx"):
            voice_id = filename[:-5]
            onnx_dest = piper_dir / filename
            _download_file(client, url, onnx_dest)

            # Intentar bajar también su .onnx.json asociado
            json_url = url.replace(filename, f"{filename}.json", 1)
            json_dest = piper_dir / f"{filename}.json"
            json_ok = False
            try:
                _download_file(client, json_url, json_dest)
                json_ok = True
            except httpx.HTTPError:
                logger.warning("No se encontró %s en Hugging Face.", json_url)

            return {
                "ok": True,
                "kind": "piper_voice",
                "voice_id": voice_id,
                "label": voice_id,
                "json_downloaded": json_ok,
                "path": str(onnx_dest),
            }

        if lower_name.endswith((".pth", ".index")):
            rvc_dest = rvc_dir / filename
            _download_file(client, url, rvc_dest)
            return {
                "ok": True,
                "kind": "rvc_model",
                "filename": filename,
                "voice_id": rvc_dest.stem,
                "label": filename,
                "path": str(rvc_dest),
            }

        if lower_name.endswith((".wav", ".mp3", ".ogg", ".flac", ".m4a")):
            audio_dest = audio_refs_dir / filename
            _download_file(client, url, audio_dest)
            return {
                "ok": True,
                "kind": "audio_track",
                "filename": filename,
                "path": str(audio_dest),
            }

        return {
            "ok": False,
            "error": "Formato no soportado. Usa modelos .onnx (Piper), .pth/.index (RVC) o audios .wav/.mp3/.ogg/.flac.",
        }


def main_cli() -> None:
    """CLI auxiliar para Electron IPC: list | catalog | download <id_or_url>."""
    base_dir = Path(__file__).resolve().parent.parent
    if str(base_dir) not in sys.path:
        sys.path.insert(0, str(base_dir))
    piper_dir = base_dir / "models" / "piper"
    audio_refs_dir = base_dir / "models" / "audio_refs"
    rvc_dir = base_dir / "models" / "rvc"
    kokoro_ready = (base_dir / "models" / "kokoro" / "kokoro-v1.0.onnx").exists()

    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    if cmd == "list":
        from audio.rvc_processor import list_installed_rvc_models

        refs = [
            {"filename": p.name, "path": str(p)}
            for p in sorted(audio_refs_dir.glob("*"))
            if p.suffix.lower() in (".wav", ".mp3", ".ogg", ".flac", ".m4a")
        ] if audio_refs_dir.exists() else []
        print(
            json.dumps(
                {
                    "voices": list_installed_voices(piper_dir),
                    "rvc_models": list_installed_rvc_models(rvc_dir),
                    "audio_refs": refs,
                    "kokoro_installed": kokoro_ready,
                },
                ensure_ascii=False,
            )
        )
        return
    if cmd == "catalog":
        catalog = [
            {"id": vid, "label": info["label"]}
            for vid, info in HF_PIPER_CATALOG.items()
        ]
        print(json.dumps({"catalog": catalog}, ensure_ascii=False))
        return
    if cmd == "download":
        target = sys.argv[2] if len(sys.argv) > 2 else ""
        res = download_from_huggingface(target, piper_dir, audio_refs_dir, rvc_dir)
        print(json.dumps(res, ensure_ascii=False))
        return

    print(json.dumps({"ok": False, "error": f"Comando desconocido: {cmd}"}))


if __name__ == "__main__":
    main_cli()

