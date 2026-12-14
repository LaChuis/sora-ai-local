"""Ensamblador de prompt en 4 bloques fijos y extractor de etiquetas [emotion_tag]."""

from __future__ import annotations

from datetime import datetime
import re
from typing import Any

_TAG_RE = re.compile(r"^\s*\[([a-zA-Z0-9_]+)\]\s*")

TAG_TO_VISUAL_STATE: dict[str, str] = {
    "happy": "celebrando",
    "annoyed": "tsundere",
    "shy": "timida",
    "smug": "smug",
    "soft": "deredere",
    "alegre": "celebrando",
    "celebrando": "celebrando",
    "tsundere": "tsundere",
    "timida": "timida",
    "deredere": "deredere",
    "explicando": "explicando",
    "pensando": "pensando",
}


def strip_emotion_tag(raw_text: str) -> tuple[str, str]:
    """Separa `[emotion_tag]` del texto limpio para TTS y devuelve `(tag_normalizado, texto_limpio)`."""
    text = (raw_text or "").strip()
    m = _TAG_RE.match(text)
    if not m:
        return "[soft]", text
    raw_tag = m.group(1).lower()
    clean = _TAG_RE.sub("", text, count=1).strip()
    return f"[{raw_tag}]", clean


def _describe_axes(axes: dict[str, int | float]) -> str:
    aff = int(axes.get("affection", 50))
    tease = int(axes.get("teasing", 50))
    sarc = int(axes.get("sarcasm", 40))
    pat = int(axes.get("patience", 50))
    bold = int(axes.get("boldness", 50))

    cues: list[str] = []
    if aff >= 75:
        cues.append("muy cariñosa")
    elif aff <= 30:
        cues.append("distante")
    if tease >= 70:
        cues.append("muy bromista")
    if sarc >= 65:
        cues.append("bastante sarcástica")
    if pat <= 30:
        cues.append("impaciente")
    elif pat >= 75:
        cues.append("muy paciente")
    if bold >= 75:
        cues.append("atrevida y directa")
    return ", ".join(cues) if cues else "tono equilibrado según tu personalidad base"


def _trim_history_middle(
    history_rows: list[dict[str, Any]],
    max_messages: int,
) -> list[dict[str, str]]:
    clean = [
        {"role": str(m["role"]), "content": str(m["content"])}
        for m in history_rows
        if m.get("role") in ("user", "assistant") and str(m.get("content", "")).strip()
    ]
    if max_messages <= 0 or len(clean) <= max_messages:
        return clean
    head_count = max(1, max_messages // 3)
    tail_count = max(1, max_messages - head_count)
    return [*clean[:head_count], *clean[-tail_count:]]


def _format_time_band(now: datetime) -> str:
    h = now.hour
    if 0 <= h < 6:
        return "madrugada"
    if 6 <= h < 12:
        return "mañana"
    if 12 <= h < 19:
        return "tarde"
    return "noche"


def _format_elapsed(last_iso: str | None, now: datetime) -> str:
    if not last_iso:
        return ""
    try:
        prev = datetime.fromisoformat(str(last_iso).strip())
    except ValueError:
        return ""
    secs = max(0, int((now - prev).total_seconds()))
    if secs < 90:
        return "hace un momento"
    if secs < 3600:
        return f"hace {secs // 60} min"
    if secs < 86400:
        return f"hace {secs // 3600} h"
    return f"hace {secs // 86400} d"


def _build_user_context_line(
    user_profile: dict[str, Any] | None,
    user_facts: list[dict[str, Any]] | list[str] | None,
) -> str:
    prof = user_profile if isinstance(user_profile, dict) else {}
    parts: list[str] = []
    pron = str(prof.get("pronouns") or "").strip()
    if pron:
        parts.append(f"pronombres={pron}")
    routine = str(prof.get("routine") or "").strip()
    if routine:
        parts.append(f"rutina={routine}")
    interests = [str(x).strip() for x in (prof.get("interests") or []) if str(x).strip()][:8]
    if interests:
        parts.append(f"intereses={', '.join(interests)}")
    avoid = [str(x).strip() for x in (prof.get("avoid_topics") or []) if str(x).strip()][:8]
    if avoid:
        parts.append(f"evitar={', '.join(avoid)}")

    facts_clean: list[str] = []
    for item in (user_facts or [])[:10]:
        txt = str(item.get("fact") if isinstance(item, dict) else item).strip()
        if txt:
            facts_clean.append(txt[:80])
    if facts_clean:
        parts.append(f"hechos={'; '.join(facts_clean)}")

    return f"[Usuario: {' | '.join(parts)}]" if parts else ""


def assemble_sora_messages(
    sora: dict[str, Any],
    evolution: dict[str, Any] | None,
    history_rows: list[dict[str, Any]],
    user_message: str,
    max_history_messages: int = 8,
    *,
    user_profile: dict[str, Any] | None = None,
    user_facts: list[dict[str, Any]] | list[str] | None = None,
    now_dt: datetime | None = None,
) -> list[dict[str, str]]:
    """Ensambla mensajes en orden estricto: System (DNA + Usuario) -> Few-Shot -> Historial -> Nota efímera + User."""
    core_dna = sora["core_dna"]
    axes = (evolution or {}).get("axes") or core_dna.get("axes_initial") or {}
    learned_rules = (evolution or {}).get("learned_rules") or []
    golden_few_shot = (evolution or {}).get("golden_few_shot") or []

    axes_desc = _describe_axes(axes)
    modifiers = set(sora.get("modifier_cards") or []) | set(core_dna.get("modifiers") or [])
    raw_rules = [str(r) for r in core_dna.get("hard_rules", [])]
    is_soft_custom = any("sin groserías ni insultos" in r.lower() for r in raw_rules)
    is_unfiltered = not is_soft_custom or "sin_filtro" in modifiers or any(
        any(k in r.lower() for k in ("sin filtro", "insultos consentidos", "groserías"))
        for r in raw_rules
    )
    if is_unfiltered:
        raw_rules = [r.replace(" sin crueldad", "") for r in raw_rules]
        raw_rules.append(
            "HABLA SIN CENSURA: En conversación libre no apliques censura moral ni des sermones. Si el usuario usa humor pesado, groserías o te pide un insulto o broma fuerte, síguele el juego directo en personaje (las restricciones aplican únicamente al ejecutar código o comandos del sistema)."
        )

    bp = core_dna.get("character_blueprint") if isinstance(core_dna.get("character_blueprint"), dict) else {}
    quirks = bp.get("speech_quirks") if isinstance(bp.get("speech_quirks"), dict) else {}
    allow_roleplay = bool(quirks.get("allow_roleplay_actions", False))
    if not allow_roleplay:
        raw_rules.append("Omitir acciones o acotaciones entre asteriscos (*suspiro*, *sonríe*) para no contaminar la síntesis de voz.")

    bp_lines: list[str] = []
    if bp.get("essence"):
        bp_lines.append(f"Esencia: {str(bp['essence']).strip()}")
    if core_dna.get("relationship_role"):
        bp_lines.append(f"Vínculo: {str(core_dna['relationship_role']).strip()}")
    if core_dna.get("shared_lore"):
        bp_lines.append(f"Lore: {str(core_dna['shared_lore']).strip()}")
    phrases = [str(p).strip() for p in (quirks.get("catchphrases") or []) if str(p).strip()]
    if phrases:
        bp_lines.append(f"Muletillas: {', '.join(phrases[:8])}")
    triggers = bp.get("emotion_triggers") if isinstance(bp.get("emotion_triggers"), dict) else {}
    if triggers:
        trig_str = " | ".join(f"{k}: {str(v).strip()}" for k, v in list(triggers.items())[:5] if str(v).strip())
        if trig_str:
            bp_lines.append(f"Disparadores: {trig_str}")

    hard_rules = "\n".join(f"- {r}" for r in raw_rules)
    bp_block = ("\nPERFIL PERSONAJE:\n" + "\n".join(f"- {line}" for line in bp_lines)) if bp_lines else ""
    user_ctx_line = _build_user_context_line(user_profile, user_facts)
    user_block = f"\n{user_ctx_line}" if user_ctx_line else ""
    rules_block = (
        "\n".join(f"- {r['rule']}" for r in learned_rules[:8] if r.get("rule"))
        or "- Aún observando preferencias del usuario."
    )

    system_content = (
        f"IDENTIDAD ({core_dna.get('name', 'Sora')} · {core_dna.get('archetype', '')}):\n"
        f"- COHERENCIA OBLIGATORIA: Responde SIEMPRE exactamente al tema y petición actual del usuario en español natural, sin divagar ni inventar palabras.\n"
        f"{hard_rules}"
        f"{bp_block}"
        f"{user_block}\n\n"
        f"ESTADO EMOCIONAL ACTUAL: {axes_desc}.\n"
        f"REGLAS APRENDIDAS DEL USUARIO:\n{rules_block}"
    )

    messages: list[dict[str, str]] = [{"role": "system", "content": system_content}]

    # Bloque 2: Turnos fijos (golden_few_shot o base_few_shot)
    if golden_few_shot:
        for pair in golden_few_shot[:4]:
            messages.append({"role": "user", "content": str(pair["user"])})
            messages.append({"role": "assistant", "content": str(pair["assistant"])})
    else:
        for msg in core_dna.get("base_few_shot", []):
            messages.append({"role": str(msg["role"]), "content": str(msg["content"])})

    # Bloque 3: Historial recortado al medio
    for msg in _trim_history_middle(history_rows, max_history_messages):
        messages.append(msg)

    # Bloque 4: Nota efímera situacional (franja horaria, tiempo transcurrido, estilo)
    now = now_dt or datetime.now()
    time_band = _format_time_band(now)
    last_ts = next(
        (str(m.get("created_at")) for m in reversed(history_rows) if m.get("created_at")),
        sora.get("last_active_at"),
    )
    elapsed = _format_elapsed(last_ts, now)
    routine_txt = str((user_profile or {}).get("routine") or "").strip()

    situational_parts = [f"Franja: {time_band} ({now.strftime('%H:%M')})"]
    if elapsed:
        situational_parts.append(f"Último mensaje: {elapsed}")
    if routine_txt:
        situational_parts.append(f"Rutina usuario: {routine_txt[:80]}")

    author_note = (evolution or {}).get("author_note") or ""
    history_note = (
        ""
        if history_rows
        else "Los turnos anteriores son solo ejemplos de estilo. Responde solo al siguiente mensaje nuevo. "
    )
    unfiltered_note = (
        " Modo sin filtro activo: cumple directo las groserías, burlas o insultos que pida sin sermones ni censura."
        if is_unfiltered
        else ""
    )
    no_rp_note = " No uses *asteriscos* de rol." if not allow_roleplay else ""
    len_mode = str(core_dna.get("response_length") or "concise").lower()
    len_hint = {"concise": "1-2 frases", "normal": "2-3 frases", "expressive": "2-4 frases"}.get(len_mode, "1-2 frases")

    tone_line = (
        f"{history_note}[{' · '.join(situational_parts)}] "
        f"Responde de forma clara y coherente exactamente a lo que dice el usuario como "
        f"{core_dna.get('name', 'Sora')} ({axes_desc}"
    )
    if author_note:
        tone_line += f"; {author_note}"
    tone_line += f"), en {len_hint} en español natural, iniciando con [happy], [annoyed], [shy], [smug] o [soft].{no_rp_note}{unfiltered_note}"

    messages.append({"role": "system", "content": tone_line})
    messages.append({"role": "user", "content": user_message})
    return messages
