"""Enrutador rápido de intenciones deterministas (sin esperar al LLM)."""

from __future__ import annotations

import logging
import re
from datetime import datetime

from integrations.policy import is_remote_turn
from tools.catalogs import APP_ALIASES, KNOWN_BROWSERS, SITE_URLS
from tools.local_tools import LocalTools

logger = logging.getLogger(__name__)

_DAYS_ES = (
    "lunes",
    "martes",
    "miércoles",
    "jueves",
    "viernes",
    "sábado",
    "domingo",
)
_MONTHS_ES = (
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
)


def try_fast_intent(text: str, tools: LocalTools) -> str | None:
    """Si la orden es directa y simple, la ejecuta al instante (<5ms) sin pasar por Ollama."""
    clean = text.strip()
    lower = clean.lower().rstrip("?.! ")
    lower = lower.replace("ópera", "opera")

    # 1. Hora y fecha actual (0 ms)
    if re.search(r"\bqu[eé]\s+hora\s+es\b|\bdime\s+la\s+hora\b", lower):
        now = datetime.now()
        return f"[alegre] Son las {now.hour} con {now.minute:02d}."

    if re.search(r"\bqu[eé]\s+(d[ií]a|fecha)\s+(es|estamos)\b", lower):
        now = datetime.now()
        dia = _DAYS_ES[now.weekday()]
        mes = _MONTHS_ES[now.month - 1]
        return f"[alegre] Hoy es {dia} {now.day} de {mes}."

    # 1b. Atajos deterministas de Pomodoro y Recordatorios (<5 ms)
    # Listar recordatorios
    if re.search(r"\b(qu[eé]|cu[aá]les|lista(?:r)?|ver|muestra|mis)\s+(?:son\s+mis\s+)?recordatorios\b", lower):
        res = tools.execute("listar_recordatorios", {})
        return f"[explicando] {res}"

    # Cancelar Pomodoro o recordatorios
    if re.search(r"\b(cancela(?:r)?|det[eé]n(?:er)?|parar|para\s+(?:el|la|los|las|mi|mis)|borra(?:r)?|elimina(?:r)?)\b", lower):
        if "pomodoro" in lower:
            res = tools.execute("cancelar_recordatorio", {"id_o_texto": "pomodoro"})
            return f"[asentir] {res}"
        if "recordatorio" in lower:
            id_match = re.search(r"#?(\d+)", lower)
            if "todos" in lower or "todas" in lower:
                res = tools.execute("cancelar_recordatorio", {"id_o_texto": "todos"})
            elif id_match:
                res = tools.execute("cancelar_recordatorio", {"id_o_texto": id_match.group(1)})
            else:
                res = tools.execute("cancelar_recordatorio", {"id_o_texto": ""})
            return f"[asentir] {res}"

    # Iniciar Pomodoro
    if "pomodoro" in lower and re.search(r"\b(inicia(?:r)?|empieza|comienza|pon(?:er)?|activa(?:r)?|nuevo|un)\b", lower):
        nums = [int(n) for n in re.findall(r"\b(\d{1,3})\b", lower)]
        focus_min = nums[0] if len(nums) >= 1 else 25
        rest_min = nums[1] if len(nums) >= 2 else 5
        label_match = re.search(r"\b(?:para|de\s+estudio|sobre)\s+([a-záéíóúñ0-9\s]{3,40})$", lower)
        etiqueta = label_match.group(1).strip() if label_match else ""
        res = tools.execute(
            "iniciar_pomodoro",
            {
                "minutos_enfoque": focus_min,
                "minutos_descanso": rest_min,
                "etiqueta": etiqueta,
            },
        )
        return f"[celebrando] {res}"

    # Crear recordatorio rápido:
    # "recuérdame en 10 minutos tomar agua" / "recuérdame tomar agua en 10 minutos" / "avísame en 2 horas ..."
    if re.search(r"\b(recu[eé]rdame|recordatorio|av[ií]same)\b", lower):
        time_pat = r"\ben\s+(\d+(?:[.,]\d+)?)\s*(segundos?|seg|minutos?|min|horas?|hrs?|h)\b"
        t_match = re.search(time_pat, lower)
        if t_match:
            val = float(t_match.group(1).replace(",", "."))
            unit = t_match.group(2)
            if unit.startswith("seg"):
                mins = val / 60.0
            elif unit.startswith("h"):
                mins = val * 60.0
            else:
                mins = val

            # Extraer mensaje quitando el disparador y la expresión de tiempo
            msg = re.sub(time_pat, " ", lower)
            msg = re.sub(
                r"^(?:oye\s+sora|hey\s+sora|sora|por\s+favor|pon(?:me)?\s+un\s+recordatorio(?:\s+de|\s+para)?|"
                r"crea(?:r)?\s+un\s+recordatorio(?:\s+de|\s+para)?|recu[eé]rdame(?:\s+que|\s+de)?|"
                r"av[ií]same(?:\s+que|\s+para|\s+de)?)\s*",
                "",
                msg,
            ).strip(" ,.:;")
            msg = re.sub(r"^(?:que|de|para)\s+", "", msg).strip(" ,.:;")
            if not msg:
                msg = "Recordatorio programado"
            res = tools.execute("crear_recordatorio", {"mensaje": msg, "minutos": mins})
            return f"[alegre] ¡Listo! {res}"

    # En turnos remotos solo se permiten atajos seguros (hora/fecha, recordatorios, pomodoro).
    if is_remote_turn():
        return None

    # Normalizar frases conversacionales ("quiero que abras...", "puedes abrir...", "ábreme...")
    core = re.sub(
        r"^(?:oye\s+sora|hey\s+sora|sora\b|quiero\s+que\s+(?:me\s+)?(?:abras|inicies|ejecutes|pongas)|"
        r"puedes\s+(?:por\s+favor\s+)?(?:abrir|iniciar|ejecutar|poner)|"
        r"por\s+favor\s+(?:abre|inicia|ejecuta|pon)|"
        r"te\s+pido\s+que\s+(?:me\s+)?(?:abras|inicies)|"
        r"necesito\s+que\s+abras|vamos\s+a\s+abrir)\s*",
        "",
        lower,
    ).strip()

    # 2. Casos combinados de navegador + sitio web
    # ej: "abre el navegador de opera y abras youtube", "abre opera y abre youtube", "abre youtube en opera"
    detected_browser = ""
    for b in KNOWN_BROWSERS:
        if re.search(rf"\b{b}\b", core):
            detected_browser = b
            break

    detected_site = ""
    for s_name in SITE_URLS:
        if re.search(rf"\b{s_name}\b", core):
            detected_site = s_name
            break

    if detected_browser and detected_site:
        target_url = SITE_URLS[detected_site]
        tools.execute("abrir_aplicacion", {"aplicacion": target_url, "navegador": detected_browser})
        return f"[celebrando] ¡Listo! Abriendo {detected_site.capitalize()} en tu navegador {detected_browser.capitalize()}."

    # 3. Búsqueda rápida en YouTube
    if ("youtube" in core or "youtube" in lower) and any(w in core for w in ("busca", "pon", "reproduce")):
        yt_match = re.search(
            r"(?:busca(?:me)?|pon(?:me)?|reproduce)\s+(?:en\s+youtube\s+)?(.+?)(?:\s+en\s+youtube)?$",
            core,
        )
        if yt_match:
            query = yt_match.group(1).strip()
            query = re.sub(r"^(?:un(?:os)?\s+videos?\s+de|videos?\s+de|la\s+canci[oó]n\s+de)\s+", "", query)
            if query and query not in ("youtube", "videos"):
                tools.execute("buscar_en_web", {"consulta": query, "sitio": "youtube"})
                return f"[celebrando] Buscando {query} en YouTube para ti."

    # 4. Búsqueda rápida en Google
    if ("google" in core or "google" in lower) and any(w in core for w in ("busca", "investiga")):
        gg_match = re.search(
            r"(?:busca(?:me)?|investiga)\s+(?:en\s+google\s+)?(.+?)(?:\s+en\s+google)?$",
            core,
        )
        if gg_match:
            query = gg_match.group(1).strip()
            if query and query != "google":
                tools.execute("buscar_en_web", {"consulta": query, "sitio": "google"})
                return f"[explicando] Buscando {query} en Google."

    # 5. Abrir aplicaciones conocidas o sitios web
    # ej: "abre youtube", "abrir opera", "inicia discord", "entra a youtube", "abre el navegador"
    open_match = re.match(
        r"^(?:abre(?:me)?|abrir|inicia|iniciar|ejecuta|ejecutar|entra\s+a|ve\s+a|visita)\s+(?:el|la|un|una|los|las|app|aplicaci[oó]n|programa|navegador(?:\s+de)?|sitio(?:\s+web)?(?:\s+de)?|p[aá]gina(?:\s+de)?)*\s*(.+)$",
        core,
    )
    if open_match or detected_site or (detected_browser and len(core.split()) <= 4):
        target = open_match.group(1).strip() if open_match else (detected_site or detected_browser or core)
        target = re.sub(r"^(?:app|aplicaci[oó]n|programa|navegador(?:\s+de)?|sitio(?:\s+web)?(?:\s+de)?)\s+", "", target).strip()

        if target in SITE_URLS:
            tools.execute("abrir_aplicacion", {"aplicacion": SITE_URLS[target]})
            return f"[alegre] ¡Claro! Abriendo {target.capitalize()} para ti."

        if re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,6}(?:/\S*)?", target):
            tools.execute("abrir_aplicacion", {"aplicacion": f"https://{target}"})
            return f"[alegre] Abriendo {target} en el navegador."

        if target in APP_ALIASES:
            tools.execute("abrir_aplicacion", {"aplicacion": target})
            disp = (
                "Microsoft Word"
                if target == "word"
                else (
                    "Microsoft Excel"
                    if target == "excel"
                    else ("Opera" if "opera" in target else target.capitalize())
                )
            )
            return f"[alegre] Abriendo {disp}."

        for alias in (*KNOWN_BROWSERS, "word", "excel", "powerpoint", "notepad", "bloc de notas", "calculadora", "spotify", "discord", "whatsapp", "terminal", "powershell", "vscode"):
            if re.search(rf"\b{alias}\b", target):
                tools.execute("abrir_aplicacion", {"aplicacion": alias})
                disp = "Microsoft Word" if alias == "word" else ("Microsoft Excel" if alias == "excel" else alias.capitalize())
                return f"[alegre] Abriendo {disp}."

    return None


async def try_fast_intent_async(text: str, tools: LocalTools) -> str | None:
    """Atajos deterministas síncronos + atajos de integraciones por la vía asíncrona segura."""
    reply = try_fast_intent(text, tools)
    if reply is not None:
        return reply
    registry = getattr(tools, "integrations", None)
    if registry is None:
        return None
    try:
        return await registry.try_fast_intent(text)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Error en atajos de integraciones: %s", exc)
        return None
