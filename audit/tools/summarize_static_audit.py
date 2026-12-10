"""Resume las salidas crudas de Fase 1 en un único JSON reproducible.

Lee `audit/reports/fase1/*` y escribe `audit/metrics/static_audit_fase1.json`.
No interpreta los hallazgos: solo cuenta y ordena lo que reportaron las
herramientas, para que el informe pueda citar cifras verificables.

Uso:
  .\\.venv\\Scripts\\python.exe audit\\tools\\summarize_static_audit.py
"""

from __future__ import annotations

import collections
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPORTS = ROOT / "audit" / "reports" / "fase1"
OUT = ROOT / "audit" / "metrics" / "static_audit_fase1.json"


def load_json(name: str):
    path = REPORTS / name
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8-sig"))


def load_jsonl(name: str) -> list[dict]:
    path = REPORTS / name
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]


def main() -> int:
    summary: dict = {
        "fase": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "reports_dir": str(REPORTS.relative_to(ROOT)),
    }

    ruff = load_json("ruff.json") or []
    summary["ruff"] = {
        "total": len(ruff),
        "by_rule": dict(collections.Counter(item["code"] for item in ruff).most_common()),
        "by_file_top": dict(
            collections.Counter(
                item["filename"].replace("\\", "/").split("/backend/")[-1] for item in ruff
            ).most_common(10)
        ),
    }

    bandit = load_json("bandit.json") or {}
    results = bandit.get("results", [])
    summary["bandit"] = {
        "total": len(results),
        "by_severity": dict(collections.Counter(item.get("issue_severity") for item in results)),
        "by_confidence": dict(collections.Counter(item.get("issue_confidence") for item in results)),
        "by_test": dict(collections.Counter(item.get("test_id") for item in results).most_common()),
    }

    pip_audit = load_json("pip_audit.json") or {}
    dependencies = pip_audit.get("dependencies", [])
    vulns = [
        {"name": dep["name"], "version": dep["version"], "vulns": dep["vulns"]}
        for dep in dependencies
        if dep.get("vulns")
    ]
    summary["pip_audit"] = {
        "dependencies": len(dependencies),
        "vulnerable_dependencies": len(vulns),
        "vulns": vulns,
    }

    radon_cc = load_json("radon_cc.json") or {}
    blocks = []
    for filename, entries in radon_cc.items():
        for entry in entries:
            blocks.append(
                {
                    "complexity": entry["complexity"],
                    "rank": entry["rank"],
                    "file": filename.replace("\\", "/"),
                    "name": entry["name"],
                    "line": entry["lineno"],
                    "type": entry["type"],
                }
            )
    blocks.sort(key=lambda item: item["complexity"], reverse=True)
    summary["radon_cc"] = {
        "blocks": len(blocks),
        "by_rank": {rank: sum(1 for item in blocks if item["rank"] == rank) for rank in "ABCDEF"},
        "top": blocks[:10],
    }

    radon_mi = load_json("radon_mi.json") or {}
    mi_files = [
        {"file": filename.replace("\\", "/"), "mi": value["mi"], "rank": value["rank"]}
        for filename, value in radon_mi.items()
        if isinstance(value, dict) and "mi" in value
    ]
    mi_files.sort(key=lambda item: item["mi"])
    summary["radon_mi"] = {
        "files": len(mi_files),
        "by_rank": {rank: sum(1 for item in mi_files if item["rank"] == rank) for rank in "ABC"},
        "lowest": mi_files[:5],
    }

    vulture_path = REPORTS / "vulture.txt"
    vulture_lines = (
        [line for line in vulture_path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
        if vulture_path.exists()
        else []
    )
    summary["vulture"] = {"total": len(vulture_lines), "lines": vulture_lines}

    semgrep = load_json("semgrep.json") or {}
    summary["semgrep"] = {
        "results": len(semgrep.get("results", [])),
        "errors": len(semgrep.get("errors", [])),
        "scanned_files": len(semgrep.get("paths", {}).get("scanned", [])),
    }

    detect_secrets = load_json("detect_secrets.json") or {}
    summary["detect_secrets"] = {
        "files_with_hits": len(detect_secrets.get("results", {})),
        "hits": sum(len(items) for items in detect_secrets.get("results", {}).values()),
    }

    trufflehog = load_jsonl("trufflehog.jsonl")
    summary["trufflehog"] = {
        "findings": len(trufflehog),
        "by_path": dict(collections.Counter(item.get("path") for item in trufflehog)),
        "by_reason": dict(collections.Counter(item.get("reason") for item in trufflehog)),
    }

    eslint = load_json("eslint.json") or []
    eslint_messages = [message for file in eslint for message in file.get("messages", [])]
    summary["eslint"] = {
        "files": len(eslint),
        "messages": len(eslint_messages),
        "by_rule": dict(collections.Counter(message.get("ruleId") for message in eslint_messages).most_common()),
    }

    npm_audit = load_json("npm_audit.json") or {}
    vulnerabilities = npm_audit.get("vulnerabilities", {})
    summary["npm_audit"] = {
        "total": len(vulnerabilities),
        "by_severity": dict(collections.Counter(item["severity"] for item in vulnerabilities.values())),
        "packages": {
            name: {"severity": item["severity"], "range": item["range"], "isDirect": item.get("isDirect", False)}
            for name, item in vulnerabilities.items()
        },
    }

    jscpd = load_json("jscpd-report.json") or {}
    summary["jscpd"] = jscpd.get("statistics", {}).get("total", {})

    summary["manual_review"] = {
        "f823_subprocess_local": "ruff F823 en backend/tools/app_interaction_tools.py:37 (import local en :62)",
        "ipc_raw_paths": [
            "frontend-pet/preload.js:11 readVrmFile",
            "frontend-pet/preload.js:19 readAnimationFile",
            "frontend-pet/main.js:1106 read-animation-file",
        ],
        "csp_absent": ["frontend-pet/index.html", "frontend-pet/control.html"],
        "ws_no_origin_token": "backend/server/ws_server.py:54",
        "electron_no_sandbox": "frontend-pet/main.js:10",
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Resumen escrito en {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
