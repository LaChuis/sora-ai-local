"""Política de comandos para la herramienta ``ejecutar_comando`` (P0-3).

El diseño es *fail-closed* y sustituye la blacklist de patrones por una
allowlist de ejecutables de desarrollo. Nunca se invoca un shell: el comando se
parsea a argv y se ejecuta con ``shell=False``.

Reglas:
* solo ejecutables de la allowlist, resueltos con ``shutil.which``;
* sin metacaracteres de shell ni saltos de línea;
* sin rutas absolutas ni ``..`` en argumentos;
* los comandos que no son de solo lectura exigen confirmación humana;
* la blacklist histórica se mantiene como defensa adicional.
"""

from __future__ import annotations

import re
import shlex
import shutil
from dataclasses import dataclass
from pathlib import Path

from tools.confirmation_manager import is_dangerous_command

_ALLOWED_EXECUTABLES: frozenset[str] = frozenset(
    {
        "python",
        "python3",
        "py",
        "node",
        "npm",
        "npx",
        "git",
        "pytest",
        "ruff",
        "pip",
        "pip3",
        "mypy",
        "black",
        "isort",
    }
)

_SHELL_METACHARS = frozenset(";&|<>`$(){}\n\r\x00")

# Tokens que permiten escapar de la allowlist o descargar/ejecutar contenido.
_BLOCKED_TOKENS = re.compile(
    r"(?i)(?:^|[\s\"'])("
    r"-command|-encodedcommand|-enc|-e\b|iex\b|invoke-expression|"
    r"start-process|downloadstring|frombase64string|--no-index"
    r")"
)

_MUTATING_GIT_FLAGS = frozenset(
    {"-d", "-D", "-m", "--delete", "--force", "-f", "--hard", "--output"}
)


@dataclass(frozen=True)
class CommandDecision:
    """Resultado de evaluar un comando antes de ejecutarlo."""

    allowed: bool
    requires_confirmation: bool
    argv: tuple[str, ...]
    reason: str


def _strip_quotes(token: str) -> str:
    if len(token) >= 2 and token[0] == token[-1] and token[0] in "'\"":
        return token[1:-1]
    return token


def _tokenize(command: str) -> tuple[list[str], str]:
    """Divide el comando sin expandir variables ni interpretar el shell."""
    try:
        raw = shlex.split(command, posix=False)
    except ValueError as exc:
        return [], f"comillas sin cerrar ({exc})"

    tokens: list[str] = []
    for raw_token in raw:
        token = _strip_quotes(raw_token.strip())
        if not token:
            return [], "argumento vacío"
        if "'" in token or '"' in token or "`" in token:
            return [], f"comillas anidadas no permitidas en «{token}»"
        tokens.append(token)
    if not tokens:
        return [], "comando vacío"
    return tokens, ""


def _is_outside_workspace(token: str) -> bool:
    if token.startswith(("\\\\", "//")):
        return True
    path = Path(token)
    if path.is_absolute():
        return True
    return ".." in path.parts


def _is_read_only(tokens: list[str]) -> bool:
    exe = Path(tokens[0]).stem.lower()
    args = tokens[1:]

    if exe in {"python", "python3", "py"}:
        return args in (["--version"], ["-V"])
    if exe in {"node", "npm", "npx"}:
        return args in (["--version"], ["-v"])
    if exe in {"ruff", "mypy", "black", "isort"}:
        return args == ["--version"]
    if exe == "pytest":
        return "--collect-only" in args
    if exe in {"pip", "pip3"}:
        return bool(args) and args[0] in {"list", "show", "freeze", "--version"}
    if exe == "git":
        if any(arg in _MUTATING_GIT_FLAGS for arg in args):
            return False
        subcommand = next((arg for arg in args if not arg.startswith("-")), "")
        if subcommand in {"status", "log", "show", "rev-parse", "ls-files", "describe"}:
            return True
        if subcommand == "diff":
            return True
        if subcommand == "branch":
            # ``git branch`` sin nombre lista; con nombre crea.
            return all(arg.startswith("-") for arg in args[1:])
    return False


def evaluate_command(command: str, workspace: Path) -> CommandDecision:
    """Evalúa ``command`` y devuelve la decisión de política."""
    del workspace  # reservado para futuras comprobaciones de rutas resueltas
    cmd = command.strip()
    if not cmd:
        return CommandDecision(False, False, (), "comando vacío")

    bad_chars = sorted({char for char in cmd if char in _SHELL_METACHARS})
    if bad_chars:
        printable = ", ".join(repr(char) for char in bad_chars)
        return CommandDecision(
            False, False, (), f"metacaracteres de shell no permitidos ({printable})"
        )

    blocked = _BLOCKED_TOKENS.search(cmd)
    if blocked:
        return CommandDecision(
            False, False, (), f"token bloqueado «{blocked.group(1)}»"
        )

    tokens, error = _tokenize(cmd)
    if error:
        return CommandDecision(False, False, (), error)

    if tokens[0].lower() not in _ALLOWED_EXECUTABLES:
        return CommandDecision(
            False,
            False,
            (),
            f"ejecutable «{tokens[0]}» no permitido; usa la allowlist de desarrollo",
        )

    resolved = shutil.which(tokens[0])
    if not resolved:
        return CommandDecision(
            False, False, (), f"ejecutable «{tokens[0]}» no instalado o no encontrado"
        )

    for token in tokens[1:]:
        if token.startswith("-"):
            continue
        if _is_outside_workspace(token):
            return CommandDecision(
                False, False, (), f"ruta fuera del workspace no permitida: «{token}»"
            )

    dangerous, danger_reason = is_dangerous_command(cmd)
    requires_confirmation = (not _is_read_only(tokens)) or dangerous
    reason = danger_reason if dangerous else "requiere confirmación"
    return CommandDecision(
        True,
        requires_confirmation,
        (resolved, *tokens[1:]),
        reason if requires_confirmation else "solo lectura",
    )
