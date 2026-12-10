"""Telemetría mínima por turno (Fase 0 de auditoría).

Objetivo: disponer de una línea JSONL por turno con `request_id`, ruta, tiempos por
etapa (router, primer token, herramientas, TTFA de TTS) y contabilidad de tokens
reportada por Ollama. El diseño es deliberadamente conservador:

* Si no hay un turno activo, todas las funciones son no-op.
* Si la escritura falla (permisos, disco), se registra en debug y la app continúa.
* No se guarda el texto del usuario ni la respuesta, solo metadatos y longitudes.

Configuración por entorno:
  SORA_METRICS_ENABLED=0|1     (por defecto 1)
  SORA_METRICS_PATH=<ruta>     (por defecto <repo>/audit/metrics/turns.jsonl)
"""

from __future__ import annotations

import contextvars
import json
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

_ENABLED = os.environ.get("SORA_METRICS_ENABLED", "1").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
_DEFAULT_PATH = Path(__file__).resolve().parents[2] / "audit" / "metrics" / "turns.jsonl"
_METRICS_PATH = Path(os.environ.get("SORA_METRICS_PATH", str(_DEFAULT_PATH)))
_WRITE_LOCK = threading.Lock()

_current: contextvars.ContextVar["TurnRecorder | None"] = contextvars.ContextVar(
    "sora_turn_recorder", default=None
)


@dataclass
class TurnRecorder:
    """Acumula las métricas de un turno y las persiste como una línea JSONL."""

    source: str = "voz"
    request_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    started_at: float = field(default_factory=time.perf_counter)
    ts: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    )

    route: str | None = None
    router_source: str | None = None
    router_ms: float | None = None
    first_token_ms: float | None = None
    tool_ms: float = 0.0
    tools: list[str] = field(default_factory=list)
    steps: int = 0
    tool_calls_total: int = 0
    tool_calls_invalid: int = 0
    ttfa_ms: float | None = None
    tokens_prompt: int = 0
    tokens_completion: int = 0
    emotion: str | None = None
    ok: bool = True
    error: str | None = None
    reply_chars: int = 0
    extra: dict[str, Any] = field(default_factory=dict)

    def elapsed_ms(self) -> float:
        return (time.perf_counter() - self.started_at) * 1000.0

    def mark_first_token(self) -> None:
        if self.first_token_ms is None:
            self.first_token_ms = self.elapsed_ms()

    def mark_ttfa(self) -> None:
        if self.ttfa_ms is None:
            self.ttfa_ms = self.elapsed_ms()

    def add_tool(self, name: str, duration_ms: float) -> None:
        self.tools.append(name)
        self.tool_ms += duration_ms

    def add_usage(self, prompt_tokens: Any, completion_tokens: Any) -> None:
        try:
            self.tokens_prompt += int(prompt_tokens or 0)
            self.tokens_completion += int(completion_tokens or 0)
        except (TypeError, ValueError):
            pass

    def to_record(self) -> dict[str, Any]:
        return {
            "ts": self.ts,
            "request_id": self.request_id,
            "source": self.source,
            "route": self.route,
            "router_source": self.router_source,
            "router_ms": _round(self.router_ms),
            "first_token_ms": _round(self.first_token_ms),
            "tool_ms": _round(self.tool_ms),
            "tools": self.tools,
            "steps": self.steps,
            "tool_calls_total": self.tool_calls_total,
            "tool_calls_invalid": self.tool_calls_invalid,
            "ttfa_ms": _round(self.ttfa_ms),
            "tokens_prompt": self.tokens_prompt,
            "tokens_completion": self.tokens_completion,
            "emotion": self.emotion,
            "ok": self.ok,
            "error": self.error,
            "reply_chars": self.reply_chars,
            "total_ms": _round(self.elapsed_ms()),
            **self.extra,
        }


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def start_turn(source: str = "voz") -> TurnRecorder:
    """Crea y activa el recorder del turno actual."""
    recorder = TurnRecorder(source=source)
    _current.set(recorder)
    return recorder


def current() -> TurnRecorder | None:
    return _current.get()


def finish_turn(recorder: TurnRecorder, reply: str = "") -> dict[str, Any]:
    """Cierra el turno y escribe la línea JSONL (errores nunca rompen el flujo)."""
    recorder.reply_chars = len(reply or "")
    record = recorder.to_record()
    _current.set(None)
    if not _ENABLED:
        return record
    try:
        _METRICS_PATH.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(record, ensure_ascii=False)
        with _WRITE_LOCK:
            with _METRICS_PATH.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception as exc:  # noqa: BLE001 - la telemetría nunca debe tumbar un turno
        logger.debug("No se pudo escribir la métrica del turno: %s", exc)
    return record


def metrics_path() -> Path:
    return _METRICS_PATH
