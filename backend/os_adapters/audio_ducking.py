"""Audio Ducking opcional en Windows (reduce temporalmente el volumen de otras apps)."""

from __future__ import annotations

import importlib.util
import logging
import os

logger = logging.getLogger(__name__)


class AudioDucker:
    """Atenúa sesiones de audio externas mientras Sora habla o escucha si pycaw está disponible."""

    def __init__(self, enabled: bool = True, duck_factor: float = 0.35) -> None:
        self.enabled = enabled and os.name == "nt" and importlib.util.find_spec("pycaw") is not None
        self.duck_factor = max(0.1, min(0.9, duck_factor))
        self._saved_volumes: dict[int, float] = {}

    def duck(self) -> None:
        if not self.enabled or self._saved_volumes:
            return
        try:
            from pycaw.pycaw import AudioUtilities, ISimpleAudioVolume

            my_pid = os.getpid()
            for session in AudioUtilities.GetAllSessions():
                if not session.Process or session.Process.pid == my_pid:
                    continue
                vol = session._ctl.QueryInterface(ISimpleAudioVolume)
                cur = float(vol.GetMasterVolume())
                if cur > 0.05:
                    self._saved_volumes[session.Process.pid] = cur
                    vol.SetMasterVolume(cur * self.duck_factor, None)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Audio ducking no disponible: %s", exc)
            self._saved_volumes.clear()

    def restore(self) -> None:
        if not self.enabled or not self._saved_volumes:
            return
        try:
            from pycaw.pycaw import AudioUtilities, ISimpleAudioVolume

            for session in AudioUtilities.GetAllSessions():
                if not session.Process:
                    continue
                pid = session.Process.pid
                if pid in self._saved_volumes:
                    vol = session._ctl.QueryInterface(ISimpleAudioVolume)
                    vol.SetMasterVolume(self._saved_volumes[pid], None)
        except Exception as exc:  # noqa: BLE001
            logger.debug("No se pudo restaurar volumen: %s", exc)
        finally:
            self._saved_volumes.clear()
