"""Herramientas de interacción con aplicaciones y GUI del sistema operativo (Windows).
Permite escribir texto en ventanas activas, enviar atajos de teclado, enfocar ventanas y simular clics.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import time
from typing import Any

logger = logging.getLogger(__name__)


def enfocar_ventana(titulo_o_app: str) -> str:
    """Busca y enfoca una ventana abierta por coincidencia en su título."""
    limpio = titulo_o_app.strip().lower()
    if not limpio:
        return "Error: No se especificó el título de la ventana a enfocar."

    try:
        import pygetwindow as gw

        all_windows = gw.getAllWindows()
        matches = [w for w in all_windows if limpio in (w.title or "").lower() and w.title.strip()]

        if not matches:
            # Si no estaba abierta la ventana, intentamos abrir la aplicación para no frustrar al usuario
            try:
                from tools.local_tools import APP_ALIASES
                for alias_k, paths in APP_ALIASES.items():
                    if alias_k == limpio or alias_k in limpio or limpio in alias_k:
                        NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
                        for p in paths:
                            if os.path.exists(p):
                                subprocess.Popen([p], shell=False, creationflags=NO_WINDOW)
                                return f"La aplicación {alias_k} no estaba abierta, así que la acabo de iniciar."
                            resolved = shutil.which(p)
                            if resolved:
                                subprocess.Popen([resolved], shell=False, creationflags=NO_WINDOW)
                                return f"La aplicación {alias_k} no estaba abierta, así que la acabo de iniciar."
            except Exception:
                pass

            # Listar ventanas visibles para guiar al modelo
            visibles = [w.title for w in all_windows if w.title and w.visible and len(w.title.strip()) > 1][:8]
            return (
                f"No se encontró ninguna ventana con '{titulo_o_app}'. "
                f"Ventanas abiertas disponibles: {', '.join(repr(v) for v in visibles)}"
            )

        target_win = matches[0]
        if target_win.isMinimized:
            target_win.restore()
        target_win.activate()
        time.sleep(0.3)
        return f"Ventana enfocada exitosamente: '{target_win.title}'"
    except Exception as exc:
        logger.warning("Fallo pygetwindow en enfocar_ventana: %s. Intentando via PowerShell...", exc)
        try:
            import subprocess

            ps_cmd = f"""
            $proc = Get-Process | Where-Object {{ $_.MainWindowTitle -like '*{limpio}*' }} | Select-Object -First 1
            if ($proc) {{
                $sig = '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'
                Add-Type -MemberDefinition $sig -Name NativeMethods -Namespace Win32
                [Win32.NativeMethods]::SetForegroundWindow($proc.MainWindowHandle)
                "Enfocada: $($proc.MainWindowTitle)"
            }} else {{
                "No encontrada"
            }}
            """
            res = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd],
                capture_output=True,
                text=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            out = res.stdout.strip()
            if "Enfocada:" in out:
                return f"Ventana enfocada exitosamente: {out}"
            return f"No se encontró ventana activa para '{titulo_o_app}'."
        except Exception as ps_exc:
            return f"Error al enfocar ventana '{titulo_o_app}': {ps_exc}"


def listar_ventanas_abiertas() -> str:
    """Devuelve la lista de títulos de las ventanas actualmente visibles en el escritorio."""
    try:
        import pygetwindow as gw

        all_windows = gw.getAllWindows()
        visibles = [
            w.title.strip()
            for w in all_windows
            if w.title and w.visible and len(w.title.strip()) > 1
        ]
        if not visibles:
            return "No se detectaron ventanas visibles abiertas."
        return f"Ventanas visibles activas ({len(visibles)}):\n" + "\n".join(f"- {t}" for t in visibles)
    except Exception as exc:
        return f"Error listando ventanas: {exc}"


def escribir_texto_en_aplicacion(
    texto: str,
    presionar_enter: bool = False,
    usar_portapapeles: bool = True,
    intervalo_segundos: float = 0.01,
) -> str:
    """Escribe o pega texto en la aplicación actualmente en foco.
    
    Usa el portapapeles por defecto para preservar tildes, saltos de línea y emojis
    sin problemas de disposición de teclado en Windows.
    """
    if not texto:
        return "Error: No hay texto que escribir."

    try:
        import pyautogui
        import pyperclip

        # Pausa breve de seguridad de pyautogui
        pyautogui.PAUSE = 0.05

        if usar_portapapeles:
            old_clip = ""
            try:
                old_clip = pyperclip.paste()
            except Exception:
                pass

            pyperclip.copy(texto)
            time.sleep(0.1)
            pyautogui.hotkey("ctrl", "v")
            time.sleep(0.15)
        else:
            pyautogui.write(texto, interval=intervalo_segundos)

        if presionar_enter:
            time.sleep(0.1)
            pyautogui.press("enter")

        if usar_portapapeles:
            try:
                pyperclip.copy(old_clip)
            except Exception:
                logger.debug("No se pudo restaurar el portapapeles anterior.")

        resumen = texto if len(texto) <= 50 else texto[:47] + "..."
        return f"Texto introducido correctamente ({len(texto)} caracteres): '{resumen}'"
    except Exception as exc:
        logger.exception("Error en escribir_texto_en_aplicacion")
        return f"Error al escribir texto en la aplicación: {exc}"


def enviar_atajo_teclado(atajo: str) -> str:
    """Envía una combinación de teclas o atajo a la ventana activa (ej. 'ctrl+s', 'enter', 'alt+f4', 'ctrl+shift+p')."""
    limpio = atajo.strip().lower()
    if not limpio:
        return "Error: Atajo no especificado."

    try:
        import pyautogui

        pyautogui.PAUSE = 0.05

        # Normalizar nombres de teclas comunes
        partes = [p.strip() for p in limpio.replace("-", "+").split("+")]
        key_map = {
            "control": "ctrl",
            "escapar": "esc",
            "escape": "esc",
            "retorno": "enter",
            "intro": "enter",
            "supr": "delete",
            "flecha_arriba": "up",
            "flecha_abajo": "down",
            "flecha_izquierda": "left",
            "flecha_derecha": "right",
            "espacio": "space",
            "windows": "win",
            "win": "win",
        }
        mapped_keys = [key_map.get(k, k) for k in partes]

        if len(mapped_keys) == 1:
            pyautogui.press(mapped_keys[0])
        else:
            pyautogui.hotkey(*mapped_keys)

        time.sleep(0.2)
        return f"Atajo de teclado ejecutado con éxito: {' + '.join(mapped_keys).upper()}"
    except Exception as exc:
        logger.exception("Error en enviar_atajo_teclado")
        return f"Error enviando atajo '{atajo}': {exc}"


def hacer_clic_pantalla(
    x: int | None = None,
    y: int | None = None,
    tipo_clic: str = "izquierdo",
    doble_clic: bool = False,
) -> str:
    """Realiza un clic de mouse en coordenadas opcionales (x, y) o en la posición actual del cursor."""
    try:
        import pyautogui

        pyautogui.PAUSE = 0.05

        btn = "left"
        if "derech" in tipo_clic.lower():
            btn = "right"
        elif "medi" in tipo_clic.lower() or "centr" in tipo_clic.lower():
            btn = "middle"

        if x is not None and y is not None:
            if doble_clic:
                pyautogui.doubleClick(x=x, y=y, button=btn)
            else:
                pyautogui.click(x=x, y=y, button=btn)
            return f"Clic {tipo_clic} ({'doble' if doble_clic else 'simple'}) ejecutado en ({x}, {y})."
        
        if doble_clic:
            pyautogui.doubleClick(button=btn)
        else:
            pyautogui.click(button=btn)
        pos = pyautogui.position()
        return f"Clic {tipo_clic} ({'doble' if doble_clic else 'simple'}) ejecutado en la posición actual ({pos.x}, {pos.y})."
    except Exception as exc:
        logger.exception("Error en hacer_clic_pantalla")
        return f"Error al hacer clic en pantalla: {exc}"


def obtener_estado_pantalla() -> dict[str, Any]:
    """Obtiene la resolución del monitor, posición del mouse y ventana activa."""
    try:
        import pyautogui
        import pygetwindow as gw

        size = pyautogui.size()
        mouse_pos = pyautogui.position()
        active = gw.getActiveWindow()
        active_title = active.title if active else "Ninguna / Desconocida"

        return {
            "resolucion": f"{size.width}x{size.height}",
            "posicion_mouse": {"x": mouse_pos.x, "y": mouse_pos.y},
            "ventana_activa": active_title,
        }
    except Exception as exc:
        return {"error": str(exc)}
