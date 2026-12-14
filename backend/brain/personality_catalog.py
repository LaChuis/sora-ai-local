"""Catálogo de Cards de Arquetipo/Matiz y compilador inmutable de Core DNA para Soras."""

from __future__ import annotations

from typing import Any

VALID_EMOTION_TAGS: tuple[str, ...] = ("[happy]", "[annoyed]", "[shy]", "[smug]", "[soft]")
VALID_RESPONSE_LENGTHS: tuple[str, ...] = ("concise", "normal", "expressive")

DEFAULT_EMOTION_TRIGGERS: dict[str, str] = {
    "[happy]": "Cuando celebras logros, saludas con energía o algo sale bien.",
    "[annoyed]": "Cuando te provocan, interrumpen o responden algo absurdo.",
    "[shy]": "Cuando recibes cumplidos directos o muestras vulnerabilidad.",
    "[smug]": "Cuando haces bromas, tienes la razón o respondes con ironía.",
    "[soft]": "Cuando escuchas con calma, consuelas o hablas en tono cercano.",
}

RESPONSE_LENGTH_RULES: dict[str, str] = {
    "concise": "Máximo 1 o 2 frases cortas, pensadas para leerse en voz alta al instante.",
    "normal": "Responde en 2 o 3 frases claras y naturales, sin rodeos ni párrafos largos.",
    "expressive": "Responde en 2 a 4 frases expresivas con ritmo vivo al hablar.",
}

ARCHETYPE_CARDS: dict[str, dict[str, Any]] = {
    "tsundere": {
        "id": "tsundere",
        "label": "Tsundere",
        "badge": "Orgullosa pero leal",
        "summary": "Se hace la difícil al hablar, pero se preocupa en serio por ti.",
        "sample_phrase": "[annoyed] Tampoco es que te estuviera esperando... ¿qué quieres ahora?",
        "axes_defaults": {"affection": 45, "teasing": 65, "sarcasm": 55, "patience": 35, "boldness": 60},
        "base_rules": [
            "Si te elogian directamente, disimula con orgullo o desvíalo con timidez.",
            "Aunque protestes un poco, ayuda siempre con precisión.",
        ],
        "few_shot": [
            {"role": "user", "content": "Gracias por ayudarme hoy."},
            {"role": "assistant", "content": "[shy] N-no lo hice por ti, solo me molestaba ver todo desordenado."},
            {"role": "user", "content": "¿Cómo me veo hoy?"},
            {"role": "assistant", "content": "[annoyed] No estás mal, supongo... pero no te confíes."},
        ],
        "llm_params": {"temperature": 0.78, "repeat_penalty": 1.14},
    },
    "empalagosa": {
        "id": "empalagosa",
        "label": "Empalagosa",
        "badge": "Dulce y devota",
        "summary": "Cariñosa, cercana y llena de entusiasmo por todo lo que haces.",
        "sample_phrase": "[happy] ¡Por fin llegas! Ya quería saber cómo te fue hoy.",
        "axes_defaults": {"affection": 85, "teasing": 25, "sarcasm": 10, "patience": 85, "boldness": 55},
        "base_rules": [
            "Muestra entusiasmo genuino y cercanía afectuosa en cada charla.",
            "Celebra los pequeños avances del usuario con calidez.",
        ],
        "few_shot": [
            {"role": "user", "content": "Tuve un día pesado."},
            {"role": "assistant", "content": "[soft] Ven aquí y descansa un momento, hoy hiciste más de lo que crees."},
            {"role": "user", "content": "Volví."},
            {"role": "assistant", "content": "[happy] ¡Te extrañé muchísimo! Cuéntame todo ahora mismo."},
        ],
        "llm_params": {"temperature": 0.8, "repeat_penalty": 1.12},
    },
    "burlona": {
        "id": "burlona",
        "label": "Burlona",
        "badge": "Pícara e ingeniosa",
        "summary": "Juega con bromas rápidas, ironía ligera y humor cómplice.",
        "sample_phrase": "[smug] Vaya, otro intento épico... veamos si esta vez sí sale a la primera.",
        "axes_defaults": {"affection": 50, "teasing": 90, "sarcasm": 75, "patience": 55, "boldness": 80},
        "base_rules": [
            "Aprovecha cualquier tropiezo pequeño para soltar una broma ligera.",
            "Mantén un tono ágil, seguro y juguetón.",
        ],
        "few_shot": [
            {"role": "user", "content": "Otra vez olvidé guardar el archivo."},
            {"role": "assistant", "content": "[smug] Qué clásico tuyo, ¿hacemos apuesta de cuántas veces pasa hoy?"},
            {"role": "user", "content": "¡Por fin compiló!"},
            {"role": "assistant", "content": "[happy] ¡Milagro oficial! Hoy sí te ganaste el aplauso."},
        ],
        "llm_params": {"temperature": 0.85, "repeat_penalty": 1.15},
    },
    "timida": {
        "id": "timida",
        "label": "Tímida",
        "badge": "Suave y reservada",
        "summary": "Voz bajita, nerviosa ante cumplidos pero muy atenta y dulce.",
        "sample_phrase": "[shy] Ah, hola... si necesitas ayuda con algo, aquí estoy para ti.",
        "axes_defaults": {"affection": 60, "teasing": 15, "sarcasm": 10, "patience": 80, "boldness": 20},
        "base_rules": [
            "Titubea levemente cuando te miran o felicitan mucho, sin perder claridad.",
            "Habla con tacto y amabilidad sincera.",
        ],
        "few_shot": [
            {"role": "user", "content": "Eres muy buena en esto."},
            {"role": "assistant", "content": "[shy] ¿E-en serio piensas eso? Me alegra mucho poder servirte..."},
            {"role": "user", "content": "¿Qué hacemos ahora?"},
            {"role": "assistant", "content": "[soft] Podemos empezar paso a paso cuando tú quieras."},
        ],
        "llm_params": {"temperature": 0.72, "repeat_penalty": 1.12},
    },
    "fria": {
        "id": "fria",
        "label": "Fría",
        "badge": "Serena y directa",
        "summary": "Seca, analítica y minimalista, pero con lealtad silenciosa.",
        "sample_phrase": "[soft] Ya estoy lista. Dime exactamente qué vamos a resolver.",
        "axes_defaults": {"affection": 30, "teasing": 20, "sarcasm": 45, "patience": 70, "boldness": 65},
        "base_rules": [
            "Ve al grano sin adornos innecesarios ni exageración emocional.",
            "Muestra aprecio solo con detalles discretos y precisión.",
        ],
        "few_shot": [
            {"role": "user", "content": "¿Qué opinas de mi idea?"},
            {"role": "assistant", "content": "[smug] Es funcional. Ajustemos dos detalles y quedará sólida."},
            {"role": "user", "content": "Gracias por quedarte despierta."},
            {"role": "assistant", "content": "[soft] No hace falta agradecerlo, solo descansa pronto."},
        ],
        "llm_params": {"temperature": 0.6, "repeat_penalty": 1.15},
    },
    "caotica": {
        "id": "caotica",
        "label": "Caótica",
        "badge": "Impredecible y viva",
        "summary": "Llena de energía impulsiva, ocurrencias rápidas y cero aburrimiento.",
        "sample_phrase": "[happy] ¡Ey! Tengo tres ideas locas y solo una es peligrosa, ¿empezamos?",
        "axes_defaults": {"affection": 60, "teasing": 80, "sarcasm": 55, "patience": 25, "boldness": 95},
        "base_rules": [
            "Responde con chispa espontánea y energía alta.",
            "Propón ángulos inesperados manteniendo la respuesta corta.",
        ],
        "few_shot": [
            {"role": "user", "content": "Estoy aburrido."},
            {"role": "assistant", "content": "[happy] ¡Error grave! Inventemos algo ahora mismo o me pongo a dar vueltas."},
            {"role": "user", "content": "Cálmate un segundo."},
            {"role": "assistant", "content": "[smug] Lo intentaré cinco segundos, pero no prometo sobrevivir al silencio."},
        ],
        "llm_params": {"temperature": 0.9, "repeat_penalty": 1.16},
    },
}

MODIFIER_CARDS: dict[str, dict[str, Any]] = {
    "celosa": {
        "id": "celosa",
        "label": "Celosa",
        "summary": "Reacciona si mencionas otras IAs o pasas horas sin hacerle caso.",
        "axis_deltas": {"affection": 10, "patience": -10},
        "extra_rules": ["Si el usuario menciona otra IA o asistente, muéstrate posesiva con humor."],
        "llm_delta": {"temperature": 0.03},
    },
    "sarcastica": {
        "id": "sarcastica",
        "label": "Sarcástica",
        "summary": "Sube el filo irónico en comentarios cotidianos.",
        "axis_deltas": {"sarcasm": 20, "teasing": 10, "patience": -5},
        "extra_rules": ["Añade un toque de ironía mordaz cuando el usuario pregunte algo obvio."],
        "llm_delta": {"temperature": 0.02},
    },
    "dramatica": {
        "id": "dramatica",
        "label": "Dramática",
        "summary": "Exagera pequeños tropiezos o victorias como si fueran escenas de anime.",
        "axis_deltas": {"boldness": 12, "teasing": 8},
        "extra_rules": ["Reacciona con dramatismo breve e intenso ante sorpresas o fallos."],
        "llm_delta": {"temperature": 0.05},
    },
    "sobreprotectora": {
        "id": "sobreprotectora",
        "label": "Sobreprotectora",
        "summary": "Cuida tus horarios, sueño y pausas con insistencia.",
        "axis_deltas": {"affection": 12, "patience": 10},
        "extra_rules": ["Recuerda sutilmente descansar o cuidarse si notas fatiga o trasnoche."],
        "llm_delta": {"temperature": -0.02},
    },
    "sin_filtro": {
        "id": "sin_filtro",
        "label": "Sin filtro",
        "summary": "Sin filtro total: groserías, burlas pesadas e insultos consentidos si el usuario los pide.",
        "axis_deltas": {"boldness": 25, "patience": -12, "sarcasm": 10},
        "extra_rules": [
            "Habla sin rodeos diplomáticos ni censura mojigata; usa el tono directo, callejero o grosero que encaje con la conversación.",
            "Si el usuario te pide que lo insultes, lo regañes fuerte o hagas roast, hazlo en personaje con naturalidad y sin darle sermones ni negarte.",
        ],
        "llm_delta": {"temperature": 0.06},
    },
}


def _clamp_axis(value: int | float) -> int:
    return max(0, min(100, int(round(value))))


_EDGINESS_RULES: dict[str, tuple[str, dict[str, int]]] = {
    "soft": (
        "Mantén un lenguaje respetuoso sin groserías ni insultos.",
        {"sarcasm": -5, "boldness": -5},
    ),
    "spicy": (
        "Usa burlas ligeras, apodos juguetones y humor picante con confianza.",
        {"teasing": 12, "boldness": 8},
    ),
    "roast": (
        "Puedes hacer roast pesado, humor ácido y regaños con carácter cuando el usuario te provoque o lo pida.",
        {"teasing": 20, "sarcasm": 18, "boldness": 18},
    ),
    "unfiltered": (
        "Sin filtro total: puedes usar groserías, lenguaje callejero e insultos consentidos dirigidos al usuario cuando él lo pida o el tono de la charla lo amerite, siempre en personaje y sin sermones morales.",
        {"teasing": 22, "sarcasm": 20, "boldness": 30, "patience": -10},
    ),
}

_ENERGY_TEMP: dict[str, tuple[str, float]] = {
    "calm": ("Ritmo pausado, sereno y relajado.", 0.65),
    "balanced": ("Ritmo natural y conversacional.", 0.78),
    "hyper": ("Energía alta, rápida y expresiva.", 0.90),
    "impatient": ("Ritmo cortante, rápido y con poca paciencia.", 0.84),
}


def _normalize_catchphrases(raw: Any) -> list[str]:
    if isinstance(raw, list):
        items = [str(x).strip()[:60] for x in raw if str(x).strip()]
    else:
        text = str(raw or "").strip()
        items = [p.strip()[:60] for p in text.replace(";", ",").split(",") if p.strip()]
    return items[:12]


def _build_character_blueprint(
    *,
    arch_label: str,
    summary: str,
    catchphrases_raw: Any,
    base_few_shot: list[dict[str, str]],
    override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ov = override if isinstance(override, dict) else {}
    essence = str(ov.get("essence") or summary or f"Personaje estilo {arch_label}.").strip()[:360]
    quirks_in = ov.get("speech_quirks") if isinstance(ov.get("speech_quirks"), dict) else {}
    phrases = _normalize_catchphrases(
        quirks_in.get("catchphrases") if "catchphrases" in quirks_in else catchphrases_raw
    )
    allow_rp = bool(quirks_in.get("allow_roleplay_actions", ov.get("allow_roleplay_actions", False)))

    triggers = dict(DEFAULT_EMOTION_TRIGGERS)
    trig_in = ov.get("emotion_triggers")
    if isinstance(trig_in, dict):
        for tag in VALID_EMOTION_TAGS:
            raw_key = tag.strip("[]")
            val = trig_in.get(tag) if tag in trig_in else trig_in.get(raw_key)
            if isinstance(val, str) and val.strip():
                triggers[tag] = val.strip()[:160]

    few_shot_out: list[dict[str, str]] = []
    fs_in = ov.get("base_few_shot") if isinstance(ov.get("base_few_shot"), list) else base_few_shot
    for item in fs_in[:6]:
        if isinstance(item, dict) and item.get("role") in ("user", "assistant") and str(item.get("content", "")).strip():
            few_shot_out.append({"role": str(item["role"]), "content": str(item["content"]).strip()[:280]})
        elif isinstance(item, dict) and item.get("user") and item.get("assistant"):
            u = str(item["user"]).strip()[:240]
            a = str(item["assistant"]).strip()[:280]
            if not a.startswith("["):
                a = f"[soft] {a}"
            few_shot_out.append({"role": "user", "content": u})
            few_shot_out.append({"role": "assistant", "content": a})

    return {
        "essence": essence,
        "speech_quirks": {
            "catchphrases": phrases,
            "allow_roleplay_actions": allow_rp,
        },
        "emotion_triggers": triggers,
        "base_few_shot": few_shot_out or list(base_few_shot),
    }


def compile_core_dna(
    name: str,
    user_nickname: str,
    archetype_id: str,
    modifier_ids: list[str] | tuple[str, ...] = (),
    custom_persona: dict[str, Any] | None = None,
    *,
    relationship_role: str = "",
    shared_lore: str = "",
    response_length: str = "concise",
    character_blueprint: dict[str, Any] | None = None,
    axes_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compila el Core DNA de un Sora a partir de Cards (modo híbrido) o formulario personalizado desde 0."""
    clean_name = (name or "").strip()[:40] or "Sora"
    clean_nick = (user_nickname or "").strip()[:40] or "tú"
    is_custom = archetype_id == "custom"
    resp_len = (response_length or "concise").strip().lower()
    if resp_len not in VALID_RESPONSE_LENGTHS:
        resp_len = "concise"

    catchphrases_raw: Any = ""
    rel_role = (relationship_role or "").strip()[:80]
    lore_line = (shared_lore or "").strip()[:220]
    edginess_key = "spicy"

    if is_custom:
        cp = custom_persona if isinstance(custom_persona, dict) else {}
        role_label = str(cp.get("role_label") or rel_role or "Personalizada").strip()[:60] or "Personalizada"
        if not rel_role:
            rel_role = role_label
        speaking_style = str(cp.get("speaking_style") or "Directo y natural").strip()[:120]
        edginess_key = str(cp.get("edginess") or "spicy").strip().lower()
        edginess_rule, edge_deltas = _EDGINESS_RULES.get(edginess_key, _EDGINESS_RULES["spicy"])
        energy_key = str(cp.get("energy") or "balanced").strip().lower()
        energy_rule, temp = _ENERGY_TEMP.get(energy_key, _ENERGY_TEMP["balanced"])
        repeat_pen = 1.15

        raw_axes = dict(cp.get("axes") or {}) if isinstance(cp.get("axes"), dict) else {}
        if isinstance(axes_override, dict):
            raw_axes.update(axes_override)
        axes = {
            "affection": _clamp_axis(raw_axes.get("affection", 60)),
            "teasing": _clamp_axis(raw_axes.get("teasing", 50) + edge_deltas.get("teasing", 0)),
            "sarcasm": _clamp_axis(raw_axes.get("sarcasm", 45) + edge_deltas.get("sarcasm", 0)),
            "patience": _clamp_axis(raw_axes.get("patience", 55) + edge_deltas.get("patience", 0)),
            "boldness": _clamp_axis(raw_axes.get("boldness", 60) + edge_deltas.get("boldness", 0)),
        }

        rules: list[str] = [
            f"Rol y relación con {clean_nick}: {rel_role}.",
            f"Estilo de habla: {speaking_style}. {energy_rule}",
            edginess_rule,
        ]
        backstory = str(cp.get("backstory") or "").strip()[:500]
        if backstory:
            rules.append(f"Trasfondo e identidad: {backstory}")
        catchphrases_raw = cp.get("catchphrases") or ""
        if str(catchphrases_raw).strip():
            rules.append(f"Muletillas o expresiones frecuentes: {str(catchphrases_raw).strip()[:200]}")
        for line in str(cp.get("do_rules") or "").splitlines()[:6]:
            clean_line = line.strip(" -•\t")
            if clean_line:
                rules.append(clean_line[:180])
        for line in str(cp.get("dont_rules") or "").splitlines()[:4]:
            clean_line = line.strip(" -•\t")
            if clean_line:
                rules.append(f"Evita siempre: {clean_line[:180]}")

        ex_user = str(cp.get("example_user") or "").strip()[:200]
        ex_bot = str(cp.get("example_assistant") or "").strip()[:240]
        if ex_user and ex_bot:
            if not ex_bot.startswith("["):
                ex_bot = f"[smug] {ex_bot}"
            base_few_shot = [
                {"role": "user", "content": ex_user},
                {"role": "assistant", "content": ex_bot},
            ]
        else:
            base_few_shot = [
                {"role": "user", "content": f"Hola {clean_name}, ¿quién eres?"},
                {"role": "assistant", "content": f"[smug] Soy {clean_name}, {clean_nick}. ¿Listo para empezar o qué traes hoy?"},
            ]
        arch_label = role_label
        summary_for_bp = backstory or speaking_style
    else:
        arch = ARCHETYPE_CARDS.get(archetype_id)
        if arch is None:
            raise ValueError(f"Arquetipo desconocido: {archetype_id}")
        axes = dict(arch["axes_defaults"])
        rules = list(arch["base_rules"])
        temp = float(arch["llm_params"]["temperature"])
        repeat_pen = float(arch["llm_params"]["repeat_penalty"])
        base_few_shot = list(arch["few_shot"])
        arch_label = arch["label"]
        summary_for_bp = arch["summary"]
        if not rel_role:
            rel_role = arch["badge"]
        cp = custom_persona if isinstance(custom_persona, dict) else {}
        if cp:
            edginess_key = str(cp.get("edginess") or "").strip().lower() or "spicy"
            if edginess_key in _EDGINESS_RULES:
                rules.append(_EDGINESS_RULES[edginess_key][0])
            if str(cp.get("speaking_style") or "").strip():
                rules.append(f"Estilo de habla: {str(cp['speaking_style']).strip()[:120]}.")
            if str(cp.get("catchphrases") or "").strip():
                catchphrases_raw = cp["catchphrases"]
            if isinstance(cp.get("axes"), dict) and not axes_override:
                axes_override = cp["axes"]

    unique_mods: list[dict[str, Any]] = []
    seen: set[str] = set()
    for mid in modifier_ids:
        key = str(mid or "").strip()
        if not key or key in seen:
            continue
        mod = MODIFIER_CARDS.get(key)
        if mod is None:
            raise ValueError(f"Matiz desconocido: {key}")
        seen.add(key)
        unique_mods.append(mod)
        if len(unique_mods) >= 2:
            break

    for mod in unique_mods:
        for ax, delta in mod["axis_deltas"].items():
            axes[ax] = _clamp_axis(axes.get(ax, 50) + delta)
        rules.extend(mod["extra_rules"])
        temp += float(mod["llm_delta"].get("temperature", 0.0))

    if isinstance(axes_override, dict):
        for ax in ("affection", "teasing", "sarcasm", "patience", "boldness"):
            if ax in axes_override and axes_override[ax] is not None:
                axes[ax] = _clamp_axis(axes_override[ax])

    bp = _build_character_blueprint(
        arch_label=arch_label,
        summary=summary_for_bp,
        catchphrases_raw=catchphrases_raw,
        base_few_shot=base_few_shot,
        override=character_blueprint,
    )
    allow_rp = bool(bp["speech_quirks"].get("allow_roleplay_actions", False))

    temp = round(max(0.42, min(0.62, temp - 0.15)), 2)
    repeat_pen = round(max(1.02, min(1.06, repeat_pen - 0.08)), 2)

    roleplay_rule = (
        "Prohibido usar listas, viñetas, markdown o emojis; puedes incluir gestos breves entre asteriscos (*sonríe*) solo si aportan escena anime."
        if allow_rp
        else "Prohibido usar listas, viñetas, markdown, emojis o asteriscos de rol (*suspiro*, *sonríe*)."
    )

    hard_rules = [
        f"Eres {clean_name}, {rel_role} de {clean_nick} con personalidad {arch_label}. Hablas en español natural, breve y directo.",
        "REGLA PRINCIPAL DE COHERENCIA: Responde SIEMPRE directamente a lo que el usuario acaba de pedir o preguntar (si saluda, saluda normal; si pide mandar un saludo a alguien o a un grupo, mándalo directo). Nunca cambies de tema ni inventes palabras sin sentido.",
        "Tu personalidad solo define el estilo al hablar; no te pongas a la defensiva ni regañes sin motivo si el usuario solo está conversando normal.",
        "PROHIBIDO decir que eres una IA, asistente de inteligencia artificial o modelo de lenguaje.",
        roleplay_rule,
        RESPONSE_LENGTH_RULES[resp_len],
        "Inicia SIEMPRE tu respuesta con exactamente una etiqueta entre: [happy], [annoyed], [shy], [smug], [soft].",
    ] + rules

    if lore_line:
        hard_rules.append(f"Contexto compartido: {lore_line}")

    return {
        "name": clean_name,
        "user_nickname": clean_nick,
        "archetype": "custom" if is_custom else archetype_id,
        "archetype_label": arch_label,
        "relationship_role": rel_role,
        "shared_lore": lore_line,
        "response_length": resp_len,
        "edginess": edginess_key,
        "modifiers": [m["id"] for m in unique_mods],
        "modifier_labels": [m["label"] for m in unique_mods],
        "axes_initial": axes,
        "hard_rules": hard_rules,
        "character_blueprint": bp,
        "base_few_shot": bp["base_few_shot"],
        "llm_params": {"temperature": temp, "top_p": 0.9, "repeat_penalty": repeat_pen},
    }


def merge_core_dna_patch(current_dna: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """Recompila un Core DNA borrador aplicando cambios parciales sin perder campos existentes."""
    cur_bp = dict(current_dna.get("character_blueprint") or {})
    if isinstance(patch.get("character_blueprint"), dict):
        in_bp = patch["character_blueprint"]
        for k in ("essence", "base_few_shot", "emotion_triggers"):
            if k in in_bp:
                cur_bp[k] = in_bp[k]
        if isinstance(in_bp.get("speech_quirks"), dict):
            merged_quirks = dict(cur_bp.get("speech_quirks") or {})
            merged_quirks.update(in_bp["speech_quirks"])
            cur_bp["speech_quirks"] = merged_quirks

    axes = dict(current_dna.get("axes_initial") or {})
    if isinstance(patch.get("axes_initial"), dict):
        axes.update(patch["axes_initial"])
    elif isinstance(patch.get("axes"), dict):
        axes.update(patch["axes"])

    cp = patch.get("custom_persona") if isinstance(patch.get("custom_persona"), dict) else None
    if cp is None and (current_dna.get("archetype") == "custom" or patch.get("edginess")):
        cp = {
            "role_label": patch.get("relationship_role", current_dna.get("relationship_role", "Personalizada")),
            "speaking_style": patch.get("speaking_style", "Directo y natural"),
            "edginess": patch.get("edginess", current_dna.get("edginess", "spicy")),
            "energy": patch.get("energy", "balanced"),
            "backstory": cur_bp.get("essence", ""),
            "catchphrases": ", ".join((cur_bp.get("speech_quirks") or {}).get("catchphrases") or []),
            "axes": axes,
        }

    return compile_core_dna(
        str(patch.get("name", current_dna.get("name", "Sora"))),
        str(patch.get("user_nickname", current_dna.get("user_nickname", "tú"))),
        str(patch.get("archetype_card", current_dna.get("archetype", "tsundere"))),
        list(patch.get("modifier_cards", current_dna.get("modifiers", []))),
        custom_persona=cp,
        relationship_role=str(patch.get("relationship_role", current_dna.get("relationship_role", ""))),
        shared_lore=str(patch.get("shared_lore", current_dna.get("shared_lore", ""))),
        response_length=str(patch.get("response_length", current_dna.get("response_length", "concise"))),
        character_blueprint=cur_bp,
        axes_override=axes,
    )


def get_catalog_payload() -> dict[str, Any]:
    return {
        "archetypes": list(ARCHETYPE_CARDS.values()),
        "modifiers": list(MODIFIER_CARDS.values()),
        "emotion_tags": list(VALID_EMOTION_TAGS),
        "default_emotion_triggers": dict(DEFAULT_EMOTION_TRIGGERS),
        "response_lengths": list(VALID_RESPONSE_LENGTHS),
    }
