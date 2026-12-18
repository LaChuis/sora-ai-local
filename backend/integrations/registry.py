"""Registro central de integraciones: esquemas, despacho seguro, estado y eventos."""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from pathlib import Path
from typing import Any

from integrations.base import Integration, IntegrationEvent, ToolSpec
from integrations.config_store import IntegrationConfigStore
from integrations.events import EventBus
from integrations.inbound import InboundChannel
from integrations.policy import REMOTE_DOMAINS, is_remote_turn
from integrations.secrets import SecretStore

logger = logging.getLogger(__name__)

_SENSITIVE_KEY_RE = re.compile(
    r"(token|secret|key|password|passwd|credential|authorization|cookie)",
    re.IGNORECASE,
)


def redact_args(arguments: dict[str, Any] | None) -> dict[str, Any]:
    """Oculta valores sensibles antes de registrar argumentos en logs."""
    out: dict[str, Any] = {}
    for key, value in (arguments or {}).items():
        if _SENSITIVE_KEY_RE.search(str(key)):
            out[str(key)] = "***"
        elif isinstance(value, dict):
            out[str(key)] = redact_args(value)
        else:
            out[str(key)] = value
    return out


class IntegrationRegistry:
    """Orquesta adaptadores registrados: filtra por habilitado/configurado y ejecuta con guardas."""

    def __init__(
        self,
        *,
        config_path: Path | None = None,
        secrets: SecretStore | None = None,
        confirmations: Any = None,
        event_bus: EventBus | None = None,
        inbound: InboundChannel | None = None,
        failure_threshold: int = 3,
        cooldown_seconds: float = 60.0,
    ) -> None:
        self.config = IntegrationConfigStore(config_path)
        self.secrets = secrets or SecretStore()
        self.confirmations = confirmations
        self.event_bus = event_bus or EventBus()
        self.inbound = inbound or InboundChannel()
        self._integrations: dict[str, Integration] = {}
        self._failure_threshold = max(1, int(failure_threshold))
        self._cooldown_seconds = float(cooldown_seconds)
        self._failures: dict[str, int] = {}
        self._open_until: dict[str, float] = {}
        self._started: set[str] = set()

    # ------------------------------------------------------------------ registro
    def register(self, integration: Integration) -> None:
        self._integrations[integration.id] = integration

    def get(self, integration_id: str) -> Integration | None:
        return self._integrations.get(str(integration_id))

    def listar(self) -> list[Integration]:
        return list(self._integrations.values())

    def is_enabled(self, integration_id: str) -> bool:
        return self.config.is_enabled(integration_id)

    def _is_active(self, integration: Integration) -> bool:
        if not self.config.is_enabled(integration.id):
            return False
        try:
            return bool(integration.configurado())
        except Exception as exc:  # noqa: BLE001
            logger.warning("Error consultando 'configurado' de %s: %s", integration.id, exc)
            return False

    def _active_integrations(self) -> list[Integration]:
        return [integ for integ in self._integrations.values() if self._is_active(integ)]

    def _specs(self) -> list[tuple[Integration, ToolSpec]]:
        out: list[tuple[Integration, ToolSpec]] = []
        for integ in self._active_integrations():
            try:
                specs = integ.tools()
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error obteniendo tools de %s: %s", integ.id, exc)
                continue
            for spec in specs or []:
                out.append((integ, spec))
        return out

    def tool_spec(self, name: str) -> tuple[Integration, ToolSpec] | None:
        for integ, spec in self._specs():
            if spec.name == name:
                return integ, spec
        return None

    # ------------------------------------------------------------------ esquemas
    def schemas(self) -> list[dict[str, Any]]:
        return [spec.schema for _, spec in self._specs()]

    def dominios(self) -> set[str]:
        out: set[str] = set()
        for integ in self._active_integrations():
            for dom in integ.dominios or ():
                if dom:
                    out.add(dom)
        return out

    def dominios_por_tool(self) -> dict[str, tuple[str, ...]]:
        out: dict[str, tuple[str, ...]] = {}
        for integ, spec in self._specs():
            out[spec.name] = tuple(integ.dominios or ())
        return out

    def tool_hints(self) -> str:
        parts: list[str] = []
        for integ in self._active_integrations():
            hints = getattr(integ, "tool_hints", None)
            if not hints:
                continue
            try:
                words = hints() if callable(hints) else hints
            except Exception:  # noqa: BLE001
                continue
            for word in words or ():
                if word:
                    parts.append(re.escape(str(word)))
        return "|".join(parts)

    # ------------------------------------------------------------------ ejecución
    async def try_execute(self, name: str, arguments: dict[str, Any] | None = None) -> str | None:
        """Ejecuta una tool de integración; devuelve None si el nombre no pertenece al registro."""
        found = self.tool_spec(name)
        if found is None:
            return None
        integ, spec = found
        if is_remote_turn() and not any(dom in REMOTE_DOMAINS for dom in (integ.dominios or ())):
            return f"La integración '{integ.nombre}' no está permitida en una petición remota."
        args = dict(arguments or {})
        request_id = uuid.uuid4().hex[:8]

        if self._open_until.get(integ.id, 0.0) > time.monotonic():
            return (
                f"La integración '{integ.nombre}' está temporalmente pausada por fallos repetidos; "
                "intenta de nuevo en un momento."
            )

        if spec.requires_confirmation():
            if self.confirmations is None:
                return "Acción bloqueada por falta de confirmación humana."
            details = f"{name}({', '.join(f'{k}={v}' for k, v in redact_args(args).items())})"
            approved, msg = await self.confirmations.request_confirmation(
                action_type=f"integracion:{integ.id}",
                summary=f"Acción en {integ.nombre}",
                details=details,
            )
            if not approved:
                return f"Acción cancelada por seguridad ({msg})."

        started = time.perf_counter()
        timeout_s = max(0.1, float(spec.timeout))
        try:
            result = await asyncio.wait_for(
                integ.execute(name, args),
                timeout=timeout_s,
            )
            text = str(result)
            self._failures[integ.id] = 0
            logger.info(
                "[INTEGRACION %s] tool=%s args=%s dur=%.0fms ok",
                integ.id,
                name,
                redact_args(args),
                (time.perf_counter() - started) * 1000.0,
            )
            return text
        except asyncio.TimeoutError:
            self._register_failure(integ.id)
            logger.warning(
                "[INTEGRACION %s] tool=%s req=%s timeout tras %.1fs",
                integ.id,
                name,
                request_id,
                timeout_s,
            )
            return f"La integración '{integ.nombre}' no respondió a tiempo."
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self._register_failure(integ.id)
            logger.exception(
                "[INTEGRACION %s] tool=%s args=%s req=%s error",
                integ.id,
                name,
                redact_args(args),
                request_id,
            )
            return f"Error en la integración '{integ.nombre}': {exc}"

    def _register_failure(self, integration_id: str) -> None:
        count = self._failures.get(integration_id, 0) + 1
        self._failures[integration_id] = count
        if count >= self._failure_threshold:
            self._open_until[integration_id] = time.monotonic() + self._cooldown_seconds
            self._failures[integration_id] = 0

    async def try_fast_intent(self, text: str) -> str | None:
        """Atajos deterministas declarados por integraciones activas (pasan por try_execute)."""
        for integ in self._active_integrations():
            if is_remote_turn() and not any(dom in REMOTE_DOMAINS for dom in (integ.dominios or ())):
                continue
            fast = getattr(integ, "fast_intent", None)
            if not callable(fast):
                continue
            try:
                match = fast(text)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error en fast_intent de %s: %s", integ.id, exc)
                continue
            if not match:
                continue
            try:
                tool_name, args, emotion = match
            except Exception:  # noqa: BLE001
                logger.warning("fast_intent de %s devolvió un formato inválido.", integ.id)
                continue
            result = await self.try_execute(str(tool_name), dict(args or {}))
            if result is None:
                continue
            return f"[{emotion or 'hablando'}] {result}"
        return None

    # ------------------------------------------------------------------ ciclo de vida
    async def start_all(self) -> None:
        for integ in list(self._integrations.values()):
            if not self.config.is_enabled(integ.id):
                continue
            try:
                await asyncio.wait_for(integ.start(self.event_bus.emit), timeout=15.0)
                self._started.add(integ.id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.warning("No se pudo iniciar integración %s: %s", integ.id, exc)

    async def stop_all(self) -> None:
        for integ_id in list(self._started):
            integ = self._integrations.get(integ_id)
            if integ is None:
                self._started.discard(integ_id)
                continue
            try:
                await asyncio.wait_for(integ.stop(), timeout=5.0)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error deteniendo integración %s: %s", integ_id, exc)
            finally:
                self._started.discard(integ_id)

    # ------------------------------------------------------------------ estado / UI
    def estado_of(self, integ: Integration) -> dict[str, Any]:
        cfg = self.config.get(integ.id)
        try:
            own = integ.estado()
        except Exception as exc:  # noqa: BLE001
            own = {"error": str(exc)}
        if not isinstance(own, dict):
            own = {}
        configurado = False
        try:
            configurado = bool(integ.configurado())
        except Exception:  # noqa: BLE001
            configurado = False
        return {
            "id": integ.id,
            "nombre": getattr(integ, "nombre", integ.id),
            "dominios": list(getattr(integ, "dominios", ()) or ()),
            "requiere_internet": bool(getattr(integ, "requiere_internet", False)),
            "habilitado": bool(cfg["habilitado"]),
            "configurado": configurado,
            "conectado": bool(own.get("conectado", False)),
            "auth_disponible": callable(getattr(integ, "start_auth", None)),
            "error": str(own.get("error", "") or ""),
            "detalles": own.get("detalles") if isinstance(own.get("detalles"), dict) else {},
        }

    def estado(self) -> list[dict[str, Any]]:
        return [self.estado_of(integ) for integ in self._integrations.values()]

    def update_config(
        self,
        integration_id: str,
        *,
        habilitado: bool | None = None,
        ajustes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        integ = self._integrations.get(integration_id)
        if integ is None:
            raise KeyError(integration_id)
        clean_ajustes = ajustes
        sanitize = getattr(integ, "sanitize_config", None)
        if callable(sanitize) and ajustes is not None:
            clean_ajustes = sanitize(dict(ajustes))
        return self.config.set(integration_id, habilitado=habilitado, ajustes=clean_ajustes)

    async def test_integration(self, integration_id: str) -> dict[str, Any] | None:
        integ = self.get(integration_id)
        if integ is None:
            return None
        try:
            if not integ.configurado():
                return {"ok": False, "mensaje": "La integración aún no está configurada."}
            test_fn = getattr(integ, "test", None)
            if callable(test_fn):
                res = test_fn()
                if asyncio.iscoroutine(res):
                    res = await asyncio.wait_for(res, timeout=10.0)
                data = res if isinstance(res, dict) else {"ok": True, "mensaje": str(res or "Conexión correcta.")}
            else:
                data = {"ok": True, "mensaje": "Integración configurada."}
            data.setdefault("ok", True)
            data.setdefault("mensaje", "Conexión correcta." if data["ok"] else "Error de conexión.")
            return data
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "mensaje": f"Error al probar la integración: {exc}"}

    # ------------------------------------------------------------------ auth / credenciales
    async def start_auth(self, integration_id: str) -> dict[str, Any] | None:
        integ = self.get(integration_id)
        if integ is None:
            return None
        fn = getattr(integ, "start_auth", None)
        if not callable(fn):
            return {"ok": False, "error": "Esta integración no requiere autenticación."}
        res = fn()
        if asyncio.iscoroutine(res):
            res = await res
        return res if isinstance(res, dict) else {"ok": True}

    async def handle_auth_callback(self, integration_id: str, params: dict[str, Any]) -> dict[str, Any] | None:
        integ = self.get(integration_id)
        if integ is None:
            return None
        fn = getattr(integ, "handle_auth_callback", None)
        if not callable(fn):
            return {"ok": False, "error": "Esta integración no tiene callback de autenticación."}
        res = fn(params)
        if asyncio.iscoroutine(res):
            res = await res
        return res if isinstance(res, dict) else {"ok": True}

    async def delete_credentials(self, integration_id: str) -> int | None:
        integ = self.get(integration_id)
        if integ is None:
            return None
        removed = self.secrets.delete_prefix(f"{integration_id}:")
        fn = getattr(integ, "on_disconnect", None)
        if callable(fn):
            try:
                res = fn()
                if asyncio.iscoroutine(res):
                    await res
            except Exception as exc:  # noqa: BLE001
                logger.warning("Error en on_disconnect de %s: %s", integration_id, exc)
        return removed

    # ------------------------------------------------------------------ entrada externa
    async def submit_inbound(self, texto: str, origen: str = "externo", hablar: bool = True) -> str:
        return await self.inbound.submit(texto, origen=origen, hablar=hablar)

    def __repr__(self) -> str:  # pragma: no cover - diagnóstico
        return f"IntegrationRegistry(integrations={sorted(self._integrations)})"


__all__ = ["IntegrationRegistry", "IntegrationEvent", "redact_args"]
