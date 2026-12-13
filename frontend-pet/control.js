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

voiceSelect.addEventListener("change", () => {
  saveAndEmitStyle();
  sendWsPayload({ accion: "cambiar_voz", voz: voiceSelect.value });
  appendLog(`Voz seleccionada: ${voiceSelect.value}`);
});

// --- VOCES HUGGING FACE ---
async function refreshHfVoices(selectVoiceId = null) {
  try {
    const data = await window.controlAPI.listHfVoices();
    const installed = data.installed || [];
    const catalog = data.catalog || [];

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

    hfCatalogSelect.innerHTML = "";
    for (const item of catalog) {
      const isInstalled = installed.some((v) => v.id === item.id);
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
  hfStatus.textContent = `Descargando '${target}' desde Hugging Face...`;
  const res = await window.controlAPI.downloadHfVoice(target);
  btnDownloadHf.disabled = false;
  btnDownloadHfUrl.disabled = false;

  if (!res.ok) {
    hfStatus.textContent = `Error: ${res.error}`;
    return;
  }

  if (res.kind === "piper_voice") {
    const newSpec = `${res.voice_id}|0`;
    hfStatus.textContent = `Voz lista: ${res.label} (${res.voice_id}). Activándola...`;
    await refreshHfVoices(newSpec);
    saveAndEmitStyle({ voice: newSpec });
    sendWsPayload({ accion: "cambiar_voz", voz: newSpec });
  } else {
    hfStatus.textContent = `Pista descargada en: ${res.path}`;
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
        tag.textContent = String(m);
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
  const motor = e.target.value;
  await window.controlAPI?.saveAppSettings?.({ tts: { engine: motor } });
  sendWsPayload({ accion: "cambiar_motor_tts", motor });
  appendLog(`Motor de voz cambiado a: ${motor}`);
});

document.getElementById("btnTestVoice")?.addEventListener("click", () => {
  sendWsPayload({
    accion: "probar_voz",
    texto: "Hola, esta es una prueba rápida de mi voz actual. ¿Cómo me escuchas?",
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
    tts: { voice: voiceSelect.value || "es_MX-claude-high|0" },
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

(async function initControlPanel() {
  loadSavedStyle();
  await loadSystemSettings();
  refreshAvatarList();
  refreshHfVoices();
  setupDirectWs();
})();
