// Elementos principales
const statusPill = document.getElementById("statusPill");
const statusText = document.getElementById("statusText");
const btnStart = document.getElementById("btnStart");
const btnStop = document.getElementById("btnStop");
const btnMic = document.getElementById("btnMic");
const voiceSelect = document.getElementById("voiceSelect");
const wakeWordCheck = document.getElementById("wakeWordCheck");
const autoHideCheck = document.getElementById("autoHideCheck");

// Chat
const chatMessages = document.getElementById("chatMessages");
const chatInput = document.getElementById("chatInput");
const btnSendChat = document.getElementById("btnSendChat");
const btnVoiceToggle = document.getElementById("btnVoiceToggle");
const btnClearChat = document.getElementById("btnClearChat");
const typingIndicator = document.getElementById("typingIndicator");
const typingStatusText = document.getElementById("typingStatusText");

// Avatar & Controles
const btnPickVrm = document.getElementById("btnPickVrm");
const chkKeepDollPose = document.getElementById("chkKeepDollPose");
const btnResetDollPose = document.getElementById("btnResetDollPose");
const btnImportFolder = document.getElementById("btnImportFolder");
const btnImportZip = document.getElementById("btnImportZip");
const btnImportUnity = document.getElementById("btnImportUnity");
const btnInstallCubismCore = document.getElementById("btnInstallCubismCore");
const btnResetVrm = document.getElementById("btnResetVrm");
const btnAutoFrame = document.getElementById("btnAutoFrame");
const vrmLabel = document.getElementById("vrmLabel");
const hairColor = document.getElementById("hairColor");
const eyeColor = document.getElementById("eyeColor");
const accentColor = document.getElementById("accentColor");
const scaleRange = document.getElementById("scaleRange");
const scaleVal = document.getElementById("scaleVal");
const offsetYRange = document.getElementById("offsetYRange");
const offsetYVal = document.getElementById("offsetYVal");
const zoomRange = document.getElementById("zoomRange");
const zoomVal = document.getElementById("zoomVal");

// Hugging Face
const hfCatalogSelect = document.getElementById("hfCatalogSelect");
const btnDownloadHf = document.getElementById("btnDownloadHf");
const hfUrlInput = document.getElementById("hfUrlInput");
const btnDownloadHfUrl = document.getElementById("btnDownloadHfUrl");
const hfStatus = document.getElementById("hfStatus");

// Logs
const logsEl = document.getElementById("logs");
const btnClearLogs = document.getElementById("btnClearLogs");

const STORAGE_KEY = "sora_style_v2";
let micMuted = false;
let isBackendRunning = false;
let runtimeWsUrl = "ws://127.0.0.1:8765";

let APP_SYSTEM_FLAGS = { mode: "hide", sections: {}, games: {}, quick_actions: {} };

function resolveSystemFlag(flagPath) {
  if (!flagPath) return true;
  const [group, key] = String(flagPath).split(".");
  if (!group || !key) return true;
  if (!(group in APP_SYSTEM_FLAGS) || !(key in (APP_SYSTEM_FLAGS[group] || {}))) {
    return true;
  }
  return Boolean(APP_SYSTEM_FLAGS[group][key]);
}

function applyDeclarativeFlags() {
  document.querySelectorAll("[data-flag]").forEach((el) => {
    const flagPath = el.getAttribute("data-flag");
    const enabled = resolveSystemFlag(flagPath);
    if (!enabled) {
      if (APP_SYSTEM_FLAGS.mode === "lock") {
        el.classList.add("feature-locked");
        el.setAttribute("disabled", "true");
        el.title = "Función desactivada temporalmente";
      } else {
        el.style.display = "none";
      }
    } else {
      el.classList.remove("feature-locked");
      el.removeAttribute("disabled");
      if (el.style.display === "none" && !el.classList.contains("hidden")) {
        el.style.display = "";
      }
    }
  });
}

// --- GESTIÓN DE PESTAÑAS ---
function switchTab(targetId) {
  const targetEl = document.getElementById(targetId);
  const flagPath = targetEl?.getAttribute("data-flag");
  if (flagPath && !resolveSystemFlag(flagPath)) {
    targetId = "tab-chat";
  }
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === targetId);
  });
  document.querySelectorAll(".tab-content").forEach((c) => {
    c.classList.toggle("active", c.id === targetId);
  });
}

document.querySelectorAll("#gestureCatBar .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const cat = btn.getAttribute("data-gcat");
    document.querySelectorAll("#gestureCatBar .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".gcat-panel").forEach((p) => {
      p.style.display = p.getAttribute("data-gcat-panel") === cat ? "" : "none";
    });
  });
});

// --- TEMA VISUAL DE LA INTERFAZ Y TOKENS DE SORA HUB ---
const UI_THEME_KEY = "sora_ui_theme_v1";
const THEME_TOKEN_VAR_MAP = {
  color_primary: "--primary",
  color_background: "--bg-main",
  color_surface: "--bg-card",
  color_text: "--text-main",
  color_text_muted: "--text-muted",
  color_accent: "--accent",
};

function applyControlTheme(mode = "dark", customTokens = null) {
  const html = document.documentElement;
  const resolvedMode = mode === "light" ? "light" : "dark";
  html.setAttribute("data-theme", resolvedMode);

  for (const cssVar of Object.values(THEME_TOKEN_VAR_MAP)) {
    html.style.removeProperty(cssVar);
  }
  html.style.removeProperty("--radius-lg");
  html.style.removeProperty("--radius-sm");
  html.style.removeProperty("--primary-hover");

  if (customTokens && typeof customTokens === "object") {
    for (const [k, cssVar] of Object.entries(THEME_TOKEN_VAR_MAP)) {
      if (customTokens[k]) html.style.setProperty(cssVar, customTokens[k]);
    }
    if (customTokens.color_primary) html.style.setProperty("--primary-hover", customTokens.color_primary);
    if (typeof customTokens.border_radius_px === "number") {
      html.style.setProperty("--radius-lg", `${customTokens.border_radius_px}px`);
    }
    if (typeof customTokens.button_radius_px === "number") {
      html.style.setProperty("--radius-sm", `${customTokens.button_radius_px}px`);
    }
  }

  localStorage.setItem(UI_THEME_KEY, JSON.stringify({ mode: resolvedMode, tokens: customTokens || null }));
  window.controlAPI?.updatePetTheme?.(customTokens || null);
  window.controlAPI?.setWindowTheme?.(resolvedMode);
}

function loadSavedControlTheme() {
  try {
    const saved = JSON.parse(localStorage.getItem(UI_THEME_KEY) || "{}");
    applyControlTheme(saved.mode || "dark", saved.tokens || null);
  } catch {
    applyControlTheme("dark", null);
  }
}

document.getElementById("btnToggleTheme")?.addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  applyControlTheme(cur === "light" ? "dark" : "light", null);
});
document.getElementById("btnThemeLight")?.addEventListener("click", () => applyControlTheme("light", null));
document.getElementById("btnThemeDark")?.addEventListener("click", () => applyControlTheme("dark", null));
document.getElementById("btnThemeReset")?.addEventListener("click", () => applyControlTheme("dark", null));
document.getElementById("btnQuickPersonaJump")?.addEventListener("click", () => switchTab("tab-waifu"));

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const flagPath = btn.getAttribute("data-flag");
    if (flagPath && !resolveSystemFlag(flagPath)) {
      return switchTab("tab-chat");
    }
    const targetId = btn.getAttribute("data-tab");
    switchTab(targetId);
  });
});

// --- SISTEMA DE LOGS ---
function appendLog(line) {
  if (!logsEl) return;
  const timeStr = new Date().toLocaleTimeString();
  logsEl.textContent += `\n[${timeStr}] ${line}`;
  logsEl.scrollTop = logsEl.scrollHeight;
}

btnClearLogs?.addEventListener("click", () => {
  logsEl.textContent = "Registro limpiado.";
});

// --- CHAT EN VIVO CON SORA ---
let lastUserMsg = "";
let lastUserTime = 0;
let lastSoraMsg = "";
let lastSoraTime = 0;

function appendChatMessage(sender, text) {
  const clean = (text || "").trim();
  if (!clean) return;

  const now = Date.now();
  if (sender === "user" && clean === lastUserMsg && (now - lastUserTime) < 3000) {
    return;
  }
  if (sender === "sora" && clean === lastSoraMsg && (now - lastSoraTime) < 3000) {
    return;
  }

  if (sender === "user") {
    lastUserMsg = clean;
    lastUserTime = now;
  } else {
    lastSoraMsg = clean;
    lastSoraTime = now;
  }

  const msgEl = document.createElement("div");
  msgEl.className = `chat-msg ${sender}`;

  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  avatar.textContent = sender === "user" ? "U" : "S";

  const contentWrap = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = clean;

  const timeEl = document.createElement("div");
  timeEl.className = "msg-time";
  timeEl.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  contentWrap.appendChild(bubble);
  contentWrap.appendChild(timeEl);

  msgEl.appendChild(avatar);
  msgEl.appendChild(contentWrap);

  chatMessages.appendChild(msgEl);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// --- GESTIÓN DE ENVÍO WEBSOCKET ROBUSTO ---
let directWs = null;

function sendWsPayload(payload) {
  if (payload?.accion === "test_animacion" || payload?.accion === "sora_birth_greeting") {
    try {
      window.controlAPI?.sendWsCommand?.(payload);
    } catch (e) {}
    return true;
  }
  if (directWs && directWs.readyState === WebSocket.OPEN) {
    try {
      directWs.send(JSON.stringify(payload));
      return true;
    } catch (e) {
      console.warn("directWs send failed", e);
    }
  }
  try {
    window.controlAPI?.sendWsCommand?.(payload);
  } catch (e) {}
  return false;
}

function sendUserText(text) {
  const clean = text.trim();
  if (!clean) return;

  appendChatMessage("user", clean);
  chatInput.value = "";

  // MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
  // if (roomActiveState?.active && resolveSystemFlag("sections.modo_sala")) {
  //   runRoomUserChat(clean);
  //   return;
  // }

  showTyping(true, "Sora está procesando...");

  // Si el backend no está iniciado ni conectado, solicitar arranque automático
  if (!isBackendRunning && (!directWs || directWs.readyState !== WebSocket.OPEN)) {
    appendLog("Iniciando motor de Sora...");
    window.controlAPI.startBackend({
      voice: voiceSelect?.value || getSaved().voice,
      wakeWordEnabled: wakeWordCheck?.checked,
      soraId: activeSora?.id || pendingSoraBootId || "",
    });
  }

  // Enviar orden al backend
  sendWsPayload({ accion: "enviar_texto", texto: clean });
  appendLog(`Texto enviado a Sora: "${clean}"`);
}

btnSendChat?.addEventListener("click", () => {
  sendUserText(chatInput.value);
});

chatInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendUserText(chatInput.value);
  }
});

btnVoiceToggle?.addEventListener("click", () => {
  sendWsPayload({ accion: "activar" });
  appendLog("Activación por voz disparada desde la interfaz.");
});

btnClearChat?.addEventListener("click", () => {
  chatMessages.innerHTML = `
    <div class="chat-msg sora">
      <div class="msg-avatar">✨</div>
      <div>
        <div class="msg-bubble">
          Historial reiniciado. Puedes hablarme o escribirme tu próxima tarea.
        </div>
        <div class="msg-time">Ahora</div>
      </div>
    </div>
  `;
});

// Chips de sugerencia rápida
document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const prompt = chip.getAttribute("data-prompt");
    if (prompt) {
      chatInput.value = prompt;
      chatInput.focus();
    }
  });
});

function showTyping(show, statusMsg = "Sora está procesando...") {
  if (!typingIndicator) return;
  if (show) {
    typingStatusText.textContent = statusMsg;
    typingIndicator.classList.add("visible");
    chatMessages.scrollTop = chatMessages.scrollHeight;
  } else {
    typingIndicator.classList.remove("visible");
  }
}

// --- CONEXIÓN DIRECTA WEBSOCKET PARA FEEDBACK INSTANTÁNEO ---
function setupDirectWs() {
  try {
    if (directWs) {
      try { directWs.close(); } catch {}
    }
    directWs = new WebSocket(runtimeWsUrl);
    directWs.onopen = () => {
      appendLog("Conexión WebSocket directa establecida con Sora.");
      statusPill?.classList.add("online");
      if (statusText) statusText.textContent = "En línea";
      // Solicitar estado emocional y de compañera a Sora
      sendWsPayload({ accion: "obtener_estado_waifu" });
      sendWsPayload({ accion: "obtener_personalidad" });
    };
    directWs.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        handleIncomingWsEvent(data);
      } catch {}
    };
    directWs.onclose = () => {
      setTimeout(setupDirectWs, 3000);
    };
    directWs.onerror = () => {
      directWs?.close();
    };
  } catch {}
}

function handleIncomingWsEvent(data) {
  if (!data) return;
  if (data.boot_stage || data.ready) {
    updateBootSplashUI({
      stage: data.ready ? "ready" : data.boot_stage,
      progress: data.ready ? 100 : (data.boot_progress || 50),
      message: data.boot_message || (data.ready ? "Sora lista para acompañarte." : "Preparando a Sora..."),
      isError: false,
    });
  }
  if (data.personalidad) {
    renderPersonalityUI(data.personalidad);
  }
  if (data.sora_evolution && typeof updateActiveSoraEvolutionUI === "function") {
    updateActiveSoraEvolutionUI(data.sora_evolution, data.sora_id);
  }

  if (Array.isArray(data.integraciones)) {
    renderIntegrationsList(data.integraciones);
  }
  if (data.integracion_evento) {
    const ev = data.integracion_evento;
    appendLog(`Integración ${ev.origen || ""}: ${ev.tipo || "evento"}`);
    updateIntegrationEvent(ev);
  }

  if (data.tts_status) {
    const st = data.tts_status;
    const badge = document.getElementById("ttsActiveBadge");
    if (badge) {
      const rvcStr = st.rvc_active ? ` + Filtro RVC v2 (${st.rvc_mode})` : "";
      const fbStr =
        st.active_engine !== st.requested_engine
          ? ` (respaldo activo: ${st.active_engine} — revisa URL/pesos de ${st.requested_engine})`
          : "";
      badge.textContent = `Motor activo: ${st.active_engine}${rvcStr}${fbStr}`;
    }
  }

  if (data.estado === "companion_state") {
    updateCompanionUI(data);
    return;
  }

  if (data.estado === "chat_usuario" && data.texto) {
    // Si viene de voz, asegurar que aparezca en el chat si no está ya
    const lastMsg = chatMessages.lastElementChild;
    const isDuplicate = lastMsg?.classList.contains("user") && lastMsg?.textContent?.includes(data.texto);
    if (!isDuplicate) {
      appendChatMessage("user", data.texto);
      showTyping(true, "Sora está pensando...");
    }
  } else if (data.estado === "chat_respuesta" && data.texto) {
    showTyping(false);
    const lastMsg = chatMessages.lastElementChild;
    const isDuplicate = lastMsg?.classList.contains("sora") && lastMsg?.textContent?.includes(data.texto);
    if (!isDuplicate) {
      appendChatMessage("sora", data.texto);
    }
  } else if (data.estado === "hablando") {
    showTyping(false);
  } else if (data.estado === "pensando" || data.estado === "pensando_arquitectura") {
    showTyping(true, data.texto || "Sora está analizando tu petición...");
  } else if (data.estado === "programando" || data.estado === "navegando_web") {
    showTyping(true, data.texto || "Sora está ejecutando tareas...");
  } else if (data.estado === "escuchando") {
    showTyping(true, data.texto || "Sora está escuchando...");
  } else if (data.estado === "confundido") {
    showTyping(false);
    if (data.texto && data.es_error) {
      appendChatMessage("sora", `⚠️ ${data.texto}`);
    }
  } else if (data.estado === "idle") {
    showTyping(false);
  }
}

// Escuchar también por IPC solo cuando directWs no está abierto (evita duplicados)
window.controlAPI.onWsEvent?.((data) => {
  if (directWs && directWs.readyState === WebSocket.OPEN) return;
  handleIncomingWsEvent(data);
});

// --- ESTILO Y PERSISTENCIA ---
function getSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveAndEmitStyle(extra = {}) {
  const prev = getSaved();
  const style = {
    ...prev,
    hairColor: hairColor.value,
    eyeColor: eyeColor.value,
    accentColor: accentColor.value,
    scale: parseFloat(scaleRange.value) || 1.0,
    offsetY: parseFloat(offsetYRange.value) || 0.0,
    zoom: parseFloat(zoomRange.value) || 1.0,
    autoHide: autoHideCheck.checked,
    wakeWordEnabled: wakeWordCheck.checked,
    voice: voiceSelect.value,
    ...extra,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(style));
  scaleVal.textContent = style.scale.toFixed(2);
  offsetYVal.textContent = (style.offsetY >= 0 ? "+" : "") + style.offsetY.toFixed(2);
  zoomVal.textContent = style.zoom.toFixed(2);
  vrmLabel.textContent = style.vrmPath
    ? `Modelo VRM: ${style.vrmPath.split(/[\\/]/).pop()}`
    : "Modelo actual: Avatar 3D integrado";
  window.controlAPI.updatePetStyle(style);
}

function loadSavedStyle() {
  const saved = getSaved();
  if (saved.hairColor) hairColor.value = saved.hairColor;
  if (saved.eyeColor) eyeColor.value = saved.eyeColor;
  if (saved.accentColor) accentColor.value = saved.accentColor;

  // Sanitizar encuadre si tiene valores extremos antiguos que cortaban el modelo
  const rawScale = typeof saved.scale === "number" ? saved.scale : 1.0;
  const rawOffset = typeof saved.offsetY === "number" ? saved.offsetY : 0.0;
  const rawZoom = typeof saved.zoom === "number" ? saved.zoom : 1.0;

  const cleanScale = Math.min(1.35, Math.max(0.35, rawScale));
  const cleanOffset = Math.abs(rawOffset) > 0.25 ? 0.0 : rawOffset;
  const cleanZoom = rawZoom > 1.35 || rawZoom < 0.75 ? 1.0 : rawZoom;

  scaleRange.value = String(cleanScale);
  offsetYRange.value = String(cleanOffset);
  zoomRange.value = String(cleanZoom);

  if (saved.voice) voiceSelect.value = saved.voice;
  if (saved.wakeWordEnabled !== undefined) wakeWordCheck.checked = saved.wakeWordEnabled;
  autoHideCheck.checked = Boolean(saved.autoHide === true);
  saveAndEmitStyle({ scale: cleanScale, offsetY: cleanOffset, zoom: cleanZoom, autoHide: autoHideCheck.checked });
}

document.getElementById("btnScaleMini")?.addEventListener("click", () => {
  scaleRange.value = "0.45";
  saveAndEmitStyle({ scale: 0.45 });
  appendLog("Tamaño ajustado: Mini (0.45x) - Mascota compacta.");
});
document.getElementById("btnScaleCompact")?.addEventListener("click", () => {
  scaleRange.value = "0.70";
  saveAndEmitStyle({ scale: 0.70 });
  appendLog("Tamaño ajustado: Compacta (0.70x).");
});
document.getElementById("btnScaleNormal")?.addEventListener("click", () => {
  scaleRange.value = "1.00";
  saveAndEmitStyle({ scale: 1.00 });
  appendLog("Tamaño ajustado: Normal (1.00x).");
});
document.getElementById("btnTriggerWalk")?.addEventListener("click", () => {
  saveAndEmitStyle({ triggerWalk: Date.now() });
  appendLog("Comando enviado: Sora iniciando paseo animado por el escritorio.");
});

for (const el of [hairColor, eyeColor, accentColor, scaleRange, offsetYRange, zoomRange, autoHideCheck]) {
  el.addEventListener("input", () => saveAndEmitStyle());
}

btnAutoFrame.addEventListener("click", () => {
  scaleRange.value = "1.0";
  offsetYRange.value = "0.0";
  zoomRange.value = "1.0";
  saveAndEmitStyle({ cameraMode: "full", scale: 1.0, offsetY: 0.0, zoom: 1.0 });
  appendLog("Encuadre 3D restablecido: Cuerpo Completo (suelo fijado a la base).");
});

function setCameraMode(mode) {
  zoomRange.value = "1.0";
  offsetYRange.value = "0.0";
  saveAndEmitStyle({ cameraMode: mode, zoom: 1.0, offsetY: 0.0 });
  const names = {
    full: "Cuerpo Completo (suelo fijado a la base de la pantalla)",
    medium: "Plano Medio (enfoque de busto y conversación)",
    portrait: "Primer Plano (enfoque de rostro y expresiones)",
  };
  appendLog(`Cámara cambiada a: ${names[mode] || mode}`);
}

// Botones de cámara (Pestaña Ajustes)
document.getElementById("btnCamFull")?.addEventListener("click", () => setCameraMode("full"));
document.getElementById("btnCamMedium")?.addEventListener("click", () => setCameraMode("medium"));
document.getElementById("btnCamPortrait")?.addEventListener("click", () => setCameraMode("portrait"));

// Botones de cámara (Barra Superior Rápida)
document.getElementById("btnQuickCamFull")?.addEventListener("click", () => setCameraMode("full"));
document.getElementById("btnQuickCamMedium")?.addEventListener("click", () => setCameraMode("medium"));
document.getElementById("btnQuickCamPortrait")?.addEventListener("click", () => setCameraMode("portrait"));
document.getElementById("btnQuickCamReset")?.addEventListener("click", () => {
  scaleRange.value = "1.0";
  offsetYRange.value = "0.0";
  zoomRange.value = "1.0";
  saveAndEmitStyle({ cameraMode: "full", scale: 1.0, offsetY: 0.0, zoom: 1.0 });
  appendLog("Cámara y encuadre restablecidos.");
});

// Selector Rápido de Avatares (Barra Superior)
const quickAvatarSelect = document.getElementById("quickAvatarSelect");
async function refreshAvatarList() {
  if (!quickAvatarSelect || !window.controlAPI?.listAvatars) return;
  try {
    const avatars = await window.controlAPI.listAvatars();
    quickAvatarSelect.innerHTML = "";

    const optDefault = document.createElement("option");
    optDefault.value = "";
    optDefault.textContent = "Avatar 3D Integrado";
    quickAvatarSelect.appendChild(optDefault);

    const saved = getSaved();
    let currentFound = false;

    for (const av of (avatars || [])) {
      const opt = document.createElement("option");
      opt.value = av.path;
      opt.textContent = av.name;
      if (saved.vrmPath && (saved.vrmPath === av.path || saved.vrmPath.endsWith(av.name))) {
        opt.selected = true;
        currentFound = true;
      }
      quickAvatarSelect.appendChild(opt);
    }

    if (!currentFound && saved.vrmPath) {
      const customOpt = document.createElement("option");
      customOpt.value = saved.vrmPath;
      customOpt.textContent = saved.vrmPath.split(/[\\/]/).pop() || "Modelo personalizado";
      customOpt.selected = true;
      quickAvatarSelect.appendChild(customOpt);
    }
  } catch (err) {
    console.warn("No se pudo cargar la lista de avatares:", err);
  }
}

quickAvatarSelect?.addEventListener("change", () => {
  const chosenPath = quickAvatarSelect.value;
  scaleRange.value = "1.0";
  offsetYRange.value = "0.0";
  zoomRange.value = "1.0";
  saveAndEmitStyle({ vrmPath: chosenPath, scale: 1.0, offsetY: 0.0, zoom: 1.0, cameraMode: "full" });
  appendLog(`Avatar cambiado a: ${chosenPath ? chosenPath.split(/[\\/]/).pop() : "Avatar integrado"}`);
});

let debugHudActive = false;
document.getElementById("btnToggleHud")?.addEventListener("click", () => {
  debugHudActive = !debugHudActive;
  window.controlAPI.updatePetStyle({ toggleDebugHud: debugHudActive });
  appendLog(`Telemetría en pantalla: ${debugHudActive ? "Activada" : "Desactivada"} (Tecla D en el visor)`);
});

voiceSelect.addEventListener("change", async () => {
  saveAndEmitStyle();
  await persistAndSyncTts();
  appendLog(`Voz Piper seleccionada: ${voiceSelect.value}`);
});

// --- VOCES HUGGING FACE, KOKORO Y RVC ---
let cachedRvcModels = [];
let selectedAnimeRefPath = "";

function updateTtsEnginePanels() {
  const eng = document.getElementById("ttsEngineSelect")?.value || "piper";
  const show = (id, cond) => {
    const el = document.getElementById(id);
    if (el) el.style.display = cond ? "" : "none";
  };
  show("ttsBoxKokoro", eng === "kokoro");
  show("ttsBoxAnimeLocal", eng === "anime_local");
  show("ttsBoxFish", eng === "fish_audio");
  show("ttsBoxPiper", eng === "piper");
}

function collectTtsSettings() {
  const rvcModelPath = document.getElementById("rvcModelSelect")?.value || "";
  const matchedRvc = cachedRvcModels.find((m) => m.path === rvcModelPath);
  return {
    engine: document.getElementById("ttsEngineSelect")?.value || "piper",
    voice: voiceSelect?.value || "es_MX-claude-high|0",
    kokoro_voice: document.getElementById("kokoroVoiceSelect")?.value || "ef_dora",
    anime_tts_url: (document.getElementById("animeTtsUrlInput")?.value || "http://127.0.0.1:8000/v1/audio/speech").trim(),
    anime_tts_voice: (document.getElementById("animeTtsVoiceInput")?.value || "megumin").trim(),
    anime_ref_audio: selectedAnimeRefPath,
    fish_api_key: (document.getElementById("fishApiKeyInput")?.value || "").trim(),
    fish_voice_id: (document.getElementById("fishVoiceIdInput")?.value || "").trim(),
    fish_model: document.getElementById("fishModelSelect")?.value || "s3-pro-free",
    rvc_enabled: Boolean(document.getElementById("rvcEnabledCheck")?.checked),
    rvc_model: rvcModelPath,
    rvc_index: matchedRvc?.index_path || "",
    rvc_pitch: parseInt(document.getElementById("rvcPitchRange")?.value || "0", 10),
    rvc_api_url: (document.getElementById("rvcApiUrlInput")?.value || "").trim(),
  };
}

async function persistAndSyncTts() {
  updateTtsEnginePanels();
  const ttsCfg = collectTtsSettings();
  await window.controlAPI?.saveAppSettings?.({ tts: ttsCfg });
  sendWsPayload({ accion: "configurar_tts", config: ttsCfg });
}

async function refreshHfVoices(selectVoiceId = null, selectRvcPath = null) {
  try {
    const data = await window.controlAPI.listHfVoices();
    const installed = data.installed || [];
    const catalog = data.catalog || [];
    cachedRvcModels = data.rvcModels || [];
    const kokoroReady = Boolean(data.kokoroInstalled);

    const kokoroHint = document.getElementById("kokoroStatusHint");
    if (kokoroHint) {
      kokoroHint.textContent = kokoroReady
        ? "Kokoro-82M v1.0 instalado localmente y listo para síntesis 100% offline."
        : "Faltan pesos de Kokoro-82M: selecciona 'Kokoro-82M v1.0' abajo en Catálogo y pulsa Descargar.";
    }

    const prevValue = selectVoiceId || voiceSelect.value || getSaved().voice;
    voiceSelect.innerHTML = "";

    for (const v of installed) {
      const opt = document.createElement("option");
      opt.value = `${v.id}|0`;
      opt.textContent = `${v.label} (${v.size_mb} MB)`;
      voiceSelect.appendChild(opt);
    }

    const hasClaude = installed.some((v) => v.id === "es_MX-claude-high");
    if (hasClaude) {
      const animeOpt = document.createElement("option");
      animeOpt.value = "es_MX-claude-high|4.0";
      animeOpt.textContent = "Claude es_MX (tono agudo +4, opcional)";
      voiceSelect.appendChild(animeOpt);
    }

    if (prevValue && [...voiceSelect.options].some((o) => o.value === prevValue)) {
      voiceSelect.value = prevValue;
    }

    const rvcSelect = document.getElementById("rvcModelSelect");
    if (rvcSelect) {
      const prevRvc = selectRvcPath || rvcSelect.value;
      rvcSelect.innerHTML = '<option value="">(Usar modelo activo del servidor RVC)</option>';
      for (const m of cachedRvcModels) {
        const opt = document.createElement("option");
        opt.value = m.path;
        const idxTag = m.index_path ? " + .index" : "";
        opt.textContent = `${m.id}${idxTag} (${m.size_mb} MB)`;
        rvcSelect.appendChild(opt);
      }
      if (prevRvc && [...rvcSelect.options].some((o) => o.value === prevRvc)) {
        rvcSelect.value = prevRvc;
      } else if (!prevRvc && cachedRvcModels.length > 0) {
        rvcSelect.value = cachedRvcModels[0].path;
      }
    }

    hfCatalogSelect.innerHTML = "";
    for (const item of catalog) {
      const isInstalled =
        (item.id === "kokoro-82m-v1" && kokoroReady) ||
        installed.some((v) => v.id === item.id);
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = isInstalled ? `${item.label} (instalada)` : item.label;
      hfCatalogSelect.appendChild(opt);
    }
  } catch (err) {
    hfStatus.textContent = `No se pudieron listar las voces: ${err.message}`;
  }
}

async function handleHfDownload(target) {
  if (!target) return;
  btnDownloadHf.disabled = true;
  btnDownloadHfUrl.disabled = true;
  hfStatus.textContent = `Descargando '${target}'...`;
  const res = await window.controlAPI.downloadHfVoice(target);
  btnDownloadHf.disabled = false;
  btnDownloadHfUrl.disabled = false;

  if (!res.ok) {
    hfStatus.textContent = `Error: ${res.error}`;
    return;
  }

  if (res.kind === "kokoro_bundle") {
    hfStatus.textContent = "Kokoro-82M instalado correctamente. Activando motor Kokoro...";
    await refreshHfVoices();
    const engEl = document.getElementById("ttsEngineSelect");
    if (engEl) engEl.value = "kokoro";
    await persistAndSyncTts();
  } else if (res.kind === "rvc_model") {
    hfStatus.textContent = `Modelo RVC descargado: ${res.filename}`;
    await refreshHfVoices(null, res.path?.toLowerCase().endsWith(".pth") ? res.path : null);
    await persistAndSyncTts();
  } else if (res.kind === "piper_voice") {
    const newSpec = `${res.voice_id}|0`;
    hfStatus.textContent = `Voz Piper lista: ${res.label} (${res.voice_id}).`;
    await refreshHfVoices(newSpec);
    saveAndEmitStyle({ voice: newSpec });
    await persistAndSyncTts();
  } else {
    selectedAnimeRefPath = res.path || "";
    hfStatus.textContent = `Audio de referencia guardado en: ${res.path}`;
    await persistAndSyncTts();
  }
}

btnDownloadHf.addEventListener("click", () => handleHfDownload(hfCatalogSelect.value));
btnDownloadHfUrl.addEventListener("click", () => handleHfDownload(hfUrlInput.value.trim()));

wakeWordCheck.addEventListener("change", () => {
  saveAndEmitStyle();
  sendWsPayload({ accion: "wake_word", activo: wakeWordCheck.checked });
  appendLog(
    wakeWordCheck.checked
      ? "Activación por nombre ACTIVADA: responderá al decir 'Sora' o pulsar Alt+S."
      : "Micrófono continuo ACTIVADO: responderá a todo lo que escuche."
  );
});

async function handleAvatarImport(mode) {
  const res = await window.controlAPI?.importAvatarSource?.(mode);
  if (!res || res.canceled) return;
  if (!res.ok) {
    appendLog(`Error al importar modelo: ${res.error || "formato no compatible"}`);
    return;
  }
  scaleRange.value = "1.0";
  offsetYRange.value = "0.0";
  zoomRange.value = "1.0";
  saveAndEmitStyle({ vrmPath: res.path, scale: 1.0, offsetY: 0.0, zoom: 1.0 });
  await refreshAvatarList();
  appendLog(`Modelo importado y activado: ${res.name || res.path}`);
  if (res.kind === "live2d") {
    const core = await window.controlAPI?.getLive2dCoreStatus?.();
    if (core && !core.installed) {
      appendLog("Aviso Live2D: selecciona 'live2dcubismcore.min.js' con el botón 'Cubism Core' para renderizar archivos .moc3.");
    }
  }
}

btnImportFolder?.addEventListener("click", () => handleAvatarImport("folder"));
btnImportZip?.addEventListener("click", () => handleAvatarImport("zip"));
btnImportUnity?.addEventListener("click", () => handleAvatarImport("unitypackage"));

btnInstallCubismCore?.addEventListener("click", async () => {
  const res = await window.controlAPI?.installLive2dCore?.();
  if (!res || res.canceled) return;
  if (res.ok) {
    btnInstallCubismCore.textContent = "Cubism Core ✓";
    appendLog(`live2dcubismcore.min.js instalado en: ${res.path}`);
  }
});

(async () => {
  const core = await window.controlAPI?.getLive2dCoreStatus?.();
  if (core?.installed && btnInstallCubismCore) {
    btnInstallCubismCore.textContent = "Cubism Core ✓";
  }
})();

btnPickVrm.addEventListener("click", async () => {
  const vrmPath = await window.controlAPI.pickVrmModel();
  if (vrmPath) {
    scaleRange.value = "1.0";
    offsetYRange.value = "0.0";
    zoomRange.value = "1.0";
    saveAndEmitStyle({ vrmPath, scale: 1.0, offsetY: 0.0, zoom: 1.0 });
    await refreshAvatarList();
    appendLog(`Avatar cargado: ${vrmPath}`);
  }
});

btnResetVrm.addEventListener("click", () => {
  scaleRange.value = "1.0";
  offsetYRange.value = "0.0";
  zoomRange.value = "1.0";
  saveAndEmitStyle({ vrmPath: "", scale: 1.0, offsetY: 0.0, zoom: 1.0 });
  appendLog("Restablecido a avatar 3D integrado.");
});

chkKeepDollPose?.addEventListener("change", () => {
  window.controlAPI?.updatePetStyle?.({ keepDollPose: chkKeepDollPose.checked });
  appendLog(chkKeepDollPose.checked ? "Modo Doll: poses de extremidades fijadas." : "Modo Doll: regreso elástico automático.");
});

btnResetDollPose?.addEventListener("click", () => {
  window.controlAPI?.updatePetStyle?.({ clearDollPose: true });
  appendLog("Poses Doll liberadas.");
});

btnMic.addEventListener("click", () => {
  micMuted = !micMuted;
  btnMic.textContent = micMuted ? "Activar Micrófono" : "Silenciar Micrófono";
  btnMic.classList.toggle("danger", micMuted);
  sendWsPayload({ accion: "mic", activo: !micMuted });
  appendLog(micMuted ? "Micrófono silenciado." : "Micrófono reactivado.");
});

btnStart.addEventListener("click", () => {
  btnStart.disabled = true;
  statusText.textContent = "Iniciando...";
  logsEl.textContent = "Iniciando servidor local de Ollama y Sora...";
  window.controlAPI.startBackend({
    voice: voiceSelect.value,
    wakeWordEnabled: wakeWordCheck.checked,
    soraId: activeSora?.id || pendingSoraBootId || "",
  });
});

btnStop.addEventListener("click", () => {
  window.controlAPI.stopBackend();
});

window.controlAPI.onBackendLog((msg) => appendLog(msg));
window.controlAPI.onBackendStatus((running) => {
  isBackendRunning = running;
  statusText.textContent = running ? "En línea" : "Detenido";
  statusPill.classList.toggle("online", running);
  btnStart.disabled = running;
  btnStop.disabled = !running;
  btnMic.disabled = !running;
  if (!running) {
    micMuted = false;
    btnMic.textContent = "Silenciar Micrófono";
    btnMic.classList.remove("danger");
  } else {
    setupDirectWs();
  }
});

// Botones de gestos interactivos
document.querySelectorAll(".gesture-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const anim = btn.getAttribute("data-anim");
    const label = btn.querySelector(".label")?.textContent || anim;
    if (anim) {
      sendWsPayload({ accion: "test_animacion", animacion: anim });
      appendLog(`Gesto ejecutado: ${label}`);
    }
  });
});

function updateCompanionUI(data) {
  const aff = typeof data.afecto === "number" ? data.afecto : 50;
  const mood = data.humor || "alegre";
  const energy = typeof data.energia === "number" ? data.energia : 90;
  const label = data.etiqueta || "Cariñosa & Atenta";
  const memories = data.recuerdos || [];

  const affVal = document.getElementById("waifuAffectionVal");
  const affFill = document.getElementById("waifuAffectionFill");
  const energyVal = document.getElementById("waifuEnergyVal");
  const energyFill = document.getElementById("waifuEnergyFill");
  const moodBadge = document.getElementById("waifuMoodBadge");
  const labelEl = document.getElementById("waifuAffectionLabel");
  const memoriesList = document.getElementById("waifuMemoriesList");

  if (affVal) affVal.textContent = `${aff} / 100`;
  if (affFill) affFill.style.width = `${Math.min(100, Math.max(0, aff))}%`;
  if (energyVal) energyVal.textContent = `${energy} / 100`;
  if (energyFill) energyFill.style.width = `${Math.min(100, Math.max(0, energy))}%`;
  if (labelEl) labelEl.textContent = `Vínculo: ${label}`;

  const moodSel = document.getElementById("companionMoodSelect");
  if (moodSel) moodSel.value = mood;
  const affSlider = document.getElementById("companionAffectionRange");
  if (affSlider) affSlider.value = String(aff);
  if (moodBadge) {
    moodBadge.textContent = `Estado: ${mood.charAt(0).toUpperCase() + mood.slice(1)}`;
  }

  if (memoriesList && Array.isArray(memories)) {
    memoriesList.textContent = "";
    if (memories.length === 0) {
      const emptyTag = document.createElement("div");
      emptyTag.className = "memory-tag";
      emptyTag.textContent = "Sin registros todavía";
      memoriesList.appendChild(emptyTag);
    } else {
      for (const m of memories) {
        const tag = document.createElement("div");
        tag.className = "memory-tag";
        const span = document.createElement("span");
        span.textContent = String(m);
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "memory-del";
        delBtn.title = "Eliminar recuerdo";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => {
          sendWsPayload({ accion: "eliminar_recuerdo_waifu", texto: String(m) });
        });
        tag.appendChild(span);
        tag.appendChild(delBtn);
        memoriesList.appendChild(tag);
      }
    }
  }
}

// --- INTERACCIONES MODO WAIFU ---
const btnHeadpatWaifu = document.getElementById("btnHeadpatWaifu");
const btnComplimentWaifu = document.getElementById("btnComplimentWaifu");
const btnCoffeeBreakWaifu = document.getElementById("btnCoffeeBreakWaifu");
const btnRelaxWaifu = document.getElementById("btnRelaxWaifu");
const btnAddMemory = document.getElementById("btnAddMemory");
const newMemoryInput = document.getElementById("newMemoryInput");
const coworkerToggleCheck = document.getElementById("coworkerToggleCheck");

btnHeadpatWaifu?.addEventListener("click", () => {
  sendWsPayload({ accion: "afecto_evento", tipo: "headpat", puntos: 2 });
  sendWsPayload({ accion: "test_animacion", animacion: "celebrando" });
  appendLog("Interacción registrada: caricia (+2 vínculo).");
});

btnComplimentWaifu?.addEventListener("click", () => {
  sendWsPayload({ accion: "afecto_evento", tipo: "cumplido", puntos: 3 });
  sendWsPayload({
    accion: "enviar_texto",
    texto: "¡Eres una compañera increíble, Sora! Me encanta trabajar contigo.",
  });
  appendLog("Interacción registrada: conversación (+3 vínculo).");
});

btnCoffeeBreakWaifu?.addEventListener("click", () => {
  sendWsPayload({
    accion: "enviar_texto",
    texto: "Tomemos un pequeño descanso de café juntos, ¿qué opinas?",
  });
  appendLog("Interacción registrada: pausa de descanso.");
});

btnRelaxWaifu?.addEventListener("click", () => {
  sendWsPayload({ accion: "test_animacion", animacion: "modo_gaming_dormida" });
  appendLog("Estado actualizado: reposo.");
});

btnAddMemory?.addEventListener("click", () => {
  const val = (newMemoryInput?.value || "").trim();
  if (val) {
    sendWsPayload({ accion: "guardar_recuerdo_waifu", texto: val });
    appendLog(`Memoria guardada: ${val}`);
    newMemoryInput.value = "";
  }
});

newMemoryInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    btnAddMemory?.click();
  }
});

coworkerToggleCheck?.addEventListener("change", () => {
  sendWsPayload({ accion: "activar" });
  appendLog(
    coworkerToggleCheck.checked
      ? "Modo asistente continuo activado (Alt+S)."
      : "Modo asistente continuo desactivado."
  );
});

// --- INTEGRACIONES ---
let integrationsState = [];

function setIntegrationsHint(msg) {
  const el = document.getElementById("integrationsHint");
  if (el) el.textContent = msg || "";
}

function updateIntegrationEvent(ev) {
  const el = document.getElementById("spotifyNowPlaying");
  if (!el || !ev) return;
  if (ev.origen === "spotify" && ev.tipo === "track_changed" && ev.datos) {
    const d = ev.datos;
    const artists = d.artists ? ` - ${d.artists}` : "";
    const state = d.is_playing === false ? " (en pausa)" : "";
    el.textContent = `Ahora suena en Spotify: ${d.track || "Desconocido"}${artists}${state}`;
    el.style.display = "";
  } else if (ev.origen === "spotify" && ev.tipo === "playback_stopped") {
    el.textContent = "Spotify: sin reproducción activa.";
    el.style.display = "";
  }
}

function renderIntegrationsList(items) {
  integrationsState = Array.isArray(items) ? items : [];
  const listEl = document.getElementById("integrationsList");
  const emptyEl = document.getElementById("integrationsEmpty");
  if (!listEl) return;
  listEl.innerHTML = "";
  if (emptyEl) emptyEl.style.display = integrationsState.length ? "none" : "";
  for (const it of integrationsState) {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "10px";
    card.style.padding = "12px";

    const head = document.createElement("div");
    head.className = "row";
    head.style.justifyContent = "space-between";

    const title = document.createElement("div");
    const name = document.createElement("div");
    name.style.fontWeight = "600";
    name.textContent = it.nombre || it.id;
    const sub = document.createElement("div");
    sub.style.fontSize = "12px";
    sub.style.color = "var(--text-muted)";
    const statusLabel = it.error
      ? `Error: ${it.error}`
      : it.configurado
        ? (it.conectado ? "Conectado" : "Listo (sin conexión activa)")
        : "Sin configurar";
    sub.textContent = `${it.habilitado ? "Habilitada" : "Deshabilitada"} · ${statusLabel}${it.requiere_internet ? " · Requiere internet" : ""}`;
    title.append(name, sub);

    const toggleWrap = document.createElement("label");
    toggleWrap.style.display = "flex";
    toggleWrap.style.alignItems = "center";
    toggleWrap.style.gap = "6px";
    toggleWrap.style.fontSize = "12px";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = Boolean(it.habilitado);
    toggle.addEventListener("change", async () => {
      const res = await window.controlAPI?.integrationsApi?.({
        method: "PUT",
        path: `/integrations/${encodeURIComponent(it.id)}/config`,
        body: { habilitado: Boolean(toggle.checked) },
      });
      if (res?.ok) {
        appendLog(`Integración ${it.nombre || it.id}: ${toggle.checked ? "habilitada" : "deshabilitada"}.`);
        await loadIntegrations();
      } else {
        toggle.checked = !toggle.checked;
        appendLog(`No se pudo actualizar ${it.id}: ${res?.error || "error"}`);
      }
    });
    toggleWrap.append(toggle, document.createTextNode("Habilitar"));
    head.append(title, toggleWrap);
    card.append(head);

    const detalles = it.detalles || {};
    if (detalles.ayuda) {
      const help = document.createElement("div");
      help.style.fontSize = "12px";
      help.style.color = "var(--text-muted)";
      help.style.marginTop = "6px";
      help.style.lineHeight = "1.45";
      help.textContent = detalles.ayuda;
      card.append(help);
    }
    if (detalles.redirect_uri) {
      const redirect = document.createElement("div");
      redirect.style.fontSize = "12px";
      redirect.style.marginTop = "6px";
      redirect.textContent = `Redirect URI: ${detalles.redirect_uri}`;
      card.append(redirect);
    }
    if (Array.isArray(detalles.campos_config) && detalles.campos_config.length) {
      const configRow = document.createElement("div");
      configRow.className = "row";
      configRow.style.marginTop = "8px";
      const inputs = {};
      for (const campo of detalles.campos_config) {
        const label = document.createElement("label");
        label.style.fontSize = "12px";
        label.textContent = campo.etiqueta || campo.clave;
        const input = document.createElement("input");
        input.type = campo.tipo === "password" ? "password" : "text";
        input.value = String((detalles.valores || {})[campo.clave] || "");
        input.style.flex = "1";
        input.style.minWidth = "180px";
        inputs[campo.clave] = input;
        configRow.append(label, input);
      }
      const btnSaveCfg = document.createElement("button");
      btnSaveCfg.type = "button";
      btnSaveCfg.className = "btn btn-sm";
      btnSaveCfg.textContent = "Guardar configuración";
      btnSaveCfg.addEventListener("click", async () => {
        const ajustes = {};
        for (const [k, inp] of Object.entries(inputs)) ajustes[k] = String(inp.value || "").trim();
        const res = await window.controlAPI?.integrationsApi?.({
          method: "PUT",
          path: `/integrations/${encodeURIComponent(it.id)}/config`,
          body: { ajustes },
        });
        if (res?.ok) {
          appendLog(`Configuración de ${it.nombre || it.id} guardada.`);
          setIntegrationsHint("");
          await loadIntegrations();
        } else {
          setIntegrationsHint(res?.error || "No se pudo guardar la configuración.");
        }
      });
      configRow.append(btnSaveCfg);
      card.append(configRow);
    }

    const actions = document.createElement("div");
    actions.className = "row";
    actions.style.marginTop = "8px";
    if (it.auth_disponible) {
      const btnAuth = document.createElement("button");
      btnAuth.type = "button";
      btnAuth.className = "btn btn-primary btn-sm";
      btnAuth.textContent = it.configurado ? "Reconectar" : "Conectar";
      btnAuth.addEventListener("click", async () => {
        const res = await window.controlAPI?.integrationsApi?.({
          method: "POST",
          path: `/integrations/${encodeURIComponent(it.id)}/auth/start`,
        });
        if (res?.ok && res.data?.url) {
          if (!res.data.abierto) window.controlAPI?.openExternalUrl?.(res.data.url);
          setIntegrationsHint(res.data.mensaje || "Completa el inicio de sesión en tu navegador.");
        } else if (!res?.ok) {
          setIntegrationsHint(res?.error || "No se pudo iniciar la conexión.");
        } else {
          if (res.data?.mensaje) setIntegrationsHint(res.data.mensaje);
          await loadIntegrations();
        }
      });
      actions.append(btnAuth);
    }
    const btnTest = document.createElement("button");
    btnTest.type = "button";
    btnTest.className = "btn btn-sm";
    btnTest.textContent = "Probar";
    btnTest.addEventListener("click", async () => {
      const res = await window.controlAPI?.integrationsApi?.({
        method: "POST",
        path: `/integrations/${encodeURIComponent(it.id)}/test`,
      });
      const msg = res?.data?.resultado?.mensaje || res?.error || "Sin respuesta";
      setIntegrationsHint(`${it.nombre || it.id}: ${msg}`);
    });
    actions.append(btnTest);
    if (it.configurado) {
      const btnDisc = document.createElement("button");
      btnDisc.type = "button";
      btnDisc.className = "btn btn-danger btn-sm";
      btnDisc.textContent = "Desconectar";
      btnDisc.addEventListener("click", async () => {
        const res = await window.controlAPI?.integrationsApi?.({
          method: "DELETE",
          path: `/integrations/${encodeURIComponent(it.id)}/credentials`,
        });
        if (res?.ok) {
          appendLog(`Credenciales de ${it.nombre || it.id} eliminadas.`);
          await loadIntegrations();
        } else {
          setIntegrationsHint(res?.error || "No se pudieron borrar las credenciales.");
        }
      });
      actions.append(btnDisc);
    }
    card.append(actions);
    listEl.appendChild(card);
  }
}

async function loadIntegrations() {
  if (!resolveSystemFlag("sections.integraciones")) return;
  const res = await window.controlAPI?.integrationsApi?.({ method: "GET", path: "/integrations" });
  if (res?.ok && Array.isArray(res.data?.integraciones)) {
    renderIntegrationsList(res.data.integraciones);
    setIntegrationsHint("");
  } else if (res?.status === 401 || res?.status === 503 || res?.status === 0) {
    setIntegrationsHint(res?.error || "El motor de Sora aún no está iniciado.");
  } else if (!res?.ok) {
    setIntegrationsHint(res?.error || "No se pudo consultar las integraciones.");
  }
}

document.getElementById("btnRefreshIntegrations")?.addEventListener("click", () => loadIntegrations());

async function loadSystemSettings() {
  try {
    const rt = await window.controlAPI?.getRuntimeConfig?.();
    if (!rt) return;
    if (rt.wsUrl) runtimeWsUrl = rt.wsUrl;
    const s = rt.settings || {};
    const hw = s.hardware || {};
    const hwEl = document.getElementById("hwSummaryText");
    if (hwEl && hw.tier) {
      const vramLabel = hw.vram_mb ? `${hw.vram_mb} MB VRAM` : "Sin GPU dedicada";
      hwEl.textContent = `Perfil detectado: ${String(hw.tier).toUpperCase()} (${hw.gpu_name || "CPU"}, ${vramLabel}, ${hw.ram_gb || "?"} GB RAM)`;
    }
    const cfgBrowser = document.getElementById("cfgBrowser");
    const cfgFastModel = document.getElementById("cfgFastModel");
    const cfgRoutingMode = document.getElementById("cfgRoutingMode");
    const cfgReasoningProvider = document.getElementById("cfgReasoningProvider");
    const cfgReasoningModel = document.getElementById("cfgReasoningModel");
    const cfgReasoningBaseUrl = document.getElementById("cfgReasoningBaseUrl");
    const cfgFallbackProvider = document.getElementById("cfgFallbackProvider");
    const cfgFallbackModel = document.getElementById("cfgFallbackModel");
    const cfgFallbackBaseUrl = document.getElementById("cfgFallbackBaseUrl");
    const cfgCtx = document.getElementById("cfgNumCtx");
    const ttsEngineEl = document.getElementById("ttsEngineSelect");
    const headphonesEl = document.getElementById("headphonesCheck");
    if (cfgBrowser && s.browser?.preferred) cfgBrowser.value = s.browser.preferred;
    const routing = s.routing || {};
    if (cfgFastModel) cfgFastModel.value = routing.fast_model || s.ollama?.model || "";
    if (cfgRoutingMode) cfgRoutingMode.value = ["local", "hybrid", "cloud"].includes(routing.mode) ? routing.mode : "hybrid";
    if (cfgReasoningProvider) cfgReasoningProvider.value = routing.reasoning_provider || "";
    if (cfgReasoningModel) cfgReasoningModel.value = routing.reasoning_model || s.architect?.local_model || s.ollama?.heavy_model || "";
    if (cfgReasoningBaseUrl) cfgReasoningBaseUrl.value = routing.reasoning_base_url || s.architect?.api_base_url || "";
    if (cfgFallbackProvider) cfgFallbackProvider.value = routing.fallback_provider || "";
    if (cfgFallbackModel) cfgFallbackModel.value = routing.fallback_model || "";
    if (cfgFallbackBaseUrl) cfgFallbackBaseUrl.value = routing.fallback_base_url || "";
    if (cfgCtx && s.ollama?.num_ctx) cfgCtx.value = String(s.ollama.num_ctx);
    if (ttsEngineEl && s.tts?.engine) {
      ttsEngineEl.value = s.tts.engine === "edge" ? "piper" : s.tts.engine;
    }
    if (headphonesEl) headphonesEl.checked = Boolean(s.stt?.headphones_mode);
    const hubApiEl = document.getElementById("cfgHubApiUrl");
    const hubWebEl = document.getElementById("cfgHubWebUrl");
    if (hubApiEl && s.hub?.api_base_url) hubApiEl.value = s.hub.api_base_url;
    if (hubWebEl && s.hub?.web_base_url) hubWebEl.value = s.hub.web_base_url;

    const t = s.tts || {};
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null && val !== "") el.value = String(val);
    };
    setVal("kokoroVoiceSelect", t.kokoro_voice);
    setVal("animeTtsUrlInput", t.anime_tts_url);
    setVal("animeTtsVoiceInput", t.anime_tts_voice);
    if (t.anime_ref_audio) selectedAnimeRefPath = t.anime_ref_audio;
    setVal("fishApiKeyInput", t.fish_api_key);
    setVal("fishVoiceIdInput", t.fish_voice_id);
    setVal("fishModelSelect", t.fish_model);
    const rvcChk = document.getElementById("rvcEnabledCheck");
    if (rvcChk) rvcChk.checked = Boolean(t.rvc_enabled);
    setVal("rvcApiUrlInput", t.rvc_api_url);
    if (typeof t.rvc_pitch === "number") {
      setVal("rvcPitchRange", t.rvc_pitch);
      const rBadge = document.getElementById("rvcPitchVal");
      if (rBadge) rBadge.textContent = `${t.rvc_pitch >= 0 ? "+" : ""}${t.rvc_pitch} st`;
    }
    if (t.rvc_model) {
      const rvcSel = document.getElementById("rvcModelSelect");
      if (rvcSel) rvcSel.dataset.savedPath = t.rvc_model;
    }
    updateTtsEnginePanels();

    const feat = s.features || {};
    const setChk = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = val !== false;
    };
    setChk("featTerminal", feat.terminal);
    setChk("featGui", feat.gui_control);
    setChk("featWeb", feat.web_agent);
    setChk("featVision", feat.vision);
    setChk("featDocs", feat.documents);
    updateModelRoutingHint();
    updateModelRoutingStatus(routing, hw);
    await loadProviderKeyStatus();
    await loadLocalModelProfiles();
  } catch (err) {
    appendLog(`No se pudo cargar perfil del sistema: ${err.message}`);
  }
}

document.getElementById("ttsEngineSelect")?.addEventListener("change", async (e) => {
  await persistAndSyncTts();
  appendLog(`Motor de voz cambiado a: ${e.target.value}`);
});

for (const id of ["kokoroVoiceSelect", "rvcEnabledCheck", "rvcModelSelect"]) {
  document.getElementById(id)?.addEventListener("change", () => persistAndSyncTts());
}

for (const id of ["animeTtsUrlInput", "animeTtsVoiceInput", "fishApiKeyInput", "fishVoiceIdInput", "fishModelSelect", "rvcApiUrlInput"]) {
  document.getElementById(id)?.addEventListener("change", () => persistAndSyncTts());
}

document.getElementById("rvcPitchRange")?.addEventListener("input", (e) => {
  const v = parseInt(e.target.value || "0", 10);
  const badge = document.getElementById("rvcPitchVal");
  if (badge) badge.textContent = `${v >= 0 ? "+" : ""}${v} st`;
});
document.getElementById("rvcPitchRange")?.addEventListener("change", () => persistAndSyncTts());

document.getElementById("btnImportRvcModel")?.addEventListener("click", async () => {
  const res = await window.controlAPI?.importVoiceAsset?.("rvc");
  if (!res || res.canceled || !res.ok) return;
  await refreshHfVoices(null, res.pthPath || null);
  const rvcChk = document.getElementById("rvcEnabledCheck");
  if (rvcChk && res.pthPath) rvcChk.checked = true;
  await persistAndSyncTts();
  appendLog(`Modelo RVC importado: ${res.pthPath || "índice .index"}`);
});

document.getElementById("btnImportRefAudio")?.addEventListener("click", async () => {
  const res = await window.controlAPI?.importVoiceAsset?.("ref_audio");
  if (!res || res.canceled || !res.ok) return;
  selectedAnimeRefPath = res.path;
  const hint = document.getElementById("animeRefHint");
  if (hint) hint.textContent = `Audio referencia seleccionado: ${res.filename}`;
  await persistAndSyncTts();
  appendLog(`Audio de referencia importado: ${res.path}`);
});

document.getElementById("btnTestVoice")?.addEventListener("click", async () => {
  await persistAndSyncTts();
  sendWsPayload({
    accion: "probar_voz",
    texto: "¡Hola! Así suena mi nueva voz configurada. ¿Te gusta cómo me escucho ahora?",
  });
  appendLog("Prueba de voz enviada.");
});

document.getElementById("headphonesCheck")?.addEventListener("change", async (e) => {
  const activo = Boolean(e.target.checked);
  await window.controlAPI?.saveAppSettings?.({ stt: { headphones_mode: activo } });
  sendWsPayload({ accion: "modo_audifonos", activo });
  appendLog(activo ? "Modo Audífonos activado (barge-in por voz)." : "Modo Altavoces activo (sin auto-eco).");
});

const MODEL_PROVIDER_NAMES = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openrouter: "OpenRouter",
};
let providerKeyState = { providers: {}, secure_store_available: false };
let localModelProfiles = [];
let localModelVramMb = 0;

function updateModelRoutingHint() {
  const mode = document.getElementById("cfgRoutingMode")?.value || "hybrid";
  const hint = document.getElementById("routingModeHint");
  if (!hint) return;
  const copy = {
    local: "Todo el razonamiento va a Ollama. Las peticiones cotidianas usan Fast Local.",
    hybrid: "La charla diaria se queda en Fast Local. Solo las tareas complejas usan Reasoning.",
    cloud: "Las respuestas y la clasificación generativa usan el proveedor externo configurado.",
  };
  hint.textContent = copy[mode] || copy.hybrid;
}

function isSafeProviderBaseUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function updateModelRoutingStatus(routing = {}, hardware = {}) {
  const target = document.getElementById("routingRuntimeStatus");
  if (!target) return;
  const mode = document.getElementById("cfgRoutingMode")?.value || routing.mode || "hybrid";
  const modeLabel = { local: "100% Local", hybrid: "Híbrido Inteligente", cloud: "Nube" }[mode] || "Híbrido Inteligente";
  const provider = document.getElementById("cfgReasoningProvider")?.value || routing.reasoning_provider || "sin seleccionar";
  const model = document.getElementById("cfgReasoningModel")?.value || routing.reasoning_model || "sin configurar";
  const fast = document.getElementById("cfgFastModel")?.value || routing.fast_model || "sin configurar";
  const vram = Number(hardware.vram_mb || 0);
  target.textContent = "Configuración: " + modeLabel + ". Fast Local: " + fast + ". Reasoning: " + provider + " / " + model + ". "
    + (vram && vram < 12288 ? "Para un modelo local grande se recomiendan 12 GB o más de VRAM. " : "")
    + "Reinicia el motor para aplicar.";
  updateFastModelHint();
}

function updateFastModelHint() {
  const hint = document.getElementById("fastModelHint");
  const input = document.getElementById("cfgFastModel");
  if (!hint || !input) return;
  const selected = localModelProfiles.find((item) => String(item.name || "").toLowerCase() === input.value.trim().toLowerCase());
  if (!selected) {
    hint.style.color = "var(--text-muted)";
    hint.textContent = localModelProfiles.length
      ? "No aparece en los modelos instalados. Instálalo con Ollama y selecciona un perfil Q4_K_M que quepa en VRAM."
      : "Elige un modelo 3B–8B Q4_K_M que quepa entero en VRAM. Sora no descarga modelos automáticamente.";
    return;
  }
  const sizeGb = selected.size_bytes ? (selected.size_bytes / (1024 ** 3)).toFixed(1) + " GB" : "tamaño desconocido";
  if (selected.fits_fast_profile) {
    hint.style.color = "var(--success)";
    hint.textContent = "Estimación compatible: " + selected.parameter_size + ", " + selected.quantization + ", " + sizeGb + "; ocupa como máximo el 84% de " + (localModelVramMb / 1024).toFixed(1) + " GB de VRAM detectada.";
  } else {
    hint.style.color = "var(--warn)";
    hint.textContent = "Este modelo no cumple el perfil recomendado: " + (selected.parameter_size || "parámetros desconocidos") + ", " + (selected.quantization || "cuantización desconocida") + ", " + sizeGb + ".";
  }
}

async function loadLocalModelProfiles() {
  const result = await window.controlAPI?.integrationsApi?.({ method: "GET", path: "/models/local" });
  if (!result?.ok || !result.data?.ok) {
    updateFastModelHint();
    return;
  }
  localModelProfiles = Array.isArray(result.data.models) ? result.data.models : [];
  localModelVramMb = Number(result.data.vram_mb || 0);
  const list = document.getElementById("cfgFastModelOptions");
  if (list) {
    list.replaceChildren(...localModelProfiles.map((item) => {
      const option = document.createElement("option");
      option.value = item.name || "";
      option.label = item.fits_fast_profile
        ? "Fast Local compatible · " + item.parameter_size + " · " + item.quantization
        : [item.parameter_size, item.quantization].filter(Boolean).join(" · ");
      return option;
    }));
  }
  updateFastModelHint();
}

function updateProviderKeyStatus() {
  const provider = document.getElementById("cfgCredentialProvider")?.value || "openai";
  const status = document.getElementById("providerKeyStatus");
  if (!status) return;
  if (!providerKeyState.secure_store_available) {
    status.textContent = "Almacén cifrado de Windows no disponible.";
    return;
  }
  status.textContent = providerKeyState.providers?.[provider]
    ? "Clave de " + (MODEL_PROVIDER_NAMES[provider] || provider) + " guardada en Windows."
    : "No hay una clave guardada para " + (MODEL_PROVIDER_NAMES[provider] || provider) + ".";
}

async function loadProviderKeyStatus() {
  const result = await window.controlAPI?.integrationsApi?.({ method: "GET", path: "/models/providers" });
  if (result?.ok && result.data?.ok) {
    providerKeyState = result.data;
    updateProviderKeyStatus();
  } else {
    const status = document.getElementById("providerKeyStatus");
    if (status) status.textContent = "Inicia el motor para consultar el almacén cifrado.";
  }
}

document.getElementById("cfgRoutingMode")?.addEventListener("change", () => {
  updateModelRoutingHint();
  updateModelRoutingStatus();
});
for (const id of ["cfgFastModel", "cfgReasoningProvider", "cfgReasoningModel"]) {
  document.getElementById(id)?.addEventListener("input", () => {
    updateModelRoutingStatus();
    updateFastModelHint();
  });
}
document.getElementById("cfgCredentialProvider")?.addEventListener("change", updateProviderKeyStatus);
document.getElementById("btnSaveProviderKey")?.addEventListener("click", async () => {
  const provider = document.getElementById("cfgCredentialProvider")?.value || "openai";
  const keyInput = document.getElementById("cfgProviderApiKey");
  const apiKey = String(keyInput?.value || "").trim();
  if (!apiKey) {
    updateProviderKeyStatus();
    return;
  }
  const result = await window.controlAPI?.integrationsApi?.({
    method: "PUT",
    path: "/models/providers",
    body: { provider, api_key: apiKey },
  });
  if (result?.ok && result.data?.ok) {
    providerKeyState.providers = { ...(providerKeyState.providers || {}), [provider]: true };
    if (keyInput) keyInput.value = "";
    updateProviderKeyStatus();
    appendLog("Clave de " + (MODEL_PROVIDER_NAMES[provider] || provider) + " guardada cifrada en Windows.");
  } else {
    const status = document.getElementById("providerKeyStatus");
    if (status) status.textContent = result?.error || "No se pudo guardar la clave.";
  }
});
document.getElementById("btnClearProviderKey")?.addEventListener("click", async () => {
  const provider = document.getElementById("cfgCredentialProvider")?.value || "openai";
  const result = await window.controlAPI?.integrationsApi?.({
    method: "PUT",
    path: "/models/providers",
    body: { provider, clear: true },
  });
  if (result?.ok && result.data?.ok) {
    providerKeyState.providers = { ...(providerKeyState.providers || {}), [provider]: false };
    updateProviderKeyStatus();
    appendLog("Clave de " + (MODEL_PROVIDER_NAMES[provider] || provider) + " quitada del almacén cifrado.");
  }
});

document.getElementById("btnSaveSettings")?.addEventListener("click", async () => {
  const modelName = (document.getElementById("cfgFastModel")?.value || "qwen3:4b").trim();
  const heavyName = (document.getElementById("cfgReasoningModel")?.value || "").trim();
  const routingMode = document.getElementById("cfgRoutingMode")?.value || "hybrid";
  const reasoningProvider = document.getElementById("cfgReasoningProvider")?.value || "";
  const fallbackProvider = document.getElementById("cfgFallbackProvider")?.value || "";
  const fallbackModel = (document.getElementById("cfgFallbackModel")?.value || "").trim();
  const numCtx = parseInt(document.getElementById("cfgNumCtx")?.value || "4096", 10);
  const browserPref = document.getElementById("cfgBrowser")?.value || "auto";
  const hint = document.getElementById("cfgSaveHint");
  if (routingMode === "cloud" && !["openai", "anthropic", "gemini", "openrouter"].includes(reasoningProvider)) {
    if (hint) hint.textContent = "En modo Nube, el proveedor de razonamiento debe ser externo.";
    return;
  }
  if (fallbackProvider && !fallbackModel) {
    if (hint) hint.textContent = "Indica un modelo de respaldo o selecciona Sin respaldo.";
    return;
  }
  if (routingMode === "local" && reasoningProvider && reasoningProvider !== "ollama") {
    if (hint) hint.textContent = "En modo 100% Local, el razonamiento debe usar Ollama.";
    return;
  }
  if (routingMode === "local" && fallbackProvider && fallbackProvider !== "ollama") {
    if (hint) hint.textContent = "En modo 100% Local, el respaldo también debe ser Ollama.";
    return;
  }
  const reasoningBaseUrl = (document.getElementById("cfgReasoningBaseUrl")?.value || "").trim();
  const fallbackBaseUrl = (document.getElementById("cfgFallbackBaseUrl")?.value || "").trim();
  if (!isSafeProviderBaseUrl(reasoningBaseUrl) || !isSafeProviderBaseUrl(fallbackBaseUrl)) {
    if (hint) hint.textContent = "Las URL deben ser http(s), sin usuario, contraseña, parámetros ni fragmento.";
    return;
  }
  const partial = {
    browser: { preferred: browserPref },
    routing: {
      mode: routingMode,
      fast_model: modelName,
      reasoning_provider: reasoningProvider,
      reasoning_model: heavyName,
      reasoning_base_url: reasoningBaseUrl,
      fallback_provider: fallbackProvider,
      fallback_model: fallbackModel,
      fallback_base_url: fallbackBaseUrl,
    },
    ollama: {
      router_model: modelName,
      model: modelName,
      heavy_model: reasoningProvider === "ollama" && heavyName ? heavyName : modelName,
      num_ctx: numCtx,
    },
    architect: { local_model: reasoningProvider === "ollama" && heavyName ? heavyName : modelName },
    tts: collectTtsSettings(),
    features: {
      terminal: Boolean(document.getElementById("featTerminal")?.checked),
      gui_control: Boolean(document.getElementById("featGui")?.checked),
      web_agent: Boolean(document.getElementById("featWeb")?.checked),
      vision: Boolean(document.getElementById("featVision")?.checked),
      documents: Boolean(document.getElementById("featDocs")?.checked),
    },
  };
  const res = await window.controlAPI?.saveAppSettings?.(partial);
  if (res?.ok) {
    if (hint) hint.textContent = "Guardado en sora_settings.json (reinicia el motor para aplicar).";
    updateModelRoutingStatus(partial.routing);
    appendLog("Preferencias de modelos actualizadas en sora_settings.json; reinicia el motor para aplicarlas.");
  } else if (hint) {
    hint.textContent = `Error al guardar: ${res?.error || "desconocido"}`;
  }
});

// --- PERSONALIDAD EDITABLE DE SORA ---
let activePersonalityPresets = {};
let activeArchetype = "cute";

function renderPersonalityUI(p) {
  if (!p) return;
  if (p.presets) activePersonalityPresets = p.presets;
  activeArchetype = p.archetype || "cute";

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) el.value = String(val);
  };
  setVal("persNameInput", p.assistant_name || "Sora");
  setVal("persTraitsInput", p.personality_traits || "");
  setVal("persPromptInput", p.system_prompt || "");
  setVal("persScenarioInput", p.scenario || "");
  setVal("persGreetingInput", p.first_mes || "");
  setVal("persLengthSelect", p.response_style || "equilibrada");

  const expr = typeof p.expressiveness === "number" ? p.expressiveness : 0.85;
  setVal("persExpressivenessRange", expr);
  const exprBadge = document.getElementById("persExpressivenessVal");
  if (exprBadge) exprBadge.textContent = `${Math.round(expr * 100)}%`;

  const proChk = document.getElementById("persProactiveCheck");
  if (proChk) proChk.checked = p.allow_proactive !== false;

  document.querySelectorAll("#personalityPresetGrid .preset-card").forEach((card) => {
    card.classList.toggle("active", card.getAttribute("data-preset") === activeArchetype);
  });

  const banner = document.getElementById("persActivePackBanner");
  const bannerTxt = document.getElementById("persPackInfoText");
  if (banner && bannerTxt) {
    if (p.source_pack && p.source_pack.title) {
      banner.style.display = "flex";
      bannerTxt.textContent = `Pack Sora Hub activo: ${p.source_pack.title} (v${p.source_pack.semver || "1.0.0"})`;
    } else {
      banner.style.display = "none";
    }
  }

  const quickLabel = document.getElementById("quickPersonaLabel");
  if (quickLabel) {
    const presetMeta = activePersonalityPresets[activeArchetype];
    const archTitle = presetMeta ? presetMeta.label.split(" ")[0] : activeArchetype;
    quickLabel.textContent = `${p.assistant_name || "Sora"} · ${archTitle}`;
  }
}

async function loadPersonalityState() {
  try {
    const res = await window.controlAPI?.getPersonality?.();
    if (res?.ok && res.data) {
      renderPersonalityUI(res.data);
    }
  } catch (err) {
    appendLog(`No se pudo cargar personalidad: ${err.message}`);
  }
}

function collectPersonalityPatch() {
  return {
    assistant_name: (document.getElementById("persNameInput")?.value || "Sora").trim(),
    archetype: activeArchetype,
    personality_traits: (document.getElementById("persTraitsInput")?.value || "").trim(),
    system_prompt: (document.getElementById("persPromptInput")?.value || "").trim(),
    scenario: (document.getElementById("persScenarioInput")?.value || "").trim(),
    first_mes: (document.getElementById("persGreetingInput")?.value || "").trim(),
    response_style: document.getElementById("persLengthSelect")?.value || "equilibrada",
    expressiveness: parseFloat(document.getElementById("persExpressivenessRange")?.value || "0.85"),
    allow_proactive: Boolean(document.getElementById("persProactiveCheck")?.checked),
  };
}

document.querySelectorAll("#personalityPresetGrid .preset-card").forEach((card) => {
  card.addEventListener("click", () => {
    const key = card.getAttribute("data-preset");
    if (!key) return;
    activeArchetype = key;
    document.querySelectorAll("#personalityPresetGrid .preset-card").forEach((c) => c.classList.toggle("active", c === card));
    const preset = activePersonalityPresets[key];
    if (preset) {
      renderPersonalityUI({ ...preset, presets: activePersonalityPresets, source_pack: null });
    }
  });
});

document.getElementById("persExpressivenessRange")?.addEventListener("input", (e) => {
  const badge = document.getElementById("persExpressivenessVal");
  if (badge) badge.textContent = `${Math.round(parseFloat(e.target.value || "0.85") * 100)}%`;
});

async function applyPersonalityNow(saludar = false) {
  const patch = collectPersonalityPatch();
  const resetChat = Boolean(document.getElementById("persResetChatCheck")?.checked);
  const statusEl = document.getElementById("persSaveStatus");
  if (statusEl) statusEl.textContent = "Aplicando...";

  const saved = await window.controlAPI?.savePersonality?.(patch);
  if (saved?.ok && saved.data) {
    renderPersonalityUI(saved.data);
  }
  sendWsPayload({
    accion: "actualizar_personalidad",
    personalidad: patch,
    reset_chat: resetChat,
    saludar,
  });

  if (statusEl) statusEl.textContent = "¡Personalidad aplicada!";
  setTimeout(() => {
    if (statusEl) statusEl.textContent = "Cambios en vivo";
  }, 2400);
  appendLog(`Personalidad actualizada: ${patch.assistant_name} (${patch.archetype}).`);
}

document.getElementById("btnApplyPersonality")?.addEventListener("click", () => applyPersonalityNow(false));
document.getElementById("btnGreetPersonality")?.addEventListener("click", () => applyPersonalityNow(true));

document.getElementById("companionMoodSelect")?.addEventListener("change", (e) => {
  sendWsPayload({ accion: "modificar_companera", humor: e.target.value });
});
document.getElementById("companionAffectionRange")?.addEventListener("change", (e) => {
  sendWsPayload({ accion: "modificar_companera", afecto: parseInt(e.target.value || "50", 10) });
});

// --- PUENTE SORA HUB (OAUTH PKCE + CATÁLOGO + BIBLIOTECA) ---
const HUB_TYPE_LABELS = {
  sora_pack: "Personalidad",
  theme_pack: "Tema visual",
  emote_timeline: "Expresiones",
  wasm_plugin: "Complemento",
};

async function activatePackManifest(manifest, metaSlug = "") {
  if (!manifest) return;
  if (manifest.mod_type === "theme_pack" && manifest.theme_tokens) {
    applyControlTheme("light", manifest.theme_tokens);
    appendLog(`Tema de Sora Hub activado: ${manifest.title || metaSlug}`);
    return;
  }

  if (manifest.mod_type === "sora_pack" || (manifest.spec === "chara_card_v3" && manifest.data)) {
    const res = await window.controlAPI?.applyPersonalityPack?.(manifest);
    if (res?.ok && res.data) renderPersonalityUI(res.data);
    sendWsPayload({ accion: "aplicar_pack_hub", manifest });

    const cardExt = manifest.card?.data?.extensions || {};
    if (cardExt.sora_theme_tokens) {
      applyControlTheme("light", cardExt.sora_theme_tokens);
    }
    switchTab("tab-waifu");
    appendLog(`Pack de personalidad activado: ${manifest.title || metaSlug}`);
  }
}

async function refreshHubStatus() {
  try {
    const st = await window.controlAPI?.hubStatus?.();
    if (!st) return;
    const pill = document.getElementById("hubApiStatusPill");
    const txt = document.getElementById("hubApiStatusText");
    const uTitle = document.getElementById("hubUserTitle");
    const uSub = document.getElementById("hubUserSub");
    const btnLogin = document.getElementById("btnHubLogin");
    const btnSync = document.getElementById("btnHubSync");
    const btnLogout = document.getElementById("btnHubLogout");

    if (pill && txt) {
      pill.classList.toggle("online", Boolean(st.apiOnline));
      txt.textContent = st.apiOnline ? "Hub API en línea" : "Modo Local (API offline)";
    }

    if (uTitle && uSub) {
      if (st.connected && st.user) {
        uTitle.textContent = `${st.user.display_name || st.user.username} (@${st.user.username})`;
        uSub.textContent = st.lastSync
          ? `Última sincronización: ${new Date(st.lastSync).toLocaleTimeString()}`
          : "Cuenta vinculada vía OAuth 2.0 PKCE";
        if (btnLogin) btnLogin.style.display = "none";
        if (btnLogout) btnLogout.style.display = "";
        if (btnSync) btnSync.disabled = !st.apiOnline;
      } else {
        uTitle.textContent = "Sin cuenta vinculada";
        uSub.textContent = st.apiOnline
          ? "Conéctate para sincronizar tu biblioteca de Sora Hub."
          : "Puedes usar packs locales o importar archivos .json mientras el Hub API no esté corriendo.";
        if (btnLogin) btnLogin.style.display = "";
        if (btnLogout) btnLogout.style.display = "none";
        if (btnSync) btnSync.disabled = true;
      }
    }
  } catch (err) {
    appendLog(`Error consultando estado de Sora Hub: ${err.message}`);
  }
}

async function refreshHubInstalled() {
  const listEl = document.getElementById("hubInstalledList");
  if (!listEl) return;
  const packs = (await window.controlAPI?.hubListInstalled?.()) || [];
  listEl.textContent = "";
  if (packs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "Aún no tienes paquetes instalados. Instala uno del catálogo abajo o importa un .json.";
    listEl.appendChild(empty);
    return;
  }

  for (const p of packs) {
    const card = document.createElement("div");
    card.className = "hub-card";

    const top = document.createElement("div");
    top.className = "hub-badges";
    const typePill = document.createElement("span");
    typePill.className = "hub-pill";
    typePill.textContent = HUB_TYPE_LABELS[p.mod_type] || p.mod_type;
    const verPill = document.createElement("span");
    verPill.className = "hub-pill muted";
    verPill.textContent = `v${p.semver || "1.0.0"}`;
    top.appendChild(typePill);
    top.appendChild(verPill);

    const title = document.createElement("div");
    title.style.cssText = "font-size:13px;font-weight:700;";
    title.textContent = p.title || p.slug;

    const desc = document.createElement("div");
    desc.className = "hint";
    desc.textContent = p.summary || "";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:6px;margin-top:4px;";
    const btnUse = document.createElement("button");
    btnUse.className = "primary";
    btnUse.style.cssText = "flex:1;padding:6px 10px;font-size:11.5px;";
    btnUse.textContent = "Activar";
    btnUse.addEventListener("click", async () => {
      const manifest = await window.controlAPI?.hubReadPack?.(p.slug);
      await activatePackManifest(manifest, p.slug);
    });

    const btnDel = document.createElement("button");
    btnDel.className = "danger";
    btnDel.style.cssText = "padding:6px 9px;font-size:11.5px;";
    btnDel.textContent = "Quitar";
    btnDel.addEventListener("click", async () => {
      await window.controlAPI?.hubRemovePack?.(p.slug);
      await refreshHubInstalled();
    });

    actions.appendChild(btnUse);
    actions.appendChild(btnDel);
    card.appendChild(top);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(actions);
    listEl.appendChild(card);
  }
}

async function refreshHubCatalog() {
  const grid = document.getElementById("hubCatalogGrid");
  const srcBadge = document.getElementById("hubCatalogSourceBadge");
  if (!grid) return;

  const filters = {
    q: (document.getElementById("hubSearchInput")?.value || "").trim(),
    mod_type: document.getElementById("hubTypeFilter")?.value || "",
  };
  const res = await window.controlAPI?.hubBrowse?.(filters);
  if (!res?.ok) {
    grid.textContent = "No se pudo consultar el catálogo.";
    return;
  }

  if (srcBadge) {
    srcBadge.textContent =
      res.source === "live"
        ? `Catálogo en vivo (${res.items.length})`
        : `Packs de inicio locales (${res.items.length})`;
  }

  grid.textContent = "";
  if (!res.items || res.items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "Sin coincidencias para esa búsqueda.";
    grid.appendChild(empty);
    return;
  }

  for (const item of res.items) {
    const card = document.createElement("div");
    card.className = "hub-card";

    const top = document.createElement("div");
    top.className = "hub-badges";
    const tPill = document.createElement("span");
    tPill.className = "hub-pill";
    tPill.textContent = HUB_TYPE_LABELS[item.mod_type] || item.mod_type;
    const rPill = document.createElement("span");
    rPill.className = "hub-pill muted";
    rPill.textContent = item.content_rating || "SFW";
    top.appendChild(tPill);
    top.appendChild(rPill);

    const title = document.createElement("div");
    title.style.cssText = "font-size:13px;font-weight:700;";
    title.textContent = item.title;

    const desc = document.createElement("div");
    desc.className = "hint";
    desc.textContent = item.summary || "";

    const btnInstall = document.createElement("button");
    btnInstall.className = "secondary";
    btnInstall.style.cssText = "width:100%;padding:6px 10px;font-size:11.5px;margin-top:4px;";
    btnInstall.textContent = "Instalar y Activar";
    btnInstall.addEventListener("click", async () => {
      btnInstall.disabled = true;
      btnInstall.textContent = "Instalando...";
      const inst = await window.controlAPI?.hubInstall?.(item.slug || item.id);
      btnInstall.disabled = false;
      if (inst?.ok) {
        btnInstall.textContent = "¡Activado!";
        await refreshHubInstalled();
        await activatePackManifest(inst.manifest, item.slug);
      } else {
        btnInstall.textContent = "Instalar y Activar";
        appendLog(`Hub: ${inst?.error || "no se pudo instalar"}`);
      }
    });

    card.appendChild(top);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(btnInstall);
    grid.appendChild(card);
  }
}

document.getElementById("btnHubLogin")?.addEventListener("click", async () => {
  const btn = document.getElementById("btnHubLogin");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Esperando navegador...";
  }
  const res = await window.controlAPI?.hubLogin?.();
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Conectar cuenta";
  }
  if (res?.ok) {
    appendLog(`Sesión Sora Hub iniciada como @${res.user?.username || "usuario"}.`);
    await refreshHubStatus();
    await window.controlAPI?.hubSync?.();
    await refreshHubInstalled();
  } else {
    appendLog(`OAuth Sora Hub: ${res?.error || "cancelado"}`);
  }
});

document.getElementById("btnHubLogout")?.addEventListener("click", async () => {
  await window.controlAPI?.hubLogout?.();
  await refreshHubStatus();
  appendLog("Sesión de Sora Hub cerrada.");
});

document.getElementById("btnHubSync")?.addEventListener("click", async () => {
  const res = await window.controlAPI?.hubSync?.();
  if (res?.ok) {
    appendLog(`Biblioteca sincronizada: ${res.installed?.length || 0} nuevos, ${res.removed?.length || 0} removidos.`);
    await refreshHubStatus();
    await refreshHubInstalled();
  } else {
    appendLog(`Error sincronizando Sora Hub: ${res?.error || "desconocido"}`);
  }
});

document.getElementById("btnHubOpenWeb")?.addEventListener("click", () => {
  window.controlAPI?.hubOpenWeb?.("/mods");
});

document.getElementById("btnHubImportLocal")?.addEventListener("click", async () => {
  const res = await window.controlAPI?.hubImportPack?.();
  if (res?.ok) {
    await refreshHubInstalled();
    await activatePackManifest(res.manifest, res.pack?.slug);
  } else if (res && !res.canceled) {
    appendLog(`Error importando pack: ${res.error}`);
  }
});

document.getElementById("btnHubExportPersonality")?.addEventListener("click", async () => {
  const name = document.getElementById("persNameInput")?.value || "Sora";
  const res = await window.controlAPI?.hubExportPersonality?.(`${name} Pack`);
  if (res?.ok) {
    appendLog(`Pack Sora exportado en: ${res.path} (listo para subir a Sora Hub).`);
  }
});

document.getElementById("btnSaveHubUrls")?.addEventListener("click", async () => {
  const apiUrl = (document.getElementById("cfgHubApiUrl")?.value || "http://127.0.0.1:8787").trim();
  const webUrl = (document.getElementById("cfgHubWebUrl")?.value || "http://localhost:4321").trim();
  await window.controlAPI?.saveAppSettings?.({ hub: { api_base_url: apiUrl, web_base_url: webUrl } });
  await refreshHubStatus();
  await refreshHubCatalog();
  appendLog(`URLs de Sora Hub guardadas (${apiUrl}).`);
});

document.getElementById("btnHubRefreshCatalog")?.addEventListener("click", () => refreshHubCatalog());
document.getElementById("hubTypeFilter")?.addEventListener("change", () => refreshHubCatalog());
document.getElementById("hubSearchInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") refreshHubCatalog();
});

window.controlAPI?.onHubDeepLink?.(async (payload) => {
  if (payload?.modId) {
    switchTab("tab-hub");
    appendLog(`Enlace sora:// recibido para mod_id=${payload.modId}`);
    const inst = await window.controlAPI?.hubInstall?.(payload.modId);
    if (inst?.ok) {
      await refreshHubInstalled();
      await activatePackManifest(inst.manifest, inst.pack?.slug);
    }
  }
});

// ==================== AUTENTICACIÓN + ARRANQUE AUTOMÁTICO ANIMADO ====================
let currentAuthMode = "login";
let panelDataHydrated = false;
let petVisibleFlag = true;
let bootDismissTimer = null;
let pendingUpdateUrl = "";
let pendingUpdateHold = false;
let pendingSoraBootId = "";
let pendingBirthPayload = null;

function showAuthError(msg) {
  const el = document.getElementById("authErrorBanner");
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.classList.add("show");
  } else {
    el.textContent = "";
    el.classList.remove("show");
  }
}

function setAuthMode(mode) {
  currentAuthMode = mode === "register" ? "register" : "login";
  document.getElementById("authModeLogin")?.classList.toggle("active", currentAuthMode === "login");
  document.getElementById("authModeRegister")?.classList.toggle("active", currentAuthMode === "register");

  const displayGroup = document.getElementById("authDisplayNameGroup");
  if (displayGroup) {
    displayGroup.style.display = currentAuthMode === "register" ? "flex" : "none";
  }

  const submitBtn = document.getElementById("btnAuthSubmit");
  if (submitBtn) {
    submitBtn.textContent =
      currentAuthMode === "register" ? "Crear cuenta e iniciar a Sora" : "Entrar e iniciar a Sora";
  }

  const passInput = document.getElementById("authPasswordInput");
  if (passInput) {
    passInput.autocomplete = currentAuthMode === "register" ? "new-password" : "current-password";
  }
  showAuthError("");
}

function applySessionUi(snapshot) {
  const session = snapshot?.session || null;
  const profiles = Array.isArray(snapshot?.profiles) ? snapshot.profiles : [];

  const nameEl = document.getElementById("sessionUserName");
  const subEl = document.getElementById("sessionUserSub");
  const avatarEl = document.getElementById("sessionUserAvatar");
  const greetingEl = document.getElementById("bootGreetingText");

  if (session) {
    if (nameEl) nameEl.textContent = session.displayName || session.username || "Usuario";
    if (subEl) subEl.textContent = session.provider === "sora-hub" ? "Cuenta Sora Hub" : "Sesión local";
    if (avatarEl) avatarEl.textContent = session.avatarInitials || "S";
    if (greetingEl) greetingEl.textContent = `Hola, ${session.displayName || session.username} — despertando a Sora...`;
  }

  const profilesHost = document.getElementById("authSavedProfiles");
  if (profilesHost) {
    profilesHost.innerHTML = "";
    profiles.slice(0, 5).forEach((prof) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "profile-chip";
      chip.innerHTML = `<span class="profile-chip-avatar"></span><span></span>`;
      chip.querySelector(".profile-chip-avatar").textContent = prof.avatarInitials || "S";
      chip.querySelector("span:last-child").textContent = prof.displayName || prof.username;
      chip.addEventListener("click", () => {
        setAuthMode("login");
        const userInput = document.getElementById("authUsernameInput");
        if (userInput) userInput.value = prof.username || "";
        document.getElementById("authPasswordInput")?.focus();
      });
      profilesHost.appendChild(chip);
    });
  }
}

function updateBootSplashUI({ stage = "ollama", progress = 8, message = "Preparando a Sora...", isError = false } = {}) {
  const overlay = document.getElementById("bootOverlay");
  const fill = document.getElementById("bootProgressFill");
  const pctEl = document.getElementById("bootProgressPct");
  const stageEl = document.getElementById("bootStageText");
  const errActions = document.getElementById("bootErrorActions");

  const safePct = Math.max(4, Math.min(100, Number(progress) || 8));
  if (fill) fill.style.width = `${safePct}%`;
  if (pctEl) pctEl.textContent = `${Math.round(safePct)}%`;
  if (stageEl && message) stageEl.textContent = message;

  const order = ["server", "ollama", "ws", "tts", "stt", "ready"];
  const normalizedStage = stage === "spawn" ? "ws" : stage;
  const activeIdx = order.indexOf(normalizedStage);
  document.querySelectorAll("#bootStepsList .boot-step").forEach((pill) => {
    const stepKey = pill.getAttribute("data-step");
    const stepIdx = order.indexOf(stepKey);
    pill.classList.remove("active", "done");
    if (normalizedStage === "ready") {
      pill.classList.add("done");
    } else if (activeIdx >= 0 && stepIdx >= 0) {
      if (stepIdx < activeIdx) pill.classList.add("done");
      else if (stepIdx === activeIdx) pill.classList.add("active");
    }
  });

  if (errActions) {
    errActions.classList.toggle("show", Boolean(isError));
  }

  if (normalizedStage === "ready" && !pendingUpdateHold && overlay && !overlay.classList.contains("hidden")) {
    if (bootDismissTimer) clearTimeout(bootDismissTimer);
    bootDismissTimer = setTimeout(async () => {
      overlay.classList.add("hidden");
      petVisibleFlag = true;
      setupDirectWs();
      if (pendingBirthPayload) {
        const bp = pendingBirthPayload;
        pendingBirthPayload = null;
        if (pendingSoraBootId) {
          await activateSoraById(pendingSoraBootId);
          pendingSoraBootId = "";
        }
        await window.controlAPI?.triggerPetBirth?.(bp);
      } else if (pendingSoraBootId) {
        const sid = pendingSoraBootId;
        pendingSoraBootId = "";
        await activateSoraById(sid);
      } else {
        window.controlAPI?.setPetReadyVisible?.(true);
      }
    }, 520);
  }
}

async function hydratePanelDataOnce() {
  if (panelDataHydrated) return;
  panelDataHydrated = true;
  loadSavedStyle();
  await loadSystemSettings();
  await loadPersonalityState();
  refreshAvatarList();
  const savedRvc = document.getElementById("rvcModelSelect")?.dataset?.savedPath || null;
  await refreshHfVoices(null, savedRvc);
  refreshHubStatus();
  refreshHubInstalled();
  refreshHubCatalog();
}

function startLocalEngineAfterVersionCheck() {
  updateBootSplashUI({
    stage: "ollama",
    progress: 12,
    message: "Conectando con Ollama y despertando a Sora...",
    isError: false,
  });
  if (btnStart) btnStart.disabled = true;
  if (statusText) statusText.textContent = "Iniciando...";
  window.controlAPI?.startBackend?.({
    voice: voiceSelect?.value || "es_MX-claude-high|0",
    wakeWordEnabled: wakeWordCheck ? wakeWordCheck.checked : true,
    soraId: pendingSoraBootId || activeSora?.id || "",
  });
}

async function triggerAutoBoot(soraId = "") {
  if (soraId) pendingSoraBootId = soraId;
  if (bootDismissTimer) {
    clearTimeout(bootDismissTimer);
    bootDismissTimer = null;
  }
  pendingUpdateHold = false;
  pendingUpdateUrl = "";

  const overlay = document.getElementById("bootOverlay");
  const serverBadge = document.getElementById("bootServerBadge");
  const updateCard = document.getElementById("bootUpdateCard");
  const updateTitle = document.getElementById("bootUpdateTitle");
  const updateNotes = document.getElementById("bootUpdateNotes");
  const updateSha = document.getElementById("bootUpdateSha");
  const btnSkipUpdate = document.getElementById("btnBootSkipUpdate");
  const btnRetry = document.getElementById("btnBootRetry");

  updateCard?.classList.remove("show");
  overlay?.classList.remove("hidden");
  if (serverBadge) serverBadge.textContent = "Validando conexión con servidor Sora...";
  if (btnRetry) btnRetry.textContent = "Reintentar arranque";

  updateBootSplashUI({
    stage: "server",
    progress: 6,
    message: "Conectando al servidor de Sora y verificando versión...",
    isError: false,
  });

  const versionRes = await window.controlAPI?.checkServerVersion?.();
  if (versionRes?.status === "update_available") {
    pendingUpdateUrl = versionRes.downloadUrl || "";
    pendingUpdateHold = true;

    if (serverBadge) {
      serverBadge.textContent = versionRes.forceUpdate
        ? `Actualización requerida · v${versionRes.latestVersion}`
        : `Nueva versión disponible · v${versionRes.latestVersion}`;
    }
    if (updateTitle) {
      updateTitle.textContent = `Actualización disponible: v${versionRes.currentVersion} → v${versionRes.latestVersion}`;
    }
    if (updateNotes) {
      updateNotes.textContent = versionRes.notes || "Hay una nueva versión disponible en Sora Hub.";
    }
    if (updateSha) {
      if (versionRes.sha256) {
        updateSha.textContent = `SHA-256: ${versionRes.sha256}`;
        updateSha.style.display = "block";
      } else {
        updateSha.textContent = "";
        updateSha.style.display = "none";
      }
    }
    if (btnSkipUpdate) {
      btnSkipUpdate.style.display = versionRes.forceUpdate ? "none" : "";
      btnSkipUpdate.disabled = Boolean(versionRes.forceUpdate);
    }
    if (btnRetry && versionRes.forceUpdate) {
      btnRetry.textContent = "Reintentar comprobación";
    }

    updateCard?.classList.add("show");
    updateBootSplashUI({
      stage: "server",
      progress: 10,
      message: versionRes.forceUpdate
        ? "Se requiere actualizar Sora antes de continuar."
        : "Hay una actualización disponible.",
      isError: Boolean(versionRes.forceUpdate),
    });
    return;
  }

  if (versionRes?.status === "up_to_date") {
    if (serverBadge) serverBadge.textContent = `Al día (v${versionRes.currentVersion})`;
  } else {
    if (serverBadge) serverBadge.textContent = "Sin conexión · Modo local";
  }

  startLocalEngineAfterVersionCheck();
}

async function enterAuthenticatedApp(snapshot) {
  applySessionUi(snapshot);
  document.body.classList.remove("workspace-active");
  const launcherBadge = document.getElementById("launcherUserBadge");
  if (launcherBadge && snapshot?.session) {
    launcherBadge.textContent = snapshot.session.displayName || snapshot.session.username || "Sesión activa";
  }
  sorasLoadedOnce = false;
  renderSorasSelector();
  document.getElementById("soraLauncherOverlay")?.classList.remove("hidden");
  document.getElementById("authGate")?.classList.add("hidden");
  await window.controlAPI?.ensureStandaloneApi?.();
  await initSoraLifecycleUI();
  hydratePanelDataOnce().catch(() => {});
}

document.getElementById("authModeLogin")?.addEventListener("click", () => setAuthMode("login"));
document.getElementById("authModeRegister")?.addEventListener("click", () => setAuthMode("register"));

document.getElementById("authForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthError("");
  const username = document.getElementById("authUsernameInput")?.value?.trim() || "";
  const displayName = document.getElementById("authDisplayNameInput")?.value?.trim() || username;
  const password = document.getElementById("authPasswordInput")?.value || "";
  const remember = Boolean(document.getElementById("authRememberCheck")?.checked);

  const btn = document.getElementById("btnAuthSubmit");
  if (btn) btn.disabled = true;
  try {
    const res =
      currentAuthMode === "register"
        ? await window.controlAPI.authRegister({ username, displayName, password, remember })
        : await window.controlAPI.authLogin({ username, password, remember });

    if (!res?.ok) {
      showAuthError(res?.error || "No se pudo iniciar sesión.");
      return;
    }
    const passEl = document.getElementById("authPasswordInput");
    if (passEl) passEl.value = "";
    await enterAuthenticatedApp(res);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btnAuthHubOAuth")?.addEventListener("click", async () => {
  showAuthError("");
  const btn = document.getElementById("btnAuthHubOAuth");
  const remember = Boolean(document.getElementById("authRememberCheck")?.checked);
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Esperando autorización en navegador...";
  }
  try {
    const res = await window.controlAPI.authLoginWithHub({ remember });
    if (!res?.ok) {
      showAuthError(res?.error || "No se pudo conectar con Sora Hub.");
      return;
    }
    await enterAuthenticatedApp(res);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Continuar con Sora Hub (OAuth)";
    }
  }
});

document.getElementById("btnBootDownloadUpdate")?.addEventListener("click", () => {
  if (pendingUpdateUrl) {
    window.controlAPI?.openExternalUrl?.(pendingUpdateUrl);
  }
});
document.getElementById("btnBootSkipUpdate")?.addEventListener("click", () => {
  pendingUpdateHold = false;
  document.getElementById("bootUpdateCard")?.classList.remove("show");
  startLocalEngineAfterVersionCheck();
});
document.getElementById("btnBootRetry")?.addEventListener("click", () => triggerAutoBoot());
document.getElementById("btnBootSkipOverlay")?.addEventListener("click", () => {
  document.getElementById("bootOverlay")?.classList.add("hidden");
  if (activeSora || pendingSoraBootId) {
    document.body.classList.add("workspace-active");
    petVisibleFlag = true;
    window.controlAPI?.setPetReadyVisible?.(true);
  } else {
    document.body.classList.remove("workspace-active");
    document.getElementById("soraLauncherOverlay")?.classList.remove("hidden");
  }
});

document.getElementById("btnTogglePetWindow")?.addEventListener("click", async () => {
  petVisibleFlag = !petVisibleFlag;
  await window.controlAPI?.setPetReadyVisible?.(petVisibleFlag);
  const btn = document.getElementById("btnTogglePetWindow");
  if (btn) btn.textContent = petVisibleFlag ? "Ocultar" : "Mostrar";
});

document.getElementById("btnAppLogout")?.addEventListener("click", async () => {
  if (bootDismissTimer) {
    clearTimeout(bootDismissTimer);
    bootDismissTimer = null;
  }
  activeSora = null;
  document.body.classList.remove("workspace-active");
  document.getElementById("bootOverlay")?.classList.add("hidden");
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  const snap = await window.controlAPI?.authLogout?.();
  applySessionUi(snap);
  setAuthMode("login");
  document.getElementById("authGate")?.classList.remove("hidden");
});

window.controlAPI?.onBootProgress?.((payload) => {
  updateBootSplashUI(payload);
});

// ==================== CICLO DE VIDA DE SORAS (FLAGS ORDENADOS + REUTILIZACIÓN) ====================
const SORA_FLAGS = {
  sora_sqlite_store: true,
  sora_catalog: true,
  sora_standalone_api: true,
  avatar_importers: true,
  vrm_wizard_preview: true,
  tts_voice_preview: true,
  fish_audio: true,
  evolution_worker: true,
};

const DEFAULT_SORA_CATALOG = {
  archetypes: [
    { id: "tsundere", label: "Tsundere", summary: "Orgullosa y difícil al hablar, pero leal y atenta en el fondo.", sample_phrase: "[annoyed] Tampoco es que te estuviera esperando... ¿qué quieres ahora?" },
    { id: "empalagosa", label: "Empalagosa", summary: "Cariñosa, cercana y llena de entusiasmo por todo lo que haces.", sample_phrase: "[happy] ¡Por fin llegas! Ya quería saber cómo te fue hoy." },
    { id: "burlona", label: "Burlona", summary: "Juega con bromas rápidas, ironía ligera y humor cómplice.", sample_phrase: "[smug] Vaya, otro intento épico... veamos si esta vez sí sale a la primera." },
    { id: "timida", label: "Tímida", summary: "Voz suave, nerviosa ante cumplidos pero muy atenta y dulce.", sample_phrase: "[shy] Ah, hola... si necesitas ayuda con algo, aquí estoy para ti." },
    { id: "fria", label: "Fría", summary: "Seca, analítica y minimalista, pero con lealtad silenciosa.", sample_phrase: "[soft] Ya estoy lista. Dime exactamente qué vamos a resolver." },
    { id: "caotica", label: "Caótica", summary: "Llena de energía impulsiva, ocurrencias rápidas y cero aburrimiento.", sample_phrase: "[happy] ¡Ey! Tengo tres ideas locas y solo una es peligrosa, ¿empezamos?" },
  ],
  modifiers: [
    { id: "celosa", label: "Celosa", summary: "Reacciona si mencionas otras IAs o pasas horas sin hacerle caso." },
    { id: "sarcastica", label: "Sarcástica", summary: "Sube el filo irónico en comentarios cotidianos." },
    { id: "dramatica", label: "Dramática", summary: "Exagera pequeños tropiezos o victorias como escena de anime." },
    { id: "sobreprotectora", label: "Sobreprotectora", summary: "Cuida tus horarios, sueño y pausas con insistencia." },
    { id: "sin_filtro", label: "Sin filtro", summary: "Sin filtro total: groserías, burlas pesadas e insultos consentidos si los pides." },
  ],
  voices: [],
  vrm_models: [],
  fish_api_key_configured: false,
};

let soraCatalog = { ...DEFAULT_SORA_CATALOG };
let sorasList = [];
let sorasLoadedOnce = false;
let activeSora = null;
let wizStep = 1;
let wizState = {
  name: "Sora",
  user_nickname: "tú",
  persona_mode: "cards",
  archetype_card: "tsundere",
  modifier_cards: [],
  custom_persona: null,
  vrm_path: "",
  voice_tab: "local",
  voice_provider: "piper",
  voice_id: "es_MX-claude-high|0",
  fish_voice_id: "",
  fish_api_key: "",
  fish_verified: false,
  fallback_voice_provider: "piper",
  fallback_voice_id: "es_MX-claude-high|0",
};

function playBase64Wav(b64) {
  if (!b64) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const audio = new Audio(`data:audio/wav;base64,${b64}`);
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
      audio.play().catch(() => resolve());
    } catch {
      resolve();
    }
  });
}

function _populateGridHost(emptyEl, gridEl) {
  if (!emptyEl || !gridEl) return;
  gridEl.innerHTML = "";
  if (!sorasLoadedOnce) {
    emptyEl.style.display = "none";
    gridEl.style.display = "flex";
    const loading = document.createElement("div");
    loading.style.cssText = "padding:32px; color:var(--text-muted); font-size:13px; text-align:center; width:100%;";
    loading.textContent = "Cargando tus Soras guardados...";
    gridEl.appendChild(loading);
    return;
  }
  if (!sorasList.length) {
    emptyEl.style.display = "flex";
    gridEl.style.display = "none";
    return;
  }

  emptyEl.style.display = "none";
  gridEl.style.display = "grid";

  sorasList.forEach((s) => {
    const card = document.createElement("div");
    card.className = "sora-card";
    const archLabel = s.core_dna?.archetype_label || s.archetype_card;
    const mods = (s.core_dna?.modifier_labels || s.modifier_cards || []).join(" · ");
    const voiceDesc = s.voice_provider === "fish_audio" ? `Fish (${s.voice_id.slice(0, 8)}...)` : `${s.voice_provider}: ${s.voice_id.split("|")[0]}`;

    const head = document.createElement("div");
    head.style.cssText = "display:flex; justify-content:space-between; align-items:center; gap:8px;";
    const title = document.createElement("strong");
    title.style.fontSize = "15px";
    title.textContent = s.name;
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = archLabel;
    head.append(title, badge);

    const meta = document.createElement("div");
    meta.style.cssText = "font-size:12px; color:var(--text-muted); line-height:1.45;";
    meta.textContent = `${mods ? mods + " · " : ""}${voiceDesc}\nÚltimo uso: ${String(s.last_active_at || "").replace("T", " ")}`;

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex; flex-wrap:wrap; gap:6px; margin-top:auto;";
    const btnWake = document.createElement("button");
    btnWake.type = "button";
    btnWake.className = "btn btn-primary btn-sm";
    btnWake.style.flex = "1";
    btnWake.textContent = activeSora?.id === s.id && isBackendRunning ? "Activa" : "Despertar";
    btnWake.addEventListener("click", () => wakeSoraWithBoot(s));

    const secRow = document.createElement("div");
    secRow.className = "sora-card-secondary";
    secRow.style.cssText = "display:flex; gap:5px; width:100%;";

    const btnCust = document.createElement("button");
    btnCust.type = "button";
    btnCust.className = "btn btn-sm";
    btnCust.style.flex = "1";
    btnCust.textContent = "Editar";
    btnCust.addEventListener("click", () => openCustomizerModal(s.id));

    const btnExp = document.createElement("button");
    btnExp.type = "button";
    btnExp.className = "btn btn-sm";
    btnExp.textContent = "Exportar";
    btnExp.addEventListener("click", () => openExportAuditModal(s.id));

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-danger btn-sm";
    btnDel.textContent = "Eliminar";
    const deleteSoraAction = async () => {
      if (!window.confirm(`¿Eliminar permanentemente a ${s.name}? Se borrarán su modelo copiado, evolución e historial.`)) {
        return;
      }
      const res = await window.controlAPI?.sorasApi?.({ method: "DELETE", path: `/soras/${encodeURIComponent(s.id)}` });
      if (res?.ok) {
        if (activeSora?.id === s.id) {
          activeSora = null;
          renderChatDossier();
        }
        await refreshSorasList();
        showToast?.(`"${s.name}" eliminada.`);
      }
    };
    btnDel.addEventListener("click", deleteSoraAction);

    secRow.append(btnCust, btnExp, btnDel);
    actions.append(btnWake, secRow);
    card.append(head, meta, actions);
    card.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      openContextMenu?.(ev.clientX, ev.clientY, [
        { label: `Despertar a ${s.name}`, onClick: () => wakeSoraWithBoot(s) },
        { label: "Personalizar", onClick: () => openCustomizerModal(s.id) },
        { label: "Exportar...", onClick: () => openExportAuditModal(s.id) },
        { label: "Eliminar", danger: true, onClick: deleteSoraAction },
      ]);
    });
    gridEl.appendChild(card);
  });

  const addCard = document.createElement("button");
  addCard.type = "button";
  addCard.className = "sora-card sora-card-add";
  addCard.innerHTML = `<div style="font-size:24px; font-weight:700; color:var(--primary);">+</div><strong style="font-size:13px;">Nueva Sora</strong>`;
  addCard.addEventListener("click", () => openSoraWizard());
  gridEl.appendChild(addCard);
}

function renderSorasSelector() {
  _populateGridHost(document.getElementById("sorasEmptyState"), document.getElementById("sorasGrid"));
  _populateGridHost(document.getElementById("launcherEmptyHero"), document.getElementById("launcherSorasGrid"));
}

async function wakeSoraWithBoot(sora) {
  if (!sora?.id) return;
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  if (sora.vrm_path) {
    window.controlAPI?.updatePetStyle?.({ vrmPath: sora.vrm_path });
  }
  if (isBackendRunning) {
    await activateSoraById(sora.id);
    window.controlAPI?.setPetReadyVisible?.(true);
    return;
  }
  await triggerAutoBoot(sora.id);
}

function renderChatDossier() {
  const wrap = document.getElementById("chatWithDossier");
  if (!wrap) return;
  if (!activeSora) {
    wrap.classList.remove("has-dossier");
    return;
  }
  wrap.classList.add("has-dossier");

  const nameEl = document.getElementById("dossierSoraName");
  const infoEl = document.getElementById("dossierLockedInfo");
  const axesEl = document.getElementById("dossierAxesList");
  const rulesEl = document.getElementById("dossierRulesList");

  const core = activeSora.core_dna || {};
  const lockBadge = document.getElementById("dossierLockBadge");
  if (lockBadge) {
    lockBadge.textContent = Number(activeSora.locked) === 1 ? "🔒 Sellado" : "✏️ Borrador";
  }
  if (nameEl) nameEl.textContent = activeSora.name;
  if (infoEl) {
    const mods = (core.modifier_labels || []).join(", ") || "Ninguno";
    infoEl.textContent =
      `Arquetipo: ${core.archetype_label || activeSora.archetype_card}\n` +
      `Vínculo: ${core.relationship_role || "Compañera"}\n` +
      `Matices: ${mods}\n` +
      `Apodo: ${activeSora.user_nickname}\n` +
      `Voz: ${activeSora.voice_provider} (${activeSora.voice_id})\n` +
      `Respaldo: ${activeSora.fallback_voice_provider} (${activeSora.fallback_voice_id})\n` +
      `Estado: ${Number(activeSora.locked) === 1 ? "Identidad sellada" : "Borrador editable"}`;
    infoEl.style.whiteSpace = "pre-line";
  }

  const evo = activeSora.evolution || {};
  const axes = evo.axes || core.axes_initial || {};
  if (axesEl) {
    axesEl.innerHTML = "";
    const labels = {
      affection: "Afecto",
      teasing: "Broma",
      sarcasm: "Sarcasmo",
      patience: "Paciencia",
      boldness: "Audacia",
    };
    Object.entries(labels).forEach(([k, label]) => {
      const val = Math.max(0, Math.min(100, Number(axes[k] ?? 50)));
      const row = document.createElement("div");
      row.style.cssText = "display:flex; align-items:center; gap:7px; font-size:11.5px;";
      const lbl = document.createElement("span");
      lbl.style.width = "64px";
      lbl.textContent = label;
      const track = document.createElement("div");
      track.className = "meter-track";
      const fill = document.createElement("div");
      fill.className = "meter-fill";
      fill.style.width = `${val}%`;
      track.appendChild(fill);
      const num = document.createElement("span");
      num.style.width = "26px";
      num.style.textAlign = "right";
      num.textContent = `${val}`;
      row.append(lbl, track, num);
      axesEl.appendChild(row);
    });
  }

  if (rulesEl) {
    rulesEl.innerHTML = "";
    const rules = Array.isArray(evo.learned_rules) ? evo.learned_rules : [];
    if (!rules.length) {
      const empty = document.createElement("div");
      empty.style.cssText = "font-size:11.5px; color:var(--text-muted);";
      empty.textContent = "Aún no ha aprendido reglas nuevas; conversa con ella.";
      rulesEl.appendChild(empty);
    } else {
      rules.forEach((r) => {
        const item = document.createElement("div");
        item.className = "rule-item";
        const txt = document.createElement("span");
        txt.textContent = r.rule;
        const btnX = document.createElement("button");
        btnX.type = "button";
        btnX.className = "btn btn-sm";
        btnX.style.cssText = "padding:2px 6px; font-size:10.5px;";
        btnX.textContent = "X";
        btnX.title = "Olvidar esta regla";
        btnX.addEventListener("click", async () => {
          const res = await window.controlAPI?.sorasApi?.({
            method: "DELETE",
            path: `/soras/${encodeURIComponent(activeSora.id)}/evolution/rules/${encodeURIComponent(r.id)}`,
          });
          if (res?.ok && res.data?.evolution) {
            activeSora.evolution = res.data.evolution;
            renderChatDossier();
          }
        });
        item.append(txt, btnX);
        rulesEl.appendChild(item);
      });
    }
  }
}

function updateActiveSoraEvolutionUI(evo, soraId) {
  if (!activeSora || (soraId && activeSora.id !== soraId)) return;
  activeSora.evolution = evo;
  renderChatDossier();
}

async function activateSoraById(soraId) {
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(soraId)}/activate`,
  });
  if (!res?.ok || !res.data?.sora) return;
  activeSora = res.data.sora;
  sendWsPayload({ accion: "activar_sora", sora_id: activeSora.id });
  document.body.classList.add("workspace-active");
  if (activeSora.vrm_path) {
    window.controlAPI?.updatePetStyle?.({ vrmPath: activeSora.vrm_path });
    window.controlAPI?.setPetReadyVisible?.(true);
  }
  renderSorasSelector();
  renderChatDossier();
  if (chatMessages && Array.isArray(res.data.messages)) {
    chatMessages.innerHTML = "";
    if (!res.data.messages.length) {
      appendChatMessage("sys", `${activeSora.name} ha despertado.`);
    } else {
      res.data.messages.forEach((m) => {
        appendChatMessage(m.role === "user" ? "user" : "sora", m.content);
      });
    }
  }
  switchTab("tab-chat");
}

async function refreshSorasList() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await window.controlAPI?.sorasApi?.({ method: "GET", path: "/soras" });
    if (res?.ok && Array.isArray(res.data?.soras)) {
      sorasList = res.data.soras;
      sorasLoadedOnce = true;
      renderSorasSelector();
      return true;
    }
    if (attempt < 3) {
      await window.controlAPI?.ensureStandaloneApi?.();
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  sorasLoadedOnce = true;
  renderSorasSelector();
  return false;
}

async function loadSoraCatalog() {
  try {
    const res = await window.controlAPI?.sorasApi?.({ method: "GET", path: "/soras/catalog" });
    if (res?.ok && res.data) {
      soraCatalog = {
        archetypes: res.data.archetypes?.length ? res.data.archetypes : DEFAULT_SORA_CATALOG.archetypes,
        modifiers: res.data.modifiers?.length ? res.data.modifiers : DEFAULT_SORA_CATALOG.modifiers,
        voices: Array.isArray(res.data.voices) ? res.data.voices : [],
        vrm_models: Array.isArray(res.data.vrm_models) ? res.data.vrm_models : [],
        fish_api_key_configured: Boolean(res.data.fish_api_key_configured),
      };
      if (res.data.flags?.flags) {
        Object.assign(SORA_FLAGS, res.data.flags.flags);
      }
    }
  } catch (err) {
    SORA_FLAGS.sora_standalone_api = false;
    appendLog(`Catálogo en respaldo local (API no disponible: ${err?.message || "offline"}).`);
  }
  // Reutilizar listAvatars() existente (escanea .vrm, .glb, .fbx, Live2D .model3.json, 2D)
  try {
    const scanned = await window.controlAPI?.listAvatars?.();
    if (Array.isArray(scanned) && scanned.length > 0) {
      const seen = new Set(soraCatalog.vrm_models.map((m) => m.path));
      scanned.forEach((a) => {
        if (a?.path && !seen.has(a.path)) {
          seen.add(a.path);
          soraCatalog.vrm_models.push({ name: a.name || a.path.split(/[\\/]/).pop(), path: a.path });
        }
      });
    }
  } catch {
    SORA_FLAGS.avatar_importers = false;
  }
}

function setWizError(msg) {
  const el = document.getElementById("wizErrorBanner");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", Boolean(msg));
}

function updateWizSamplePreview() {
  const arch = (soraCatalog.archetypes || []).find((a) => a.id === wizState.archetype_card);
  const el = document.getElementById("wizSamplePreview");
  if (el && arch) {
    el.textContent = `Ejemplo (${arch.label}): ${arch.sample_phrase}`;
  }
}

function populateWizardSelects() {
  const vrmSel = document.getElementById("wizVrmSelect");
  if (vrmSel) {
    vrmSel.innerHTML = "";
    const vrms = soraCatalog.vrm_models || [];
    vrms.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.path;
      opt.textContent = m.name;
      vrmSel.appendChild(opt);
    });
    if (!wizState.vrm_path && vrms.length > 0) {
      wizState.vrm_path = vrms[0].path;
    }
    if (wizState.vrm_path) {
      if (![...vrmSel.options].some((o) => o.value === wizState.vrm_path)) {
        const opt = document.createElement("option");
        opt.value = wizState.vrm_path;
        opt.textContent = wizState.vrm_path.split(/[\\/]/).pop();
        vrmSel.appendChild(opt);
      }
      vrmSel.value = wizState.vrm_path;
    }
  }

  const localSel = document.getElementById("wizLocalVoiceSelect");
  const fbSel = document.getElementById("wizFallbackVoiceSelect");
  const localOpts = [];
  (soraCatalog.voices || []).forEach((v) => {
    localOpts.push({ value: `piper::${v.id}|0`, label: `Piper · ${v.name || v.id}` });
  });
  localOpts.push(
    { value: "kokoro::ef_dora", label: "Kokoro · ef_dora (Español femenina)" },
    { value: "kokoro::af_heart", label: "Kokoro · af_heart (Femenina dulce)" }
  );
  if (localSel) {
    localSel.innerHTML = "";
    localOpts.forEach((o) => {
      const el = document.createElement("option");
      el.value = o.value;
      el.textContent = o.label;
      localSel.appendChild(el);
    });
  }
  if (fbSel) {
    fbSel.innerHTML = "";
    localOpts.forEach((o) => {
      const el = document.createElement("option");
      el.value = o.value;
      el.textContent = o.label;
      fbSel.appendChild(el);
    });
  }
}

function syncHybridControlsFromArchetype(archetypeId) {
  const archetypes = soraCatalog.archetypes?.length ? soraCatalog.archetypes : DEFAULT_SORA_CATALOG.archetypes;
  const modifiers = soraCatalog.modifiers?.length ? soraCatalog.modifiers : DEFAULT_SORA_CATALOG.modifiers;
  const arch = archetypes.find((a) => a.id === archetypeId) || archetypes[0];
  if (!arch) return;

  const base = { ...(arch.axes_defaults || { affection: 50, teasing: 50, sarcasm: 50, patience: 50, boldness: 50 }) };
  (wizState.modifier_cards || []).forEach((mid) => {
    const mod = modifiers.find((m) => m.id === mid);
    if (mod?.axis_deltas) {
      Object.entries(mod.axis_deltas).forEach(([k, d]) => {
        if (k in base) base[k] = Math.max(0, Math.min(100, Number(base[k]) + Number(d)));
      });
    }
  });

  const sliderMap = [
    ["wizHybAffection", "wizHybAffectionVal", base.affection],
    ["wizHybTeasing", "wizHybTeasingVal", base.teasing],
    ["wizHybSarcasm", "wizHybSarcasmVal", base.sarcasm],
    ["wizHybPatience", "wizHybPatienceVal", base.patience],
    ["wizHybBoldness", "wizHybBoldnessVal", base.boldness],
  ];
  sliderMap.forEach(([inId, valId, num]) => {
    const el = document.getElementById(inId);
    const out = document.getElementById(valId);
    const v = Math.round(Number(num ?? 50));
    if (el) el.value = String(v);
    if (out) out.textContent = String(v);
  });

  const roleIn = document.getElementById("wizHybRole");
  if (roleIn && (!roleIn.value.trim() || roleIn.dataset.autofilled === "1")) {
    roleIn.value = arch.badge || arch.label;
    roleIn.dataset.autofilled = "1";
  }
  const essIn = document.getElementById("wizBpEssence");
  if (essIn && (!essIn.value.trim() || essIn.dataset.autofilled === "1")) {
    essIn.value = arch.summary || "";
    essIn.dataset.autofilled = "1";
  }
}

function renderWizardCards() {
  const archetypes = soraCatalog.archetypes?.length ? soraCatalog.archetypes : DEFAULT_SORA_CATALOG.archetypes;
  const modifiers = soraCatalog.modifiers?.length ? soraCatalog.modifiers : DEFAULT_SORA_CATALOG.modifiers;
  const archHost = document.getElementById("wizArchetypeGrid");
  const modHost = document.getElementById("wizModifiersGrid");
  if (archHost) {
    archHost.innerHTML = "";
    archetypes.forEach((a) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wiz-card-opt${wizState.archetype_card === a.id ? " active" : ""}`;
      btn.innerHTML = `<strong></strong><span style="font-size:11px; color:var(--text-muted);"></span>`;
      btn.querySelector("strong").textContent = a.label;
      btn.querySelector("span").textContent = a.summary;
      btn.addEventListener("click", () => {
        wizState.archetype_card = a.id;
        renderWizardCards();
        syncHybridControlsFromArchetype(a.id);
        updateWizSamplePreview();
      });
      archHost.appendChild(btn);
    });
  }
  if (modHost) {
    modHost.innerHTML = "";
    modifiers.forEach((m) => {
      const active = wizState.modifier_cards.includes(m.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `wiz-card-opt${active ? " active" : ""}`;
      btn.innerHTML = `<strong></strong><span style="font-size:11px; color:var(--text-muted);"></span>`;
      btn.querySelector("strong").textContent = m.label;
      btn.querySelector("span").textContent = m.summary;
      btn.addEventListener("click", () => {
        if (active) {
          wizState.modifier_cards = wizState.modifier_cards.filter((x) => x !== m.id);
        } else if (wizState.modifier_cards.length < 2) {
          wizState.modifier_cards = [...wizState.modifier_cards, m.id];
        } else {
          setWizError("Máximo 2 Cards de Matiz combinables.");
          return;
        }
        setWizError("");
        renderWizardCards();
        syncHybridControlsFromArchetype(wizState.archetype_card);
      });
      modHost.appendChild(btn);
    });
  }
  updateWizSamplePreview();
}

async function previewWizardModel(filePath) {
  const noteEl = document.getElementById("wizModelPreviewNote");
  if (!filePath) {
    if (noteEl) noteEl.textContent = "Selecciona o importa un modelo.";
    return;
  }
  const base = filePath.split(/[\\/]/).pop();
  if (!SORA_FLAGS.vrm_wizard_preview || !window.soraVrmPreview?.loadModel) {
    if (noteEl) noteEl.textContent = `Modelo seleccionado: ${base}`;
    return;
  }
  if (noteEl) noteEl.textContent = `Cargando vista previa: ${base}...`;
  try {
    const res = await window.soraVrmPreview.loadModel(filePath);
    if (res?.cancelled) return;
    if (res?.ok) {
      if (noteEl) noteEl.textContent = `Vista previa ${res.kind || ""} activa: ${base}`;
    } else {
      if (noteEl) noteEl.textContent = `Modelo ${base} listo (${res?.error || "sin vista previa aquí, se abrirá al dar vida"}).`;
    }
  } catch (err) {
    SORA_FLAGS.vrm_wizard_preview = false;
    if (noteEl) noteEl.textContent = `Vista previa desactivada (${err?.message || "WebGL"}); ${base} listo.`;
  }
}

function collectCustomPersonaFromForm() {
  return {
    role_label: (document.getElementById("wizCustomRole")?.value || "").trim() || "Personalizada",
    speaking_style: (document.getElementById("wizCustomStyle")?.value || "").trim(),
    edginess: document.getElementById("wizCustomEdginess")?.value || "spicy",
    energy: document.getElementById("wizCustomEnergy")?.value || "balanced",
    axes: {
      affection: Number(document.getElementById("wizCustomAffection")?.value ?? 60),
      teasing: Number(document.getElementById("wizCustomTeasing")?.value ?? 50),
      sarcasm: Number(document.getElementById("wizCustomSarcasm")?.value ?? 50),
      patience: Number(document.getElementById("wizCustomPatience")?.value ?? 50),
      boldness: Number(document.getElementById("wizCustomBoldness")?.value ?? 65),
    },
    backstory: (document.getElementById("wizCustomBackstory")?.value || "").trim(),
    catchphrases: (document.getElementById("wizCustomCatchphrases")?.value || "").trim(),
    do_rules: (document.getElementById("wizCustomDoRules")?.value || "").trim(),
    dont_rules: (document.getElementById("wizCustomDontRules")?.value || "").trim(),
    example_user: (document.getElementById("wizCustomExUser")?.value || "").trim(),
    example_assistant: (document.getElementById("wizCustomExBot")?.value || "").trim(),
  };
}

function collectHybridPersonaPayload() {
  const exU = (document.getElementById("wizBpExUser")?.value || "").trim();
  const exB = (document.getElementById("wizBpExBot")?.value || "").trim();
  const fewShot = exU && exB ? [{ role: "user", content: exU }, { role: "assistant", content: exB.startsWith("[") ? exB : `[smug] ${exB}` }] : undefined;

  const trigMap = {};
  [
    ["[happy]", "wizBpTrigHappy"],
    ["[annoyed]", "wizBpTrigAnnoyed"],
    ["[shy]", "wizBpTrigShy"],
    ["[smug]", "wizBpTrigSmug"],
    ["[soft]", "wizBpTrigSoft"],
  ].forEach(([tag, id]) => {
    const val = (document.getElementById(id)?.value || "").trim();
    if (val) trigMap[tag] = val;
  });

  const catchRaw = (document.getElementById("wizBpCatchphrases")?.value || "").trim();
  return {
    relationship_role: (document.getElementById("wizHybRole")?.value || "").trim(),
    shared_lore: (document.getElementById("wizHybLore")?.value || "").trim(),
    response_length: document.getElementById("wizHybRespLen")?.value || "concise",
    axes: {
      affection: Number(document.getElementById("wizHybAffection")?.value ?? 50),
      teasing: Number(document.getElementById("wizHybTeasing")?.value ?? 50),
      sarcasm: Number(document.getElementById("wizHybSarcasm")?.value ?? 50),
      patience: Number(document.getElementById("wizHybPatience")?.value ?? 50),
      boldness: Number(document.getElementById("wizHybBoldness")?.value ?? 50),
    },
    character_blueprint: {
      essence: (document.getElementById("wizBpEssence")?.value || "").trim(),
      speech_quirks: {
        catchphrases: catchRaw ? catchRaw.split(",").map((s) => s.trim()).filter(Boolean) : [],
        allow_roleplay_actions: Boolean(document.getElementById("wizBpAllowRoleplay")?.checked),
      },
      emotion_triggers: trigMap,
      ...(fewShot ? { base_few_shot: fewShot } : {}),
    },
  };
}

function setWizardPersonaMode(mode) {
  wizState.persona_mode = mode === "custom" ? "custom" : "cards";
  document.getElementById("wizPersTabCards")?.classList.toggle("active", wizState.persona_mode === "cards");
  document.getElementById("wizPersTabCustom")?.classList.toggle("active", wizState.persona_mode === "custom");
  const cardsBox = document.getElementById("wizPersBoxCards");
  const customBox = document.getElementById("wizPersBoxCustom");
  if (cardsBox) cardsBox.style.display = wizState.persona_mode === "cards" ? "flex" : "none";
  if (customBox) customBox.style.display = wizState.persona_mode === "custom" ? "flex" : "none";
}

document.getElementById("wizPersTabCards")?.addEventListener("click", () => setWizardPersonaMode("cards"));
document.getElementById("wizPersTabCustom")?.addEventListener("click", () => setWizardPersonaMode("custom"));
[
  ["wizCustomAffection", "wizCustomAffectionVal"],
  ["wizCustomTeasing", "wizCustomTeasingVal"],
  ["wizCustomSarcasm", "wizCustomSarcasmVal"],
  ["wizCustomPatience", "wizCustomPatienceVal"],
  ["wizCustomBoldness", "wizCustomBoldnessVal"],
  ["wizHybAffection", "wizHybAffectionVal"],
  ["wizHybTeasing", "wizHybTeasingVal"],
  ["wizHybSarcasm", "wizHybSarcasmVal"],
  ["wizHybPatience", "wizHybPatienceVal"],
  ["wizHybBoldness", "wizHybBoldnessVal"],
  ["custAxAffection", "custAxAffectionVal"],
  ["custAxTeasing", "custAxTeasingVal"],
  ["custAxSarcasm", "custAxSarcasmVal"],
  ["custAxPatience", "custAxPatienceVal"],
  ["custAxBoldness", "custAxBoldnessVal"],
].forEach(([inId, outId]) => {
  document.getElementById(inId)?.addEventListener("input", (e) => {
    const out = document.getElementById(outId);
    if (out) out.textContent = e.target.value;
  });
});
["wizHybRole", "wizBpEssence"].forEach((id) => {
  document.getElementById(id)?.addEventListener("input", (e) => {
    e.target.dataset.autofilled = "0";
  });
});

function showWizardStep(step) {
  wizStep = Math.max(1, Math.min(4, step));
  setWizError("");
  for (let i = 1; i <= 4; i++) {
    const pane = document.getElementById(`wizPane${i}`);
    if (pane) pane.style.display = i === wizStep ? "flex" : "none";
  }
  document.querySelectorAll(".wiz-step-pill").forEach((pill) => {
    const num = Number(pill.getAttribute("data-wiz-step"));
    pill.classList.toggle("active", num === wizStep);
    pill.classList.toggle("done", num < wizStep);
  });
  const btnPrev = document.getElementById("btnWizPrev");
  const btnNext = document.getElementById("btnWizNext");
  if (btnPrev) btnPrev.style.visibility = wizStep === 1 ? "hidden" : "visible";
  if (btnNext) btnNext.style.display = wizStep === 4 ? "none" : "";

  if (wizStep === 2 && wizState.vrm_path) {
    previewWizardModel(wizState.vrm_path);
  }
  if (wizStep === 4) {
    const box = document.getElementById("wizSummaryBox");
    if (box) {
      const arch = (soraCatalog.archetypes || []).find((a) => a.id === wizState.archetype_card);
      const isCustom = wizState.persona_mode === "custom";
      const cp = isCustom ? collectCustomPersonaFromForm() : null;
      const archSummary = isCustom
        ? `Personalizada (${cp.role_label} · ${cp.edginess})`
        : (arch?.label || wizState.archetype_card);
      const voiceLabel =
        wizState.voice_tab === "fish"
          ? `Fish Audio (${wizState.fish_voice_id})`
          : `${wizState.voice_provider} (${wizState.voice_id})`;
      box.textContent =
        `Nombre: ${wizState.name}\n` +
        `Apodo usuario: ${wizState.user_nickname}\n` +
        `Personalidad: ${archSummary}\n` +
        `Matices: ${isCustom ? "Configurados en formulario" : (wizState.modifier_cards.join(", ") || "Ninguno")}\n` +
        `Modelo: ${wizState.vrm_path.split(/[\\/]/).pop()}\n` +
        `Voz principal: ${voiceLabel}\n` +
        `Respaldo offline: ${wizState.fallback_voice_provider} (${wizState.fallback_voice_id})`;
      box.style.whiteSpace = "pre-line";
      box.style.fontSize = "12.5px";
      box.style.lineHeight = "1.6";
    }
  }
}

async function openSoraWizard() {
  await loadSoraCatalog();
  const cfg = await window.controlAPI?.getRuntimeConfig?.();
  wizState = {
    name: "Sora",
    user_nickname: "tú",
    persona_mode: "cards",
    archetype_card: (soraCatalog.archetypes?.[0]?.id) || "tsundere",
    modifier_cards: [],
    custom_persona: null,
    vrm_path: soraCatalog.vrm_models?.[0]?.path || "",
    voice_tab: "local",
    voice_provider: "piper",
    voice_id: "es_MX-claude-high|0",
    fish_voice_id: "",
    fish_api_key: cfg?.tts?.fish_api_key || "",
    fish_verified: false,
    fallback_voice_provider: "piper",
    fallback_voice_id: "es_MX-claude-high|0",
  };
  const keyIn = document.getElementById("wizFishKeyInput");
  if (keyIn) keyIn.value = wizState.fish_api_key;
  const nameIn = document.getElementById("wizNameInput");
  if (nameIn) nameIn.value = wizState.name;
  const nickIn = document.getElementById("wizNicknameInput");
  if (nickIn) nickIn.value = wizState.user_nickname;

  const sealChk = document.getElementById("chkSealImmediately");
  if (sealChk) sealChk.checked = false;
  const hybRoleIn = document.getElementById("wizHybRole");
  if (hybRoleIn) {
    hybRoleIn.value = "";
    hybRoleIn.dataset.autofilled = "1";
  }
  const bpEssIn = document.getElementById("wizBpEssence");
  if (bpEssIn) {
    bpEssIn.value = "";
    bpEssIn.dataset.autofilled = "1";
  }

  renderWizardCards();
  setWizardPersonaMode("cards");
  syncHybridControlsFromArchetype(wizState.archetype_card);
  populateWizardSelects();
  showWizardStep(1);
  document.getElementById("soraWizardOverlay")?.classList.remove("hidden");
}

function parseCompoundVoice(raw) {
  const [prov, ...rest] = String(raw || "piper::es_MX-claude-high|0").split("::");
  return { provider: prov || "piper", voice_id: rest.join("::") || "es_MX-claude-high|0" };
}

async function runWizardVoicePreview(isFish) {
  const fb = document.getElementById("wizVoiceFeedback");
  const fishStatus = document.getElementById("wizFishTestStatus");
  const body = {
    archetype_card: wizState.archetype_card,
    voice_provider: isFish ? "fish_audio" : wizState.voice_provider,
    voice_id: isFish ? wizState.fish_voice_id : wizState.voice_id,
    fish_api_key: isFish ? wizState.fish_api_key : "",
  };
  if (fb) fb.textContent = "Sintetizando muestra de voz...";
  const res = await window.controlAPI?.sorasApi?.({ method: "POST", path: "/soras/preview-voice", body });
  if (!res?.ok || !res.data?.audio_base64) {
    const err = res?.error || "No se pudo probar la voz.";
    if (fb) fb.textContent = `Error: ${err}`;
    if (isFish) {
      wizState.fish_verified = false;
      if (fishStatus) fishStatus.textContent = "Falló: revisa Reference ID y API Key";
    }
    return false;
  }
  if (isFish) {
    wizState.fish_verified = true;
    if (fishStatus) fishStatus.textContent = "Conexión Fish Audio verificada";
    await window.controlAPI?.saveAppSettings?.({ tts: { fish_api_key: wizState.fish_api_key } });
  }
  if (fb) fb.textContent = `Reproduciendo: "${res.data.text}"`;
  await playBase64Wav(res.data.audio_base64);
  return true;
}

document.getElementById("btnOpenSoraWizard")?.addEventListener("click", () => openSoraWizard());
document.getElementById("btnCreateFirstSora")?.addEventListener("click", () => openSoraWizard());
document.getElementById("btnCloseSoraWizard")?.addEventListener("click", () => {
  window.soraVrmPreview?.clear?.();
  document.getElementById("soraWizardOverlay")?.classList.add("hidden");
  if (!activeSora && !document.body.classList.contains("workspace-active")) {
    document.getElementById("soraLauncherOverlay")?.classList.remove("hidden");
  }
});

document.getElementById("wizVrmSelect")?.addEventListener("change", (e) => {
  wizState.vrm_path = e.target.value;
  previewWizardModel(wizState.vrm_path);
});

async function handleWizardAvatarImport(mode) {
  if (!SORA_FLAGS.avatar_importers) {
    return setWizError("Importadores desactivados por flag.");
  }
  try {
    const res = await window.controlAPI?.importAvatarSource?.(mode);
    if (res?.ok && res.path) {
      wizState.vrm_path = res.path;
      await loadSoraCatalog();
      populateWizardSelects();
      previewWizardModel(wizState.vrm_path);
    } else if (res && !res.canceled) {
      setWizError(res.error || "No se pudo importar el paquete de avatar.");
    }
  } catch (err) {
    setWizError(err?.message || "Error importando avatar.");
  }
}

document.getElementById("btnWizImportFolder")?.addEventListener("click", () => handleWizardAvatarImport("folder"));
document.getElementById("btnWizImportZip")?.addEventListener("click", () => handleWizardAvatarImport("zip"));
document.getElementById("btnWizImportUnity")?.addEventListener("click", () => handleWizardAvatarImport("unitypackage"));

document.getElementById("btnWizPickVrm")?.addEventListener("click", async () => {
  const chosen = await window.controlAPI?.pickVrmModel?.();
  if (chosen) {
    wizState.vrm_path = chosen;
    await loadSoraCatalog();
    populateWizardSelects();
    previewWizardModel(wizState.vrm_path);
  }
});

document.querySelectorAll(".wiz-expr-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    window.soraVrmPreview?.triggerExpression?.(btn.getAttribute("data-expr"));
  });
});

document.getElementById("wizVoiceTabLocal")?.addEventListener("click", () => {
  wizState.voice_tab = "local";
  document.getElementById("wizVoiceTabLocal")?.classList.add("active");
  document.getElementById("wizVoiceTabFish")?.classList.remove("active");
  document.getElementById("wizVoiceBoxLocal").style.display = "flex";
  document.getElementById("wizVoiceBoxFish").style.display = "none";
});

document.getElementById("wizVoiceTabFish")?.addEventListener("click", () => {
  wizState.voice_tab = "fish";
  document.getElementById("wizVoiceTabFish")?.classList.add("active");
  document.getElementById("wizVoiceTabLocal")?.classList.remove("active");
  document.getElementById("wizVoiceBoxFish").style.display = "flex";
  document.getElementById("wizVoiceBoxLocal").style.display = "none";
});

document.getElementById("wizLocalVoiceSelect")?.addEventListener("change", (e) => {
  const parsed = parseCompoundVoice(e.target.value);
  wizState.voice_provider = parsed.provider;
  wizState.voice_id = parsed.voice_id;
});

document.getElementById("wizFallbackVoiceSelect")?.addEventListener("change", (e) => {
  const parsed = parseCompoundVoice(e.target.value);
  wizState.fallback_voice_provider = parsed.provider;
  wizState.fallback_voice_id = parsed.voice_id;
});

document.getElementById("wizFishRefInput")?.addEventListener("input", (e) => {
  wizState.fish_voice_id = e.target.value.trim();
  wizState.fish_verified = false;
});

document.getElementById("wizFishKeyInput")?.addEventListener("input", (e) => {
  wizState.fish_api_key = e.target.value.trim();
  wizState.fish_verified = false;
});

document.getElementById("btnWizOpenFishDocs")?.addEventListener("click", () => {
  window.controlAPI?.openExternalUrl?.("https://fish.audio");
});

document.getElementById("btnWizTestLocalVoice")?.addEventListener("click", () => {
  const sel = document.getElementById("wizLocalVoiceSelect");
  if (sel) {
    const parsed = parseCompoundVoice(sel.value);
    wizState.voice_provider = parsed.provider;
    wizState.voice_id = parsed.voice_id;
  }
  runWizardVoicePreview(false);
});

document.getElementById("btnWizTestFishVoice")?.addEventListener("click", () => {
  wizState.fish_voice_id = (document.getElementById("wizFishRefInput")?.value || "").trim();
  wizState.fish_api_key = (document.getElementById("wizFishKeyInput")?.value || "").trim();
  runWizardVoicePreview(true);
});

document.getElementById("btnWizPrev")?.addEventListener("click", () => showWizardStep(wizStep - 1));
document.getElementById("btnWizNext")?.addEventListener("click", () => {
  if (wizStep === 1) {
    wizState.name = (document.getElementById("wizNameInput")?.value || "").trim();
    wizState.user_nickname = (document.getElementById("wizNicknameInput")?.value || "").trim() || "tú";
    if (!wizState.name) return setWizError("Escribe un nombre para tu Sora.");
  } else if (wizStep === 2) {
    if (!wizState.vrm_path) return setWizError("Selecciona un modelo .vrm válido.");
  } else if (wizStep === 3) {
    if (wizState.voice_tab === "fish" && !wizState.fish_verified) {
      return setWizError("Debes probar la voz de Fish Audio con éxito antes de avanzar.");
    }
    const fbSel = document.getElementById("wizFallbackVoiceSelect");
    if (fbSel) {
      const fb = parseCompoundVoice(fbSel.value);
      wizState.fallback_voice_provider = fb.provider;
      wizState.fallback_voice_id = fb.voice_id;
    }
  }
  showWizardStep(wizStep + 1);
});

document.getElementById("btnWizFullPreview")?.addEventListener("click", () => {
  window.soraVrmPreview?.triggerExpression?.("saludo");
  runWizardVoicePreview(wizState.voice_tab === "fish");
});

document.getElementById("btnWizSealSora")?.addEventListener("click", () => {
  document.getElementById("soraSealConfirmModal")?.classList.remove("hidden");
});
document.getElementById("btnSealReview")?.addEventListener("click", () => {
  document.getElementById("soraSealConfirmModal")?.classList.add("hidden");
});

document.getElementById("btnLauncherCreateFirst")?.addEventListener("click", () => openSoraWizard());
document.getElementById("btnLauncherLogout")?.addEventListener("click", () => {
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  document.getElementById("btnAppLogout")?.click();
});
document.getElementById("btnSwitchSoraFromChat")?.addEventListener("click", async () => {
  activeSora = null;
  document.body.classList.remove("workspace-active");
  renderChatDossier();
  await window.controlAPI?.switchToSoraLauncher?.();
  await refreshSorasList();
  document.getElementById("soraLauncherOverlay")?.classList.remove("hidden");
});

let postBirthSora = null;

document.getElementById("btnWizAutocompletePersona")?.addEventListener("click", async () => {
  const btn = document.getElementById("btnWizAutocompletePersona");
  const idea = (document.getElementById("wizBpAiIdea")?.value || "").trim() || (document.getElementById("wizBpEssence")?.value || "").trim();
  if (!idea) return setWizError("Escribe una idea corta para autocompletar con IA.");
  setWizError("");
  if (btn) btn.disabled = true;
  try {
    const res = await window.controlAPI?.sorasApi?.({
      method: "POST",
      path: "/soras/autocomplete-persona",
      body: {
        description: idea,
        archetype_card: wizState.archetype_card,
        name: document.getElementById("wizNameInput")?.value || "Sora",
        user_nickname: document.getElementById("wizNicknameInput")?.value || "tú",
      },
    });
    const bp = res?.data?.blueprint;
    if (bp) {
      if (document.getElementById("wizHybRole")) document.getElementById("wizHybRole").value = bp.relationship_role || "";
      if (document.getElementById("wizHybLore")) document.getElementById("wizHybLore").value = bp.shared_lore || "";
      if (document.getElementById("wizBpEssence")) {
        document.getElementById("wizBpEssence").value = bp.essence || "";
        document.getElementById("wizBpEssence").dataset.autofilled = "0";
      }
      if (document.getElementById("wizBpCatchphrases")) {
        document.getElementById("wizBpCatchphrases").value = (bp.speech_quirks?.catchphrases || []).join(", ");
      }
      const tr = bp.emotion_triggers || {};
      if (document.getElementById("wizBpTrigHappy")) document.getElementById("wizBpTrigHappy").value = tr["[happy]"] || "";
      if (document.getElementById("wizBpTrigAnnoyed")) document.getElementById("wizBpTrigAnnoyed").value = tr["[annoyed]"] || "";
      if (document.getElementById("wizBpTrigShy")) document.getElementById("wizBpTrigShy").value = tr["[shy]"] || "";
      if (document.getElementById("wizBpTrigSmug")) document.getElementById("wizBpTrigSmug").value = tr["[smug]"] || "";
      if (document.getElementById("wizBpTrigSoft")) document.getElementById("wizBpTrigSoft").value = tr["[soft]"] || "";
      const fs = bp.base_few_shot || [];
      if (fs.length >= 2) {
        if (document.getElementById("wizBpExUser")) document.getElementById("wizBpExUser").value = fs[0].content || "";
        if (document.getElementById("wizBpExBot")) document.getElementById("wizBpExBot").value = fs[1].content || "";
      }
      if (bp.axes) {
        [
          ["wizHybAffection", "wizHybAffectionVal", bp.axes.affection],
          ["wizHybTeasing", "wizHybTeasingVal", bp.axes.teasing],
          ["wizHybSarcasm", "wizHybSarcasmVal", bp.axes.sarcasm],
          ["wizHybPatience", "wizHybPatienceVal", bp.axes.patience],
          ["wizHybBoldness", "wizHybBoldnessVal", bp.axes.boldness],
        ].forEach(([inId, outId, val]) => {
          const el = document.getElementById(inId);
          const out = document.getElementById(outId);
          if (el && val !== undefined) el.value = String(val);
          if (out && val !== undefined) out.textContent = String(val);
        });
      }
    }
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btnSealConfirm")?.addEventListener("click", async () => {
  document.getElementById("soraSealConfirmModal")?.classList.add("hidden");
  document.getElementById("soraWizardOverlay")?.classList.add("hidden");
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  const birthOverlay = document.getElementById("soraBirthOverlay");
  const birthTitle = document.getElementById("birthTitle");
  const birthSub = document.getElementById("birthSubtitle");
  const birthGreetBox = document.getElementById("birthGreetingBox");
  const birthActions = document.getElementById("birthActionsRow");
  if (birthTitle) birthTitle.textContent = `Invocando a ${wizState.name}...`;
  if (birthSub) birthSub.textContent = "Creando Core DNA, modelo y preparando su primer saludo...";
  if (birthGreetBox) birthGreetBox.style.display = "none";
  if (birthActions) birthActions.style.display = "none";
  birthOverlay?.classList.remove("hidden");

  const isCustomPersona = wizState.persona_mode === "custom";
  const hyb = isCustomPersona ? null : collectHybridPersonaPayload();
  const payload = {
    name: wizState.name,
    user_nickname: wizState.user_nickname,
    archetype_card: isCustomPersona ? "custom" : wizState.archetype_card,
    modifier_cards: isCustomPersona ? [] : wizState.modifier_cards,
    custom_persona: isCustomPersona ? collectCustomPersonaFromForm() : null,
    response_length: isCustomPersona ? (document.getElementById("wizCustomRespLen")?.value || "concise") : hyb.response_length,
    ...(hyb ? {
      relationship_role: hyb.relationship_role,
      shared_lore: hyb.shared_lore,
      axes: hyb.axes,
      character_blueprint: hyb.character_blueprint,
    } : {}),
    vrm_path: wizState.vrm_path,
    voice_provider: wizState.voice_tab === "fish" ? "fish_audio" : wizState.voice_provider,
    voice_id: wizState.voice_tab === "fish" ? wizState.fish_voice_id : wizState.voice_id,
    fallback_voice_provider: wizState.fallback_voice_provider,
    fallback_voice_id: wizState.fallback_voice_id,
    locked: document.getElementById("chkSealImmediately")?.checked ? 1 : 0,
  };

  const created = await window.controlAPI?.sorasApi?.({ method: "POST", path: "/soras", body: payload });
  if (!created?.ok || !created.data?.sora) {
    birthOverlay?.classList.add("hidden");
    document.getElementById("soraWizardOverlay")?.classList.remove("hidden");
    setWizError(created?.error || "Error creando tu Sora.");
    return;
  }

  const sora = created.data.sora;
  postBirthSora = sora;
  const greetRes = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(sora.id)}/greeting`,
  });

  await refreshSorasList();
  const greetData = greetRes?.data || {};
  const greetText = greetData.text || `¡Hola, ${sora.user_nickname}!`;

  pendingBirthPayload = {
    vrmPath: sora.vrm_path,
    visualState: greetData.visual_state || "saludo",
    texto: greetText,
    audioBase64: greetData.audio_base64 || "",
  };

  if (birthTitle) birthTitle.textContent = `¡${sora.name} ha despertado!`;
  if (birthSub) birthSub.textContent = Number(sora.locked) === 1 ? "Identidad sellada y lista." : "Borrador operable: habla ya o sigue personalizándola.";
  if (birthGreetBox) {
    birthGreetBox.textContent = `${greetData.emotion_tag || "[happy]"} ${greetText}`;
    birthGreetBox.style.display = "block";
  }
  if (birthActions) birthActions.style.display = "flex";
  if (greetData.audio_base64) {
    playBase64Wav(greetData.audio_base64);
  }
});

document.getElementById("btnBirthStartTalking")?.addEventListener("click", async () => {
  const sora = postBirthSora;
  postBirthSora = null;
  document.getElementById("soraBirthOverlay")?.classList.add("hidden");
  if (!sora) return;
  if (isBackendRunning) {
    const bp = pendingBirthPayload;
    pendingBirthPayload = null;
    await activateSoraById(sora.id);
    if (bp) await window.controlAPI?.triggerPetBirth?.(bp);
    return;
  }
  await triggerAutoBoot(sora.id);
});

document.getElementById("btnBirthCustomize")?.addEventListener("click", async () => {
  const sora = postBirthSora;
  document.getElementById("soraBirthOverlay")?.classList.add("hidden");
  if (!sora) return;
  activeSora = sora;
  renderChatDossier();
  await openCustomizerModal(sora.id);
});

// ==================== MENÚ MODULAR: SIGAMOS PERSONALIZANDO ====================
let custTargetSora = null;
let custUserFactsCache = [];

function renderCustUserFacts() {
  const host = document.getElementById("custUserFactsList");
  if (!host) return;
  host.innerHTML = "";
  if (!custUserFactsCache.length) {
    const empty = document.createElement("div");
    empty.style.cssText = "font-size:11.5px; color:var(--text-muted);";
    empty.textContent = "Sin hechos guardados todavía (máx. 15).";
    host.appendChild(empty);
    return;
  }
  custUserFactsCache.forEach((f) => {
    const row = document.createElement("div");
    row.className = "exp-list-row";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.maxLength = 80;
    inp.value = f.fact;
    inp.addEventListener("change", async () => {
      const val = inp.value.trim();
      if (val.length < 3) return;
      const res = await window.controlAPI?.sorasApi?.({
        method: "PUT",
        path: `/user-facts/${f.id}`,
        body: { fact: val },
      });
      if (res?.ok && Array.isArray(res.data?.facts)) {
        custUserFactsCache = res.data.facts;
      }
    });
    const btnX = document.createElement("button");
    btnX.type = "button";
    btnX.className = "btn btn-sm";
    btnX.textContent = "X";
    btnX.addEventListener("click", async () => {
      const removedFact = f.fact;
      const res = await window.controlAPI?.sorasApi?.({
        method: "DELETE",
        path: `/user-facts/${f.id}`,
      });
      if (res?.ok && Array.isArray(res.data?.facts)) {
        custUserFactsCache = res.data.facts;
        renderCustUserFacts();
        showToast?.("Hecho eliminado", {
          actionLabel: "Deshacer",
          onAction: async () => {
            const r = await window.controlAPI?.sorasApi?.({
              method: "POST",
              path: "/user-facts",
              body: { fact: removedFact, source_sora_id: custTargetSora?.id || "" },
            });
            if (r?.ok && Array.isArray(r.data?.facts)) {
              custUserFactsCache = r.data.facts;
              renderCustUserFacts();
            }
          },
        });
      }
    });
    row.append(inp, btnX);
    host.appendChild(row);
  });
}

function populateCustVoiceDropdowns(sora) {
  const localOpts = [];
  (soraCatalog.voices || []).forEach((v) => {
    localOpts.push({ value: `piper::${v.id}|0`, label: `Piper · ${v.name || v.id}` });
  });
  localOpts.push(
    { value: "kokoro::ef_dora", label: "Kokoro · ef_dora (Español femenina)" },
    { value: "kokoro::af_heart", label: "Kokoro · af_heart (Femenina dulce)" }
  );
  ["custVoiceSelect", "custFallbackVoiceSelect"].forEach((id) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = "";
    localOpts.forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      sel.appendChild(opt);
    });
  });

  const vSel = document.getElementById("custVoiceSelect");
  const fishIn = document.getElementById("custFishRefInput");
  if (sora.voice_provider === "fish_audio") {
    if (fishIn) fishIn.value = sora.voice_id || "";
  } else {
    if (fishIn) fishIn.value = "";
    if (vSel) vSel.value = `${sora.voice_provider}::${sora.voice_id}`;
  }
  const fbSel = document.getElementById("custFallbackVoiceSelect");
  if (fbSel) fbSel.value = `${sora.fallback_voice_provider || "piper"}::${sora.fallback_voice_id || "es_MX-claude-high|0"}`;
}

function setCustError(msg) {
  const el = document.getElementById("custErrorBanner");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", Boolean(msg));
}

function applyCustLockState(isLocked) {
  ["custCardPersona", "custCardBond", "custCardVoice"].forEach((id) => {
    const card = document.getElementById(id);
    if (!card) return;
    card.classList.toggle("is-locked", isLocked);
    card.querySelectorAll("input, select, textarea, button").forEach((el) => {
      el.disabled = isLocked;
    });
  });
  const badge = document.getElementById("custLockBadge");
  if (badge) badge.textContent = isLocked ? "🔒 Identidad sellada" : "✏️ Borrador editable";
  const btnSeal = document.getElementById("btnCustSeal");
  if (btnSeal) btnSeal.style.display = isLocked ? "none" : "";
  const btnClone = document.getElementById("btnCustCloneDraft");
  if (btnClone) btnClone.style.display = isLocked ? "" : "none";
}

async function openCustomizerModal(soraId) {
  await loadSoraCatalog();
  const [soraRes, profRes, factsRes] = await Promise.all([
    window.controlAPI?.sorasApi?.({ method: "GET", path: `/soras/${encodeURIComponent(soraId)}` }),
    window.controlAPI?.sorasApi?.({ method: "GET", path: "/user-profile" }),
    window.controlAPI?.sorasApi?.({ method: "GET", path: "/user-facts" }),
  ]);
  const sora = soraRes?.data?.sora;
  if (!sora) return;
  custTargetSora = sora;
  setCustError("");

  const dna = sora.core_dna || {};
  const bp = dna.character_blueprint || {};
  const quirks = bp.speech_quirks || {};
  const trig = bp.emotion_triggers || {};
  const evo = sora.evolution || {};
  const axes = evo.axes || dna.axes_initial || {};
  const prof = profRes?.data?.profile || {};
  custUserFactsCache = factsRes?.data?.facts || [];

  document.getElementById("custTitle").textContent = `Sigamos personalizando · ${sora.name}`;
  document.getElementById("custEssence").value = bp.essence || "";
  document.getElementById("custCatchphrases").value = (quirks.catchphrases || []).join(", ");
  document.getElementById("custAllowRoleplay").checked = Boolean(quirks.allow_roleplay_actions);
  document.getElementById("custTrigHappy").value = trig["[happy]"] || "";
  document.getElementById("custTrigAnnoyed").value = trig["[annoyed]"] || "";
  document.getElementById("custTrigShy").value = trig["[shy]"] || "";
  document.getElementById("custTrigSmug").value = trig["[smug]"] || "";
  document.getElementById("custTrigSoft").value = trig["[soft]"] || "";

  document.getElementById("custNickname").value = sora.user_nickname || "tú";
  document.getElementById("custRelRole").value = dna.relationship_role || "";
  document.getElementById("custSharedLore").value = dna.shared_lore || "";
  document.getElementById("custEdginess").value = dna.edginess || "spicy";
  [
    ["custAxAffection", "custAxAffectionVal", axes.affection ?? 50],
    ["custAxTeasing", "custAxTeasingVal", axes.teasing ?? 50],
    ["custAxSarcasm", "custAxSarcasmVal", axes.sarcasm ?? 50],
    ["custAxPatience", "custAxPatienceVal", axes.patience ?? 50],
    ["custAxBoldness", "custAxBoldnessVal", axes.boldness ?? 50],
  ].forEach(([inId, outId, v]) => {
    const el = document.getElementById(inId);
    const out = document.getElementById(outId);
    if (el) el.value = String(v);
    if (out) out.textContent = String(v);
  });

  document.getElementById("custUserPronouns").value = prof.pronouns || "el";
  document.getElementById("custUserRoutine").value = prof.routine || "";
  document.getElementById("custUserInterests").value = (prof.interests || []).join(", ");
  document.getElementById("custUserAvoid").value = (prof.avoid_topics || []).join(", ");
  renderCustUserFacts();

  document.getElementById("custResponseLength").value = dna.response_length || "concise";
  populateCustVoiceDropdowns(sora);
  applyCustLockState(Number(sora.locked) === 1);
  document.getElementById("soraCustomizerOverlay")?.classList.remove("hidden");
}

document.getElementById("btnCloseCustomizer")?.addEventListener("click", () => {
  document.getElementById("soraCustomizerOverlay")?.classList.add("hidden");
});
document.getElementById("btnDossierCustomize")?.addEventListener("click", () => {
  if (activeSora?.id) openCustomizerModal(activeSora.id);
});
document.getElementById("btnDossierExport")?.addEventListener("click", () => {
  if (activeSora?.id) openExportAuditModal(activeSora.id);
});
document.getElementById("btnCustExport")?.addEventListener("click", () => {
  if (custTargetSora?.id) openExportAuditModal(custTargetSora.id);
});

document.getElementById("btnCustAddFact")?.addEventListener("click", async () => {
  const inp = document.getElementById("custNewFactInput");
  const txt = (inp?.value || "").trim();
  if (txt.length < 3) return setCustError("Escribe un hecho de al menos 3 caracteres.");
  setCustError("");
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/user-facts",
    body: { fact: txt, source_sora_id: custTargetSora?.id || "" },
  });
  if (res?.ok && Array.isArray(res.data?.facts)) {
    custUserFactsCache = res.data.facts;
    if (inp) inp.value = "";
    renderCustUserFacts();
  } else {
    setCustError(res?.error || "No se pudo agregar hecho.");
  }
});

document.getElementById("btnCustAutocomplete")?.addEventListener("click", async () => {
  if (!custTargetSora || Number(custTargetSora.locked) === 1) return;
  const idea = (document.getElementById("custAiIdea")?.value || "").trim() || document.getElementById("custEssence").value.trim();
  if (!idea) return setCustError("Describe una idea corta para autocompletar.");
  setCustError("");
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/soras/autocomplete-persona",
    body: {
      description: idea,
      archetype_card: custTargetSora.archetype_card,
      name: custTargetSora.name,
      user_nickname: document.getElementById("custNickname").value || custTargetSora.user_nickname,
    },
  });
  const bp = res?.data?.blueprint;
  if (bp) {
    document.getElementById("custEssence").value = bp.essence || "";
    document.getElementById("custRelRole").value = bp.relationship_role || "";
    document.getElementById("custSharedLore").value = bp.shared_lore || "";
    document.getElementById("custCatchphrases").value = (bp.speech_quirks?.catchphrases || []).join(", ");
    const tr = bp.emotion_triggers || {};
    document.getElementById("custTrigHappy").value = tr["[happy]"] || "";
    document.getElementById("custTrigAnnoyed").value = tr["[annoyed]"] || "";
    document.getElementById("custTrigShy").value = tr["[shy]"] || "";
    document.getElementById("custTrigSmug").value = tr["[smug]"] || "";
    document.getElementById("custTrigSoft").value = tr["[soft]"] || "";
  }
});

document.getElementById("btnCustTestVoice")?.addEventListener("click", async () => {
  if (!custTargetSora) return;
  const fishRef = (document.getElementById("custFishRefInput")?.value || "").trim();
  const parsed = parseCompoundVoice(document.getElementById("custVoiceSelect")?.value);
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/soras/preview-voice",
    body: {
      archetype_card: custTargetSora.archetype_card,
      voice_provider: fishRef ? "fish_audio" : parsed.provider,
      voice_id: fishRef || parsed.voice_id,
    },
  });
  if (res?.ok && res.data?.audio_base64) {
    await playBase64Wav(res.data.audio_base64);
  } else {
    setCustError(res?.error || "No se pudo probar la voz.");
  }
});

document.getElementById("btnCustSave")?.addEventListener("click", async () => {
  if (!custTargetSora) return;
  setCustError("");
  const profRes = await window.controlAPI?.sorasApi?.({
    method: "PUT",
    path: "/user-profile",
    body: {
      pronouns: document.getElementById("custUserPronouns").value,
      routine: document.getElementById("custUserRoutine").value,
      interests: document.getElementById("custUserInterests").value,
      avoid_topics: document.getElementById("custUserAvoid").value,
    },
  });
  if (!profRes?.ok) {
    return setCustError(profRes?.error || "Error guardando perfil del usuario.");
  }

  if (Number(custTargetSora.locked) === 0) {
    const fishRef = (document.getElementById("custFishRefInput")?.value || "").trim();
    const parsedVoice = parseCompoundVoice(document.getElementById("custVoiceSelect")?.value);
    const parsedFb = parseCompoundVoice(document.getElementById("custFallbackVoiceSelect")?.value);
    const patch = {
      user_nickname: (document.getElementById("custNickname").value || "").trim() || "tú",
      relationship_role: (document.getElementById("custRelRole").value || "").trim(),
      shared_lore: (document.getElementById("custSharedLore").value || "").trim(),
      edginess: document.getElementById("custEdginess").value,
      response_length: document.getElementById("custResponseLength").value,
      axes: {
        affection: Number(document.getElementById("custAxAffection").value),
        teasing: Number(document.getElementById("custAxTeasing").value),
        sarcasm: Number(document.getElementById("custAxSarcasm").value),
        patience: Number(document.getElementById("custAxPatience").value),
        boldness: Number(document.getElementById("custAxBoldness").value),
      },
      character_blueprint: {
        essence: (document.getElementById("custEssence").value || "").trim(),
        speech_quirks: {
          catchphrases: (document.getElementById("custCatchphrases").value || "").split(",").map((s) => s.trim()).filter(Boolean),
          allow_roleplay_actions: Boolean(document.getElementById("custAllowRoleplay").checked),
        },
        emotion_triggers: {
          "[happy]": document.getElementById("custTrigHappy").value.trim(),
          "[annoyed]": document.getElementById("custTrigAnnoyed").value.trim(),
          "[shy]": document.getElementById("custTrigShy").value.trim(),
          "[smug]": document.getElementById("custTrigSmug").value.trim(),
          "[soft]": document.getElementById("custTrigSoft").value.trim(),
        },
      },
      voice_provider: fishRef ? "fish_audio" : parsedVoice.provider,
      voice_id: fishRef || parsedVoice.voice_id,
      fallback_voice_provider: parsedFb.provider,
      fallback_voice_id: parsedFb.voice_id,
    };

    const up = await window.controlAPI?.sorasApi?.({
      method: "PATCH",
      path: `/soras/${encodeURIComponent(custTargetSora.id)}`,
      body: patch,
    });
    if (!up?.ok || !up.data?.sora) {
      return setCustError(up?.error || "Error guardando cambios del Sora.");
    }
    custTargetSora = up.data.sora;
    if (activeSora?.id === custTargetSora.id) {
      activeSora = custTargetSora;
      renderChatDossier();
      if (isBackendRunning) {
        await window.controlAPI?.sorasApi?.({ method: "POST", path: `/soras/${encodeURIComponent(custTargetSora.id)}/activate` });
        sendWsPayload({ accion: "activar_sora", sora_id: custTargetSora.id });
      }
    }
    await refreshSorasList();
  }
  document.getElementById("soraCustomizerOverlay")?.classList.add("hidden");
});

document.getElementById("btnCustSeal")?.addEventListener("click", async () => {
  if (!custTargetSora) return;
  if (!window.confirm(`¿Sellar definitivamente a ${custTargetSora.name}? Su personalidad base, modelo y voz ya no podrán editarse.`)) {
    return;
  }
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(custTargetSora.id)}/seal`,
  });
  if (res?.ok && res.data?.sora) {
    custTargetSora = res.data.sora;
    if (activeSora?.id === custTargetSora.id) {
      activeSora = custTargetSora;
      renderChatDossier();
    }
    applyCustLockState(true);
    await refreshSorasList();
  } else {
    setCustError(res?.error || "No se pudo sellar.");
  }
});

document.getElementById("btnCustCloneDraft")?.addEventListener("click", async () => {
  if (!custTargetSora) return;
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(custTargetSora.id)}/clone`,
    body: { name: `${custTargetSora.name} (Edit)` },
  });
  if (res?.ok && res.data?.sora) {
    await refreshSorasList();
    await openCustomizerModal(res.data.sora.id);
  }
});

// ==================== AUDITORÍA DE EXPORTACIÓN E IMPORTACIÓN ====================
let exportAuditState = { soraId: "", payload: null };

function setExpError(msg) {
  const el = document.getElementById("expErrorBanner");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", Boolean(msg));
}

function renderExportAuditLists() {
  const p = exportAuditState.payload;
  const rulesHost = document.getElementById("expRulesList");
  const fsHost = document.getElementById("expFewShotList");
  if (!p) return;

  if (rulesHost) {
    rulesHost.innerHTML = "";
    (p.evolution_seed?.learned_rules || []).forEach((r, idx) => {
      const row = document.createElement("div");
      row.className = "exp-list-row";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = r.rule || "";
      inp.addEventListener("input", () => { r.rule = inp.value; });
      const btnX = document.createElement("button");
      btnX.type = "button";
      btnX.className = "btn btn-sm";
      btnX.textContent = "X";
      btnX.addEventListener("click", () => {
        p.evolution_seed.learned_rules.splice(idx, 1);
        renderExportAuditLists();
      });
      row.append(inp, btnX);
      rulesHost.appendChild(row);
    });
  }

  if (fsHost) {
    fsHost.innerHTML = "";
    (p.evolution_seed?.golden_few_shot || []).forEach((pair, idx) => {
      const row = document.createElement("div");
      row.className = "exp-list-row";
      const inpU = document.createElement("input");
      inpU.type = "text";
      inpU.placeholder = "Usuario";
      inpU.value = pair.user || "";
      inpU.addEventListener("input", () => { pair.user = inpU.value; });
      const inpA = document.createElement("input");
      inpA.type = "text";
      inpA.placeholder = "Respuesta";
      inpA.value = pair.assistant || "";
      inpA.addEventListener("input", () => { pair.assistant = inpA.value; });
      const btnX = document.createElement("button");
      btnX.type = "button";
      btnX.className = "btn btn-sm";
      btnX.textContent = "X";
      btnX.addEventListener("click", () => {
        p.evolution_seed.golden_few_shot.splice(idx, 1);
        renderExportAuditLists();
      });
      row.append(inpU, inpA, btnX);
      fsHost.appendChild(row);
    });
  }
}

async function openExportAuditModal(soraId) {
  exportAuditState = { soraId, payload: null };
  setExpError("");
  const badge = document.getElementById("expPrivacyStatus");
  if (badge) badge.textContent = "Ejecutando capas de privacidad...";
  document.getElementById("soraExportModal")?.classList.remove("hidden");

  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(soraId)}/prepare-export`,
  });
  if (!res?.ok || !res.data?.payload) {
    setExpError(res?.error || "No se pudo preparar la exportación.");
    return;
  }
  exportAuditState.payload = res.data.payload;
  const audit = res.data.audit || {};
  if (badge) {
    badge.textContent = audit.llm_distilled
      ? "Privacidad limpia (3 capas + IA)"
      : "Privacidad limpia (scrubber local offline)";
  }
  const dna = exportAuditState.payload.persona?.core_dna || {};
  document.getElementById("expEssence").value = dna.character_blueprint?.essence || "";
  document.getElementById("expSharedLore").value = dna.shared_lore || "";
  renderExportAuditLists();
}

document.getElementById("btnCloseExportModal")?.addEventListener("click", () => {
  document.getElementById("soraExportModal")?.classList.add("hidden");
});
document.getElementById("btnExpRefresh")?.addEventListener("click", () => {
  if (exportAuditState.soraId) openExportAuditModal(exportAuditState.soraId);
});
document.getElementById("btnExpSaveSigned")?.addEventListener("click", async () => {
  if (!exportAuditState.soraId || !exportAuditState.payload) return;
  const fmt = document.getElementById("expFormatSelect")?.value || "sora.json";
  const name = exportAuditState.payload.persona?.name || "sora";
  const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "_") || "sora";
  const auditEdits = {
    essence: document.getElementById("expEssence").value,
    shared_lore: document.getElementById("expSharedLore").value,
    learned_rules: exportAuditState.payload.evolution_seed?.learned_rules || [],
    golden_few_shot: exportAuditState.payload.evolution_seed?.golden_few_shot || [],
  };
  const saved = await window.controlAPI?.saveSoraExportFile?.({
    soraId: exportAuditState.soraId,
    format: fmt,
    payload: exportAuditState.payload,
    audit_edits: auditEdits,
    defaultFilename: fmt === "sorapack" ? `${slug}.sorapack` : `${slug}.sora.json`,
  });
  if (saved?.canceled) return;
  if (!saved?.ok) {
    return setExpError(saved?.error || "No se pudo guardar el archivo firmado.");
  }
  document.getElementById("soraExportModal")?.classList.add("hidden");
});

let importPreviewState = { filePath: "", preview: null };

function setImpError(msg) {
  const el = document.getElementById("impErrorBanner");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", Boolean(msg));
}

async function startSoraImportFlow(prePickedPath = "") {
  let filePath = typeof prePickedPath === "string" && prePickedPath.trim() ? prePickedPath.trim() : "";
  if (!filePath) {
    const pick = await window.controlAPI?.pickSoraImportFile?.();
    if (!pick || pick.canceled || !pick.filePath) return;
    filePath = pick.filePath;
  }

  await loadSoraCatalog();
  importPreviewState = { filePath, preview: null };
  setImpError("");
  document.getElementById("impContentBox").style.display = "none";
  document.getElementById("btnImpConfirm").disabled = true;
  document.getElementById("soraImportModal")?.classList.remove("hidden");

  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/soras/import-preview",
    body: { file_path: filePath },
  });
  if (!res?.ok) {
    setImpError(res?.error || `Error de validación (HTTP ${res?.status || 422}).`);
    return;
  }

  const prev = res.data;
  importPreviewState.preview = prev;
  document.getElementById("impContentBox").style.display = "flex";
  document.getElementById("btnImpConfirm").disabled = false;
  document.getElementById("impNameInput").value = prev.persona?.name || "Sora";
  document.getElementById("impNickInput").value = document.getElementById("wizNicknameInput")?.value || "tú";

  const rv = prev.resolved_voice || {};
  document.getElementById("impVoiceInfo").textContent = rv.used_voice_fallback
    ? `Voz del preset no disponible aquí; se usará respaldo local: ${rv.voice_provider} (${rv.voice_id}).`
    : `Voz compatible detectada: ${rv.voice_provider} (${rv.voice_id}).`;

  const vrmWrap = document.getElementById("impVrmWrap");
  const vrmSel = document.getElementById("impVrmSelect");
  if (prev.needs_vrm_selection && vrmSel && vrmWrap) {
    vrmSel.innerHTML = "";
    (soraCatalog.vrm_models || []).forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.path;
      opt.textContent = m.name;
      vrmSel.appendChild(opt);
    });
    vrmWrap.style.display = "flex";
  } else if (vrmWrap) {
    vrmWrap.style.display = "none";
  }

  const dna = prev.persona?.core_dna || {};
  document.getElementById("impSummary").textContent =
    `Formato: ${prev.format}\n` +
    `Arquetipo: ${dna.archetype_label || prev.persona?.archetype_card}\n` +
    `Esencia: ${dna.character_blueprint?.essence || "—"}\n` +
    `Reglas importadas: ${(prev.evolution_seed?.learned_rules || []).length}`;
}

document.getElementById("btnCloseImportModal")?.addEventListener("click", () => {
  document.getElementById("soraImportModal")?.classList.add("hidden");
});
document.getElementById("btnWizImportPersonaFile")?.addEventListener("click", startSoraImportFlow);
document.getElementById("btnTabImportSora")?.addEventListener("click", startSoraImportFlow);
document.getElementById("btnLauncherImportSora")?.addEventListener("click", startSoraImportFlow);

document.getElementById("btnImpConfirm")?.addEventListener("click", async () => {
  if (!importPreviewState.filePath) return;
  setImpError("");
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/soras/import-confirm",
    body: {
      file_path: importPreviewState.filePath,
      name: document.getElementById("impNameInput").value.trim(),
      user_nickname: document.getElementById("impNickInput").value.trim() || "tú",
      vrm_path: document.getElementById("impVrmSelect")?.value || "",
      locked: 0,
    },
  });
  if (!res?.ok || !res.data?.sora) {
    return setImpError(res?.error || "No se pudo completar la importación.");
  }
  document.getElementById("soraImportModal")?.classList.add("hidden");
  document.getElementById("soraWizardOverlay")?.classList.add("hidden");
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  await refreshSorasList();
  const sora = res.data.sora;
  postBirthSora = sora;
  await wakeSoraWithBoot(sora);
});

document.getElementById("btnResetSoraEvolution")?.addEventListener("click", async () => {
  if (!activeSora) return;
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: `/soras/${encodeURIComponent(activeSora.id)}/evolution/reset`,
  });
  if (res?.ok && res.data?.evolution) {
    activeSora.evolution = res.data.evolution;
    renderChatDossier();
  }
});

async function launchSoraArcadeActivity(gameId = "minesweeper") {
  if (!resolveSystemFlag("sections.minijuegos")) return;
  const fb = document.getElementById("arcadeLobbyFeedback");
  const res = await window.controlAPI?.openArcadeWindow?.({
    gameId,
    soraId: activeSora?.id || "",
    soraName: activeSora?.name || "Sora",
    theme: document.documentElement.getAttribute("data-theme") || "dark",
  });
  if (fb) {
    fb.textContent = res?.ok ? "" : (res?.error || "No se pudo abrir la ventana de actividad.");
  }
}

async function refreshArcadeLobbyScores() {
  if (!resolveSystemFlag("sections.minijuegos") || !window.SoraArcadeController) return;
  let scores = {};
  if (activeSora?.id) {
    try {
      const res = await window.controlAPI?.sorasApi?.({
        method: "GET",
        path: `/games/scores?sora_id=${encodeURIComponent(activeSora.id)}`,
      });
      scores = res?.data?.scores || {};
    } catch {}
  }
  window.SoraArcadeController.renderLobby({
    resolveFlag: resolveSystemFlag,
    mode: APP_SYSTEM_FLAGS.mode || "hide",
    scores,
    onLaunchGame: launchSoraArcadeActivity,
  });
}

async function initSystemFeatureFlags() {
  try {
    const res = await window.controlAPI?.sorasApi?.({ method: "GET", path: "/system/flags" });
    if (res?.ok && res.data?.sections) {
      APP_SYSTEM_FLAGS = res.data;
    }
  } catch {}
  applyDeclarativeFlags();
  await refreshArcadeLobbyScores();
}

document.getElementById("btnChatOpenFloatingArcade")?.addEventListener("click", () => {
  launchSoraArcadeActivity("minesweeper");
});
document.getElementById("btnArcadeRefreshScores")?.addEventListener("click", refreshArcadeLobbyScores);

// ==================== MODO SALA (MULTI-SORA) — DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO) ====================
/*
let roomActiveState = { active: false, members: [] };
let roomTurnQueueBusy = false;

function setRoomSetupError(msg) {
  const el = document.getElementById("roomSetupError");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", Boolean(msg));
}

function updateRoomControlBarUI(room) {
  roomActiveState = room || { active: false, members: [] };
  const bar = document.getElementById("roomControlBar");
  const membersBadge = document.getElementById("roomMembersBadge");
  const targetSel = document.getElementById("roomTargetSelect");
  if (!bar) return;

  const isOn = Boolean(roomActiveState.active && roomActiveState.members?.length >= 2 && resolveSystemFlag("sections.modo_sala"));
  bar.style.display = isOn ? "flex" : "none";
  if (!isOn) return;

  if (membersBadge) {
    membersBadge.textContent = roomActiveState.members
      .map((m) => `${m.name} (${m.voice?.voice_provider || "piper"}: ${m.voice?.voice_id || ""})`)
      .join("  ·  ");
  }
  if (targetSel) {
    const prev = targetSel.value;
    targetSel.innerHTML = `<option value="">Todas (turnos)</option>`;
    roomActiveState.members.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = `Solo a ${m.name}`;
      targetSel.appendChild(opt);
    });
    if ([...targetSel.options].some((o) => o.value === prev)) {
      targetSel.value = prev;
    }
  }
}

async function dispatchRoomTurnsSequentially(turns) {
  if (!Array.isArray(turns) || !turns.length) return;
  for (const t of turns) {
    appendChatMessage("sora", `[${t.sora_name}] ${t.text}`);
    await window.controlAPI?.roomDispatchTurn?.(t);
  }
}

async function runRoomUserChat(cleanText) {
  if (roomTurnQueueBusy) return;
  roomTurnQueueBusy = true;
  showTyping(true, "Las Soras están respondiendo en sala...");
  try {
    const targetId = document.getElementById("roomTargetSelect")?.value || "";
    const maxReplies = Number(document.getElementById("roomRepliesSelect")?.value ?? 1);
    const res = await window.controlAPI?.sorasApi?.({
      method: "POST",
      path: "/room/chat",
      body: { text: cleanText, target_sora_id: targetId, max_replies: maxReplies },
    });
    showTyping(false);
    if (res?.ok && Array.isArray(res.data?.turns)) {
      await dispatchRoomTurnsSequentially(res.data.turns);
    } else {
      appendChatMessage("sys", res?.error || "No se pudo procesar el turno en Modo Sala.");
    }
  } finally {
    showTyping(false);
    roomTurnQueueBusy = false;
  }
}

async function openRoomSetupModal() {
  if (!resolveSystemFlag("sections.modo_sala")) return;
  await refreshSorasList();
  setRoomSetupError("");
  const host = document.getElementById("roomSoraPickerList");
  const prevBox = document.getElementById("roomVoicePreviewBox");
  if (!host) return;
  host.innerHTML = "";

  if (sorasList.length < 2) {
    setRoomSetupError("Necesitas al menos 2 Soras creados para abrir el Modo Sala.");
  }

  sorasList.forEach((s, idx) => {
    const row = document.createElement("label");
    row.className = "rule-item";
    row.style.cursor = "pointer";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.value = s.id;
    chk.checked = idx < 2;
    const info = document.createElement("span");
    info.style.flex = "1";
    const arch = s.core_dna?.archetype_label || s.archetype_card;
    info.textContent = `${s.name} (${arch}) · Voz base: ${s.voice_provider} (${s.voice_id})`;
    row.append(chk, info);
    host.appendChild(row);
  });

  if (prevBox) {
    prevBox.textContent = "Si dos Soras comparten la misma voz, el sistema ajustará automáticamente el timbre o modelo local de la segunda para distinguirlas al instante.";
  }
  document.getElementById("soraRoomSetupModal")?.classList.remove("hidden");
}

document.getElementById("btnOpenRoomModal")?.addEventListener("click", openRoomSetupModal);
document.getElementById("btnLauncherOpenRoom")?.addEventListener("click", openRoomSetupModal);
document.getElementById("btnCloseRoomModal")?.addEventListener("click", () => {
  document.getElementById("soraRoomSetupModal")?.classList.add("hidden");
});

document.getElementById("btnConfirmOpenRoom")?.addEventListener("click", async () => {
  const checked = [...document.querySelectorAll("#roomSoraPickerList input[type='checkbox']:checked")].map((el) => el.value);
  if (checked.length < 2 || checked.length > 3) {
    return setRoomSetupError("Elige entre 2 y 3 Soras para iniciar la sala.");
  }
  setRoomSetupError("");
  const res = await window.controlAPI?.sorasApi?.({
    method: "POST",
    path: "/room/open",
    body: { sora_ids: checked },
  });
  if (!res?.ok || !res.data?.room?.active) {
    return setRoomSetupError(res?.error || "No se pudo abrir la sala.");
  }

  const room = res.data.room;
  await window.controlAPI?.roomOpenPets?.(room.members);
  updateRoomControlBarUI(room);

  document.getElementById("soraRoomSetupModal")?.classList.add("hidden");
  document.getElementById("soraLauncherOverlay")?.classList.add("hidden");
  document.body.classList.add("workspace-active");
  activeSora = sorasList.find((x) => x.id === room.members[0]?.id) || activeSora;
  renderChatDossier();
  switchTab("tab-chat");

  const summaryVoices = room.members
    .map((m) => `${m.name}: ${m.voice?.voice_provider} (${m.voice?.voice_id})`)
    .join(" | ");
  appendChatMessage("sys", `Modo Sala activado (${summaryVoices}).`);
});

document.getElementById("btnRoomConverse")?.addEventListener("click", async () => {
  if (!roomActiveState?.active || roomTurnQueueBusy) return;
  roomTurnQueueBusy = true;
  const topic = (document.getElementById("roomTopicInput")?.value || "").trim();
  const turnsReq = Math.max(2, 1 + Number(document.getElementById("roomRepliesSelect")?.value ?? 1));
  showTyping(true, "Las Soras están platicando entre ellas...");
  try {
    const res = await window.controlAPI?.sorasApi?.({
      method: "POST",
      path: "/room/converse",
      body: { topic, turns: turnsReq },
    });
    showTyping(false);
    if (res?.ok && Array.isArray(res.data?.turns)) {
      await dispatchRoomTurnsSequentially(res.data.turns);
    } else {
      appendChatMessage("sys", res?.error || "No pudieron platicar en este momento.");
    }
  } finally {
    showTyping(false);
    roomTurnQueueBusy = false;
  }
});

document.getElementById("btnRoomExit")?.addEventListener("click", async () => {
  await window.controlAPI?.sorasApi?.({ method: "POST", path: "/room/close" });
  await window.controlAPI?.roomClosePets?.();
  updateRoomControlBarUI({ active: false, members: [] });
  appendChatMessage("sys", "Modo Sala cerrado; regresaste al modo individual.");
});
*/

async function initSoraLifecycleUI() {
  // Pipeline ordenado con feature flags independientes
  await initSystemFeatureFlags();
  try {
    await loadIntegrations();
  } catch {}
  try {
    await loadSoraCatalog();
  } catch {
    SORA_FLAGS.sora_catalog = false;
  }
  try {
    await refreshSorasList();
  } catch {
    SORA_FLAGS.sora_sqlite_store = false;
  }
  renderWizardCards();
  renderChatDossier();
}

(async function initControlPanel() {
  loadSavedControlTheme();
  const snap = await window.controlAPI?.authGetSession?.();
  applySessionUi(snap);
  if (snap?.authenticated) {
    await enterAuthenticatedApp(snap);
  } else {
    setAuthMode("login");
    document.getElementById("authGate")?.classList.remove("hidden");
  }
})();

// ==================== ERGONOMÍA DE ESCRITORIO (TOASTS, CTRL+K, MENÚ CONTEXTUAL, D&D) ====================
function showToast(message, { actionLabel = "", onAction = null, timeoutMs = 4200 } = {}) {
  const stack = document.getElementById("toastStack");
  if (!stack || !message) return;
  const item = document.createElement("div");
  item.className = "toast-item";
  const txt = document.createElement("span");
  txt.textContent = message;
  item.appendChild(txt);
  if (actionLabel && typeof onAction === "function") {
    const act = document.createElement("button");
    act.type = "button";
    act.className = "btn btn-sm";
    act.textContent = actionLabel;
    act.addEventListener("click", async () => {
      item.remove();
      await onAction();
    });
    item.appendChild(act);
  }
  stack.appendChild(item);
  setTimeout(() => item.remove(), timeoutMs);
}

function closeContextMenu() {
  const menu = document.getElementById("ctxMenu");
  if (menu) menu.classList.remove("show");
}

function openContextMenu(x, y, items = []) {
  const menu = document.getElementById("ctxMenu");
  if (!menu || !items.length) return;
  menu.innerHTML = "";
  items.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = it.label;
    if (it.danger) btn.className = "danger";
    btn.addEventListener("click", () => {
      closeContextMenu();
      it.onClick?.();
    });
    menu.appendChild(btn);
  });
  menu.classList.add("show");
  const mw = menu.offsetWidth || 180;
  const mh = menu.offsetHeight || 120;
  menu.style.left = `${Math.min(x, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - mh - 8)}px`;
}

document.addEventListener("click", (e) => {
  if (!e.target.closest?.("#ctxMenu")) closeContextMenu();
});
window.addEventListener("blur", closeContextMenu);

chatMessages?.addEventListener("contextmenu", (ev) => {
  const msgEl = ev.target.closest?.(".chat-msg");
  const bubbleText = msgEl?.querySelector(".msg-bubble")?.textContent?.trim();
  if (!msgEl || !bubbleText) return;
  ev.preventDefault();
  const items = [
    {
      label: "Copiar mensaje",
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(bubbleText);
          showToast("Texto copiado");
        } catch {}
      },
    },
  ];
  if (msgEl.classList.contains("sora") && activeSora) {
    items.push({
      label: "Repetir en voz alta",
      onClick: async () => {
        const res = await window.controlAPI?.sorasApi?.({
          method: "POST",
          path: "/soras/preview-voice",
          body: {
            voice_provider: activeSora.voice_provider,
            voice_id: activeSora.voice_id,
            archetype_card: activeSora.archetype_card,
            text: bubbleText,
          },
        });
        if (res?.ok && res.data?.audio_base64) {
          playBase64Wav(res.data.audio_base64);
        }
      },
    });
  }
  openContextMenu(ev.clientX, ev.clientY, items);
});

let cmdPaletteFiltered = [];
let cmdPaletteIdx = 0;

function getCommandPaletteEntries() {
  const entries = [];
  document.querySelectorAll(".tab-btn").forEach((btn, idx) => {
    const flagPath = btn.getAttribute("data-flag");
    if (flagPath && !resolveSystemFlag(flagPath)) return;
    const tabId = btn.getAttribute("data-tab");
    const label = btn.textContent.trim();
    entries.push({ label: `Ir a ${label}`, hint: `Ctrl+${idx + 1}`, run: () => switchTab(tabId) });
  });
  entries.push(
    { label: "Crear nueva Sora", hint: "Asistente", run: () => openSoraWizard() },
    { label: "Cambiar tema Claro / Oscuro", hint: "Apariencia", run: () => document.getElementById("btnToggleTheme")?.click() },
    { label: "Mostrar / ocultar avatar", hint: "Escritorio", run: () => document.getElementById("btnTogglePetWindow")?.click() },
    { label: "Limpiar historial de chat", hint: "Chat", run: () => btnClearChat?.click() }
  );
  if (resolveSystemFlag("sections.minijuegos")) {
    entries.push({ label: "Abrir Sora Arcade", hint: "Minijuegos", run: () => launchSoraArcadeActivity("minesweeper") });
  }
  return entries;
}

function renderCommandPaletteList(query = "") {
  const listEl = document.getElementById("cmdPaletteList");
  if (!listEl) return;
  const q = query.trim().toLowerCase();
  const all = getCommandPaletteEntries();
  cmdPaletteFiltered = q ? all.filter((e) => e.label.toLowerCase().includes(q) || e.hint.toLowerCase().includes(q)) : all;
  cmdPaletteIdx = Math.max(0, Math.min(cmdPaletteIdx, cmdPaletteFiltered.length - 1));
  listEl.innerHTML = "";
  cmdPaletteFiltered.forEach((entry, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `cmd-item${idx === cmdPaletteIdx ? " active" : ""}`;
    const lbl = document.createElement("span");
    lbl.textContent = entry.label;
    const hint = document.createElement("span");
    hint.className = "kbd-hint";
    hint.textContent = entry.hint;
    btn.append(lbl, hint);
    btn.addEventListener("click", () => {
      closeCommandPalette();
      entry.run();
    });
    listEl.appendChild(btn);
  });
}

function openCommandPalette() {
  if (!document.body.classList.contains("workspace-active")) return;
  const ov = document.getElementById("cmdPaletteOverlay");
  const inp = document.getElementById("cmdPaletteInput");
  if (!ov || !inp) return;
  cmdPaletteIdx = 0;
  inp.value = "";
  renderCommandPaletteList("");
  ov.classList.remove("hidden");
  inp.focus();
}

function closeCommandPalette() {
  document.getElementById("cmdPaletteOverlay")?.classList.add("hidden");
}

document.getElementById("btnQuickCmdPalette")?.addEventListener("click", openCommandPalette);
document.getElementById("cmdPaletteOverlay")?.addEventListener("click", (e) => {
  if (e.target.id === "cmdPaletteOverlay") closeCommandPalette();
});
document.getElementById("cmdPaletteInput")?.addEventListener("input", (e) => {
  cmdPaletteIdx = 0;
  renderCommandPaletteList(e.target.value);
});
document.getElementById("cmdPaletteInput")?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (cmdPaletteFiltered.length) cmdPaletteIdx = (cmdPaletteIdx + 1) % cmdPaletteFiltered.length;
    renderCommandPaletteList(e.target.value);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (cmdPaletteFiltered.length) cmdPaletteIdx = (cmdPaletteIdx - 1 + cmdPaletteFiltered.length) % cmdPaletteFiltered.length;
    renderCommandPaletteList(e.target.value);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const chosen = cmdPaletteFiltered[cmdPaletteIdx];
    if (chosen) {
      closeCommandPalette();
      chosen.run();
    }
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const ov = document.getElementById("cmdPaletteOverlay");
    if (ov?.classList.contains("hidden")) openCommandPalette();
    else closeCommandPalette();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key) && document.body.classList.contains("workspace-active")) {
    const visibleTabs = [...document.querySelectorAll(".tab-btn")].filter((b) => b.style.display !== "none");
    const target = visibleTabs[Number(e.key) - 1];
    if (target) {
      e.preventDefault();
      switchTab(target.getAttribute("data-tab"));
    }
    return;
  }
  if (e.key === "Escape") {
    closeContextMenu();
    const palette = document.getElementById("cmdPaletteOverlay");
    if (palette && !palette.classList.contains("hidden")) {
      closeCommandPalette();
      return;
    }
    for (const id of ["soraImportModal", "soraExportModal", "soraSealConfirmModal", "soraCustomizerOverlay", "soraWizardOverlay"]) {
      const modal = document.getElementById(id);
      if (modal && !modal.classList.contains("hidden")) {
        modal.classList.add("hidden");
        return;
      }
    }
  }
});

// Drag & Drop nativo de modelos 3D o paquetes Sora
document.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  document.body.classList.add("drag-over");
});
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) document.body.classList.remove("drag-over");
});
window.addEventListener("blur", () => document.body.classList.remove("drag-over"));
document.addEventListener("drop", async (e) => {
  document.body.classList.remove("drag-over");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  e.preventDefault();
  const filePath = window.controlAPI?.getPathForFile?.(file) || file.path || "";
  if (!filePath) return;
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".sorapack") || lower.endsWith(".sora.json")) {
    await startSoraImportFlow(filePath);
    return;
  }
  if (/\.(vrm|pmx|pmd|glb|gltf|fbx|dae|obj|blend)$/i.test(lower)) {
    const wizOpen = !document.getElementById("soraWizardOverlay")?.classList.contains("hidden");
    if (wizOpen) {
      wizState.vrm_path = filePath;
      populateWizardSelects();
      previewWizardModel?.(filePath);
      showToast(`Modelo cargado en el asistente: ${file.name}`);
    } else if (document.body.classList.contains("workspace-active")) {
      saveAndEmitStyle({ vrmPath: filePath });
      showToast(`Avatar aplicado: ${file.name}`);
    }
  }
});
