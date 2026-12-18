"""Contrato común para integraciones externas de Sora."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Protocol, runtime_checkable


class ToolPolicy(str, Enum):
    """Nivel de riesgo de una herramienta aportada por una integración."""

    READ = "read"
    WRITE = "write"
    SPEND = "spend"


@dataclass(frozen=True)
class ToolSpec:
    """Herramienta expuesta al LLM por una integración."""

    name: str
    schema: dict[str, Any]
    policy: ToolPolicy = ToolPolicy.READ
    timeout: float = 5.0
    confirmar: bool | None = None

    def requires_confirmation(self) -> bool:
        if self.policy is ToolPolicy.READ:
            return False
        if self.policy is ToolPolicy.SPEND:
            return True
        if self.confirmar is None:
            return True
        return bool(self.confirmar)


@dataclass
class IntegrationEvent:
    """Evento normalizado emitido por una integración hacia Sora."""

    origen: str
    tipo: str
    datos: dict[str, Any] = field(default_factory=dict)
    requiere_voz: bool = False
    texto_voz: str = ""
    prioridad: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "origen": self.origen,
            "tipo": self.tipo,
            "datos": self.datos,
            "requiere_voz": self.requiere_voz,
            "texto_voz": self.texto_voz,
            "prioridad": self.prioridad,
        }


EventEmitter = Callable[[IntegrationEvent], Awaitable[None]]


@runtime_checkable
class Integration(Protocol):
    """Contrato que debe cumplir cada adaptador de integración.

    Métodos opcionales reconocidos por el registro (duck typing):
      - fast_intent(text) -> (tool_name, args, emotion) | None
      - start_auth() -> dict | Awaitable[dict]
      - handle_auth_callback(params: dict) -> dict | Awaitable[dict]
      - on_disconnect() -> None | Awaitable[None]
      - test() -> dict | Awaitable[dict]
      - tool_hints() -> iterable[str] | tuple[str, ...]
    """

    id: str
    nombre: str
    dominios: tuple[str, ...]
    requiere_internet: bool

    def configurado(self) -> bool: ...

    def tools(self) -> list[ToolSpec]: ...

    async def start(self, emit: EventEmitter) -> None: ...

    async def stop(self) -> None: ...

    async def execute(self, tool: str, args: dict[str, Any]) -> str: ...

    def estado(self) -> dict[str, Any]: ...
