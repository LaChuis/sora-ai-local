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
let runtimeWsToken = "";

// --- GESTIÓN DE PESTAÑAS ---
function switchTab(targetId) {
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
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    const targetId = btn.getAttribute("data-tab");
    document.getElementById(targetId)?.classList.add("active");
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
  return msgEl;
}

// --- GESTIÓN DE ENVÍO WEBSOCKET ROBUSTO ---
let directWs = null;

function sendWsPayload(payload) {
  let sentDirect = false;
  if (directWs && directWs.readyState === WebSocket.OPEN) {
    try {
      directWs.send(JSON.stringify(payload));
      sentDirect = true;
    } catch (e) {
      console.warn("directWs send failed", e);
    }
  }
  try {
    window.controlAPI?.sendWsCommand?.(payload);
  } catch (e) {}
  return sentDirect;
}

function sendUserText(text) {
  const clean = text.trim();
  if (!clean) return;

  appendChatMessage("user", clean);
  chatInput.value = "";

  showTyping(true, "Sora está procesando...");

  // Si el backend no está iniciado ni conectado, solicitar arranque automático
  if (!isBackendRunning && (!directWs || directWs.readyState !== WebSocket.OPEN)) {
    appendLog("Iniciando motor de Sora...");
    window.controlAPI.startBackend({
      voice: voiceSelect?.value || getSaved().voice,
      wakeWordEnabled: wakeWordCheck?.checked,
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
    let wsUrl = runtimeWsUrl;
    if (runtimeWsToken) {
      const sep = wsUrl.includes("?") ? "&" : "?";
      wsUrl = `${wsUrl}${sep}token=${encodeURIComponent(runtimeWsToken)}`;
    }
    directWs = new WebSocket(wsUrl);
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

function sameChatText(element, text) {
  const bubble = element?.querySelector?.(".msg-bubble") || element;
  return Boolean(
    bubble && (bubble.textContent || "").trim() === String(text || "").trim()
  );
}

// P1-4: mensaje «en vivo» que se actualiza mientras llega el streaming, en
// lugar de esperar a que termine la voz para pintar la respuesta completa.
let liveSoraMsg = null;

function updateLiveSoraMessage(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  if (!liveSoraMsg || !liveSoraMsg.isConnected) {
    liveSoraMsg = appendChatMessage("sora", clean) || null;
    return;
  }
  const bubble = liveSoraMsg.querySelector(".msg-bubble");
  if (bubble) {
    bubble.textContent = clean;
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function finalizeLiveSoraMessage() {
  liveSoraMsg = null;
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
    const isDuplicate = lastMsg?.classList.contains("user") && sameChatText(lastMsg, data.texto);
    if (!isDuplicate) {
      appendChatMessage("user", data.texto);
      showTyping(true, "Sora está pensando...");
    }
  } else if (data.estado === "chat_respuesta" && data.texto) {
    showTyping(false);
    if (liveSoraMsg) {
      if (sameChatText(liveSoraMsg, data.texto)) {
        finalizeLiveSoraMessage();
        return;
      }
      updateLiveSoraMessage(data.texto);
      finalizeLiveSoraMessage();
      return;
    }
    const lastMsg = chatMessages.lastElementChild;
    const isDuplicate = lastMsg?.classList.contains("sora") && sameChatText(lastMsg, data.texto);
    if (!isDuplicate) {
      appendChatMessage("sora", data.texto);
    }
  } else if (data.estado === "hablando_parcial") {
    showTyping(false);
    updateLiveSoraMessage(data.texto);
  } else if (data.estado === "hablando") {
    showTyping(false);
    if (data.texto && typeof data.texto === "string" && data.texto.trim()) {
      if (liveSoraMsg) {
        updateLiveSoraMessage(data.texto);
        finalizeLiveSoraMessage();
        return;
      }
      const lastMsg = chatMessages.lastElementChild;
      const isDuplicate = lastMsg?.classList.contains("sora") && sameChatText(lastMsg, data.texto);
      if (!isDuplicate) {
        appendChatMessage("sora", data.texto);
      }
    }
  } else if (data.estado === "pensando" || data.estado === "pensando_arquitectura") {
    showTyping(true, data.texto || "Sora está analizando tu petición...");
  } else if (data.estado === "programando" || data.estado === "navegando_web") {
    showTyping(true, data.texto || "Sora está ejecutando tareas...");
  } else if (data.estado === "escuchando") {
    showTyping(true, data.texto || "Sora está escuchando...");
  } else if (data.estado === "confundido") {
    showTyping(false);
    if (data.texto) {
      appendChatMessage("sora", `⚠️ ${data.texto}`);
    }
  } else if (data.estado === "idle") {
    showTyping(false);
    finalizeLiveSoraMessage();
  }
}

// Escuchar también por IPC
window.controlAPI.onWsEvent?.((data) => {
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
  const eng = document.getElementById("ttsEngineSelect")?.value || "edge";
  const show = (id, cond) => {
    const el = document.getElementById(id);
    if (el) el.style.display = cond ? "" : "none";
  };
  show("ttsBoxEdge", eng === "edge");
  show("ttsBoxKokoro", eng === "kokoro");
  show("ttsBoxAnimeLocal", eng === "anime_local");
  show("ttsBoxFish", eng === "fish_audio");
  show("ttsBoxPiper", eng === "piper");
}

function collectTtsSettings() {
  const rvcModelPath = document.getElementById("rvcModelSelect")?.value || "";
  const matchedRvc = cachedRvcModels.find((m) => m.path === rvcModelPath);
  return {
    engine: document.getElementById("ttsEngineSelect")?.value || "edge",
    voice: voiceSelect?.value || "es_MX-claude-high|0",
    edge_voice: document.getElementById("edgeVoiceSelect")?.value || "es-MX-DaliaNeural",
    edge_pitch_hz: parseInt(document.getElementById("edgePitchRange")?.value || "8", 10),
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

async function loadSystemSettings() {
  try {
    const rt = await window.controlAPI?.getRuntimeConfig?.();
    if (!rt) return;
    if (rt.wsUrl) runtimeWsUrl = rt.wsUrl;
    if (rt.wsToken) runtimeWsToken = rt.wsToken;
    const s = rt.settings || {};
    const hw = s.hardware || {};
    const hwEl = document.getElementById("hwSummaryText");
    if (hwEl && hw.tier) {
      const vramLabel = hw.vram_mb ? `${hw.vram_mb} MB VRAM` : "Sin GPU dedicada";
      hwEl.textContent = `Perfil detectado: ${String(hw.tier).toUpperCase()} (${hw.gpu_name || "CPU"}, ${vramLabel}, ${hw.ram_gb || "?"} GB RAM)`;
    }
    const cfgBrowser = document.getElementById("cfgBrowser");
    const cfgModel = document.getElementById("cfgOllamaModel");
    const cfgCtx = document.getElementById("cfgNumCtx");
    const ttsEngineEl = document.getElementById("ttsEngineSelect");
    const headphonesEl = document.getElementById("headphonesCheck");
    if (cfgBrowser && s.browser?.preferred) cfgBrowser.value = s.browser.preferred;
    if (cfgModel && s.ollama?.model) cfgModel.value = s.ollama.model;
    if (cfgCtx && s.ollama?.num_ctx) cfgCtx.value = String(s.ollama.num_ctx);
    if (ttsEngineEl && s.tts?.engine) ttsEngineEl.value = s.tts.engine;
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
    setVal("edgeVoiceSelect", t.edge_voice);
    if (typeof t.edge_pitch_hz === "number") {
      setVal("edgePitchRange", t.edge_pitch_hz);
      const badge = document.getElementById("edgePitchVal");
      if (badge) badge.textContent = `${t.edge_pitch_hz >= 0 ? "+" : ""}${t.edge_pitch_hz}Hz`;
    }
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
  } catch (err) {
    appendLog(`No se pudo cargar perfil del sistema: ${err.message}`);
  }
}

document.getElementById("ttsEngineSelect")?.addEventListener("change", async (e) => {
  await persistAndSyncTts();
  appendLog(`Motor de voz cambiado a: ${e.target.value}`);
});

for (const id of ["edgeVoiceSelect", "kokoroVoiceSelect", "rvcEnabledCheck", "rvcModelSelect"]) {
  document.getElementById(id)?.addEventListener("change", () => persistAndSyncTts());
}

for (const id of ["animeTtsUrlInput", "animeTtsVoiceInput", "fishApiKeyInput", "fishVoiceIdInput", "fishModelSelect", "rvcApiUrlInput"]) {
  document.getElementById(id)?.addEventListener("change", () => persistAndSyncTts());
}

document.getElementById("edgePitchRange")?.addEventListener("input", (e) => {
  const v = parseInt(e.target.value || "0", 10);
  const badge = document.getElementById("edgePitchVal");
  if (badge) badge.textContent = `${v >= 0 ? "+" : ""}${v}Hz`;
});
document.getElementById("edgePitchRange")?.addEventListener("change", () => persistAndSyncTts());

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

document.getElementById("btnSaveSettings")?.addEventListener("click", async () => {
  const modelName = (document.getElementById("cfgOllamaModel")?.value || "qwen2.5:3b").trim();
  const numCtx = parseInt(document.getElementById("cfgNumCtx")?.value || "4096", 10);
  const browserPref = document.getElementById("cfgBrowser")?.value || "auto";
  const partial = {
    browser: { preferred: browserPref },
    ollama: {
      router_model: modelName,
      model: modelName,
      heavy_model: modelName,
      num_ctx: numCtx,
    },
    architect: { local_model: modelName },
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
  const hint = document.getElementById("cfgSaveHint");
  if (res?.ok) {
    if (hint) hint.textContent = "Guardado en sora_settings.json (reinicia el motor para aplicar).";
    appendLog("Preferencias del equipo actualizadas en sora_settings.json.");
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
    bootDismissTimer = setTimeout(() => {
      overlay.classList.add("hidden");
      petVisibleFlag = true;
      window.controlAPI?.setPetReadyVisible?.(true);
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
  setupDirectWs();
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
  });
}

async function triggerAutoBoot() {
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
  document.getElementById("authGate")?.classList.add("hidden");
  await hydratePanelDataOnce();
  triggerAutoBoot();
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
  petVisibleFlag = true;
  window.controlAPI?.setPetReadyVisible?.(true);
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
  document.getElementById("bootOverlay")?.classList.add("hidden");
  const snap = await window.controlAPI?.authLogout?.();
  applySessionUi(snap);
  setAuthMode("login");
  document.getElementById("authGate")?.classList.remove("hidden");
});

window.controlAPI?.onBootProgress?.((payload) => {
  updateBootSplashUI(payload);
});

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
