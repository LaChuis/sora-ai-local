"""Catálogo único de sitios web, navegadores y descubrimiento dinámico de aplicaciones instaladas."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from core.environment import detect_default_browser_alias

SITE_URLS: dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "github": "https://github.com",
    "chatgpt": "https://chatgpt.com",
    "gmail": "https://mail.google.com",
    "facebook": "https://www.facebook.com",
    "instagram": "https://www.instagram.com",
    "tiktok": "https://www.tiktok.com",
    "twitch": "https://www.twitch.tv",
    "netflix": "https://www.netflix.com",
    "reddit": "https://www.reddit.com",
    "wikipedia": "https://es.wikipedia.org",
    "whatsapp web": "https://web.whatsapp.com",
    "whatsapp": "https://web.whatsapp.com",
    "spotify web": "https://open.spotify.com",
    "x": "https://x.com",
    "twitter": "https://x.com",
}

KNOWN_BROWSERS: tuple[str, ...] = ("opera gx", "opera", "chrome", "edge", "brave", "firefox")

APP_ALIASES: dict[str, list[str]] = {
    "word": [
        r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE",
        r"C:\Program Files\Microsoft Office\Office16\WINWORD.EXE",
        r"C:\Program Files (x86)\Microsoft Office\Office16\WINWORD.EXE",
        "winword.exe",
        "soffice.exe",
    ],
    "microsoft word": [
        r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE",
        r"C:\Program Files\Microsoft Office\Office16\WINWORD.EXE",
        "winword.exe",
    ],
    "excel": [
        r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE",
        r"C:\Program Files\Microsoft Office\Office16\EXCEL.EXE",
        r"C:\Program Files (x86)\Microsoft Office\Office16\EXCEL.EXE",
        "excel.exe",
        "scalc.exe",
    ],
    "microsoft excel": [
        r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE",
        r"C:\Program Files\Microsoft Office\Office16\EXCEL.EXE",
        "excel.exe",
    ],
    "powerpoint": [
        r"C:\Program Files\Microsoft Office\root\Office16\POWERPNT.EXE",
        r"C:\Program Files\Microsoft Office\Office16\POWERPNT.EXE",
        "powerpnt.exe",
    ],
    "onenote": ["onenote.exe", "onenote"],
    "outlook": [
        r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE",
        r"C:\Program Files\Microsoft Office\Office16\OUTLOOK.EXE",
        "outlook.exe",
    ],
    "chrome": [
        "chrome",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ],
    "google chrome": [
        "chrome",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ],
    "edge": [
        "msedge",
        r"C:\Program Files (x86)\Microsoft Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft Edge\Application\msedge.exe",
    ],
    "brave": [
        "brave",
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe"),
    ],
    "firefox": [
        "firefox",
        r"C:\Program Files\Mozilla Firefox\firefox.exe",
        r"C:\Program Files (x86)\Mozilla Firefox\firefox.exe",
    ],
    "opera": [
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Opera GX\opera.exe"),
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Opera\launcher.exe"),
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Opera\opera.exe"),
        r"C:\Program Files\Opera GX\opera.exe",
        r"C:\Program Files\Opera\launcher.exe",
        "opera.exe",
        "opera",
    ],
    "opera gx": [
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Opera GX\opera.exe"),
        r"C:\Program Files\Opera GX\opera.exe",
        "opera.exe",
    ],
    "notepad": ["notepad.exe"],
    "bloc de notas": ["notepad.exe"],
    "calculadora": ["calc.exe"],
    "calc": ["calc.exe"],
    "explorador": ["explorer.exe"],
    "explorer": ["explorer.exe"],
    "vscode": ["code"],
    "visual studio code": ["code"],
    "code": ["code"],
    "cursor": ["cursor"],
    "terminal": ["wt.exe", "powershell.exe"],
    "windows terminal": ["wt.exe"],
    "powershell": ["powershell.exe"],
    "cmd": ["cmd.exe"],
    "spotify": ["spotify:", "spotify"],
    "discord": ["discord:", "discord"],
    "whatsapp": ["whatsapp:"],
    "steam": ["steam:", "steam"],
    "configuracion": ["ms-settings:"],
    "ajustes": ["ms-settings:"],
}


def resolve_browser_order(preferred: str = "auto") -> list[str]:
    """Devuelve lista ordenada de navegadores poniendo primero la preferencia o el del sistema."""
    pref = (preferred or "auto").strip().lower()
    if pref == "auto" or pref not in KNOWN_BROWSERS:
        pref = detect_default_browser_alias()
    order = [pref] + [b for b in KNOWN_BROWSERS if b != pref]
    return order


@lru_cache(maxsize=1)
def discover_start_menu_apps() -> dict[str, Path]:
    """Indexa accesos directos (.lnk) del Menú Inicio una sola vez para abrir apps sin rutas fijas."""
    index: dict[str, Path] = {}
    if os.name != "nt":
        return index
    start_dirs = [
        Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs",
        Path(os.environ.get("ProgramData", r"C:\ProgramData"))
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs",
    ]
    for sdir in start_dirs:
        if sdir.exists():
            try:
                for lnk in sdir.rglob("*.lnk"):
                    key = lnk.stem.lower()
                    index.setdefault(key, lnk)
            except OSError:
                continue
    return index
