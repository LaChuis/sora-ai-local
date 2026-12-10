"""Fase 1 — ejecutor reproducible de la auditoría estática.

Ejecuta las herramientas externas en un entorno aislado (`.audit-venv`) y guarda
las salidas crudas en `audit/reports/fase1/`. No aborta si una herramienta falla:
registra el código de salida y el error para poder documentarlo.

Uso:
  .\\.audit-venv\\Scripts\\python.exe audit\\tools\\run_static_audit.py
  .\\.audit-venv\\Scripts\\python.exe audit\\tools\\run_static_audit.py --skip-network
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "audit" / "reports" / "fase1"
TOOLS = ROOT / ".audit-venv" / "Scripts"


def exe(name: str) -> str:
    candidate = TOOLS / f"{name}.exe"
    return str(candidate if candidate.exists() else name)


def run(label: str, args: list[str], out_file: str, timeout: int = 900, check_json: bool = False) -> dict:
    """Ejecuta una herramienta y guarda su salida.

    Nunca lanza excepción: si el binario no existe o expira el timeout, el
    manifiesto registra el error para que la fase sea reproducible y auditable.
    """
    started = datetime.now(timezone.utc)
    stdout = ""
    stderr = ""
    returncode: int | None = None
    error: str | None = None
    try:
        proc = subprocess.run(
            args,
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        stdout = proc.stdout or ""
        stderr = proc.stderr or ""
        returncode = proc.returncode
    except FileNotFoundError as exc:
        error = f"herramienta no encontrada: {exc}"
        stderr = error
    except subprocess.TimeoutExpired as exc:
        error = f"timeout tras {timeout}s"
        stdout = (exc.stdout or "") if isinstance(exc.stdout, str) else ""
        stderr = (exc.stderr or "") if isinstance(exc.stderr, str) else error
    except Exception as exc:  # noqa: BLE001 - el manifiesto debe registrar cualquier fallo
        error = f"{type(exc).__name__}: {exc}"
        stderr = error

    OUTPUT = OUT / out_file
    OUTPUT.write_text(stdout, encoding="utf-8")
    if stderr:
        (OUT / f"{label}.stderr.txt").write_text(stderr, encoding="utf-8")

    valid_json = None
    if check_json:
        try:
            json.loads(stdout or "{}")
            valid_json = True
        except json.JSONDecodeError:
            valid_json = False

    result = {
        "label": label,
        "command": " ".join(args),
        "returncode": returncode,
        "stdout_chars": len(stdout),
        "stderr_chars": len(stderr),
        "out_file": out_file,
        "valid_json": valid_json,
        "error": error,
        "started_at": started.isoformat(),
        "duration_s": round((datetime.now(timezone.utc) - started).total_seconds(), 1),
    }
    print(
        f"[{label:12s}] rc={str(returncode):<4s} "
        f"json={str(valid_json):5s} {result['duration_s']:6.1f}s -> {out_file}"
    )
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-network", action="store_true")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)

    results: list[dict] = []

    results.append(
        run(
            "ruff_json",
            [exe("ruff"), "check", "backend", "--output-format", "json"],
            "ruff.json",
            check_json=True,
        )
    )
    results.append(
        run(
            "ruff_stats",
            [exe("ruff"), "check", "backend", "--statistics"],
            "ruff_statistics.txt",
        )
    )
    results.append(
        run(
            "bandit",
            [exe("bandit"), "-r", "backend", "-f", "json", "-q"],
            "bandit.json",
            check_json=True,
        )
    )
    if not args.skip_network:
        results.append(
            run(
                "pip_audit",
                [exe("pip-audit"), "-r", "backend/requirements.txt", "-f", "json"],
                "pip_audit.json",
                timeout=900,
                check_json=True,
            )
        )
    results.append(
        run(
            "radon_cc",
            [exe("radon"), "cc", "backend", "-s", "-a", "-j"],
            "radon_cc.json",
            check_json=True,
        )
    )
    results.append(
        run(
            "radon_mi",
            [exe("radon"), "mi", "backend", "-s", "-j"],
            "radon_mi.json",
            check_json=True,
        )
    )
    results.append(
        run(
            "vulture",
            [exe("vulture"), "backend", "--min-confidence", "80"],
            "vulture.txt",
        )
    )
    if not args.skip_network:
        results.append(
            run(
                "semgrep",
                [
                    exe("semgrep"),
                    # `--config auto` exige métricas activas; usamos packs
                    # explícitos para poder mantener `--metrics off`.
                    "--config",
                    "p/python",
                    "--config",
                    "p/security-audit",
                    "--json",
                    "--quiet",
                    "--metrics",
                    "off",
                    "--exclude",
                    "backend/tests",
                    "--exclude",
                    "audit",
                    "backend",
                ],
                "semgrep.json",
                timeout=1200,
                check_json=True,
            )
        )
    results.append(
        run(
            "detect_secrets",
            [
                # Sin --all-files: detect-secrets escanea solo archivos
                # rastreados por git, evitando node_modules/.venv y logs.
                exe("detect-secrets"),
                "scan",
                "--exclude-files",
                r"package-lock\.json",
            ],
            "detect_secrets.json",
            check_json=True,
        )
    )
    results.append(
        run(
            # trufflehog 2.x (PyPI) exige un git_url posicional aunque se
            # use --repo_path. Se escanea el historial completo de la rama.
            "trufflehog",
            [
                exe("trufflehog"),
                "--json",
                "--regex",
                "--entropy",
                "True",
                "--repo_path",
                ".",
                "file://.",
            ],
            "trufflehog.jsonl",
            timeout=600,
        )
    )

    manifest = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "python": sys.version,
        "results": results,
    }
    (OUT / "run_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\nManifiesto: {(OUT / 'run_manifest.json').relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
