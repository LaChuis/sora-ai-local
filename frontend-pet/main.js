const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen } = require("electron");

app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.commandLine.appendSwitch("no-sandbox");

const PET_WIDTH = 620;
const PET_HEIGHT = 760;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SETTINGS_PATH = path.join(PROJECT_ROOT, "sora_settings.json");

let petWindow = null;
let controlWindow = null;
let backendProc = null;
let currentStyle = null;
let dropAnimInterval = null;

function readSettingsFile() {
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch {}
  return {};
}

function getRuntimeConfig() {
  const s = readSettingsFile();
  const wsHost = s.ws?.host || "127.0.0.1";
  const wsPort = Number(s.ws?.port) || 8765;
  const ollamaBaseUrl = (s.ollama?.base_url || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const defaultVoice = s.tts?.voice || "es_MX-claude-high|0";
  return {
    wsHost,
    wsPort,
    wsUrl: `ws://${wsHost}:${wsPort}`,
    ollamaBaseUrl,
    defaultVoice,
    settings: s,
  };
}

function formatAvatarLabel(filename) {
  return filename
    .replace(/\.vrm$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scanVrmFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  let results = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results = results.concat(scanVrmFiles(fullPath));
      } else if (entry.name.toLowerCase().endsWith(".vrm")) {
        results.push({
          name: formatAvatarLabel(entry.name),
          filename: entry.name,
          path: fullPath,
        });
      }
    }
  } catch {}
  return results;
}

function deepMerge(target, source) {
  const out = { ...target };
  for (const [k, v] of Object.entries(source || {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object") {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sendLog(msg) {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("backend-log", msg);
  }
}

function sendStatus(running) {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("backend-status", running);
  }
}

function checkWsServerUp() {
  const { wsHost, wsPort } = getRuntimeConfig();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(wsPort, wsHost);
  });
}

function checkOllamaUp() {
  const { ollamaBaseUrl } = getRuntimeConfig();
  return new Promise((resolve) => {
    const req = http.get(`${ollamaBaseUrl}/api/tags`, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureOllama() {
  if (await checkOllamaUp()) return true;

  const { ollamaBaseUrl } = getRuntimeConfig();
  const localAppData = process.env.LOCALAPPDATA || "";
  const ollamaExe = path.join(localAppData, "Programs", "Ollama", "ollama.exe");
  const exe = fs.existsSync(ollamaExe) ? ollamaExe : "ollama";

  sendLog("Iniciando servidor local de Ollama...");
  try {
    const proc = spawn(exe, ["serve"], { detached: true, stdio: "ignore", windowsHide: true });
    proc.unref();
  } catch (err) {
    sendLog(`No se pudo iniciar Ollama: ${err.message}`);
    return false;
  }

  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await checkOllamaUp()) {
      sendLog(`Ollama activo en ${ollamaBaseUrl}.`);
      return true;
    }
  }
  sendLog(`Ollama no respondió a tiempo en ${ollamaBaseUrl}.`);
  return false;
}

function stopBackend() {
  if (backendProc && !backendProc.killed) {
    try {
      spawn("taskkill", ["/PID", String(backendProc.pid), "/T", "/F"], { windowsHide: true });
    } catch {}
    backendProc = null;
  }
  sendStatus(false);
}

async function startBackend(opts) {
  const cfg = getRuntimeConfig();
  const isWsUp = await checkWsServerUp();
  if (backendProc || isWsUp) {
    sendLog(`Sora ya está en ejecución (servidor WebSocket activo en ${cfg.wsUrl}).`);
    sendStatus(true);
    return;
  }

  const voice = typeof opts === "string" ? opts : opts?.voice || cfg.defaultVoice;
  const wakeWordEnabled = typeof opts === "object" && opts?.wakeWordEnabled === false ? "0" : "1";

  const ok = await ensureOllama();
  if (!ok) {
    sendStatus(false);
    return;
  }

  const pythonExe = path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe");
  const mainPy = path.join(PROJECT_ROOT, "backend", "main.py");

  if (!fs.existsSync(pythonExe)) {
    sendLog(`No se encontró Python en: ${pythonExe}`);
    sendStatus(false);
    return;
  }

  sendLog(`Iniciando Sora (voz=${voice}, activacionPorNombre=${wakeWordEnabled})...`);
  backendProc = spawn(pythonExe, [mainPy], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      PIPER_VOICE: voice,
      WAKE_WORD_ENABLED: wakeWordEnabled,
      PYTHONUNBUFFERED: "1",
    },
    windowsHide: true,
  });

  sendStatus(true);

  backendProc.stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text) sendLog(text);
  });

  backendProc.stderr.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text) sendLog(text);
  });

  backendProc.on("close", (code) => {
    sendLog(`Backend finalizado (código ${code}).`);
    backendProc = null;
    sendStatus(false);
  });
}

function createControlWindow() {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.show();
    controlWindow.focus();
    return;
  }

  controlWindow = new BrowserWindow({
    width: 580,
    height: 820,
    minWidth: 500,
    minHeight: 680,
    resizable: true,
    autoHideMenuBar: true,
    title: "Sora - Panel de Control",
    backgroundColor: "#141316",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  controlWindow.loadFile(path.join(__dirname, "control.html"));
  controlWindow.webContents.on("did-finish-load", async () => {
    const isUp = Boolean(backendProc && !backendProc.killed) || (await checkWsServerUp());
    sendStatus(isUp);
  });
  controlWindow.on("closed", () => {
    controlWindow = null;
    stopBackend();
    if (petWindow && !petWindow.isDestroyed()) petWindow.close();
  });
}

function createPetWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const posX = Math.round(workArea.x + workArea.width - PET_WIDTH - 16);
  const posY = Math.round(workArea.y + workArea.height - PET_HEIGHT);

  petWindow = new BrowserWindow({
    width: PET_WIDTH,
    height: PET_HEIGHT,
    x: posX,
    y: posY,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  petWindow.setAlwaysOnTop(true, "screen-saver");
  petWindow.setIgnoreMouseEvents(true, { forward: true });
  petWindow.loadFile(path.join(__dirname, "index.html"));

  petWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    console.log(`[PET ${level}] ${message} (${path.basename(sourceId || "")}:${line})`);
  });

  petWindow.webContents.on("did-finish-load", async () => {
    if (currentStyle) {
      petWindow.webContents.send("pet-style-updated", currentStyle);
    } else {
      const avatars = scanVrmFiles(path.resolve(PROJECT_ROOT, "avatars"));
      const defaultVrm = avatars.length > 0 ? avatars[0].path : "";
      currentStyle = {
        vrmPath: defaultVrm,
        cameraMode: "full",
        scale: 1.0,
        offsetY: 0.0,
        zoom: 1.0,
        autoHide: false,
      };
      petWindow.webContents.send("pet-style-updated", currentStyle);
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
    }
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
    }
  });
}

app.whenReady().then(() => {
  createPetWindow();
  createControlWindow();

  globalShortcut.register("Alt+S", () => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
      petWindow.webContents.send("ws-send", { accion: "activar" });
      sendLog("Atajo Alt+S detectado: Sora escuchando.");
    }
  });

  ipcMain.on("send-ws-command", (_e, payload) => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.webContents.send("ws-send", payload);
    }
  });

  ipcMain.on("ws-event", (_e, data) => {
    if (controlWindow && !controlWindow.isDestroyed()) {
      controlWindow.webContents.send("ws-event", data);
    }
  });

  ipcMain.on("set-ignore-mouse", (_e, ignore) => {
    if (petWindow && !petWindow.isDestroyed()) {
      const ign = Boolean(ignore);
      petWindow.setIgnoreMouseEvents(ign, { forward: true });
      if (!ign) {
        petWindow.focus();
      }
    }
  });

  ipcMain.on("move-pet-window", (_e, { dx, dy }) => {
    if (petWindow && !petWindow.isDestroyed()) {
      if (dropAnimInterval) {
        clearInterval(dropAnimInterval);
        dropAnimInterval = null;
      }
      const [curX, curY] = petWindow.getPosition();
      const display = screen.getDisplayNearestPoint({ x: curX, y: curY });
      const workArea = display.workArea;

      // El suelo físico es exactamente la barra de tareas de Windows (borde inferior de workArea)
      const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT);
      const minY = Math.round(workArea.y);

      // Limitar X dentro de la pantalla permitiendo un margen cómodo a los lados
      const minX = Math.round(workArea.x - PET_WIDTH * 0.4);
      const maxX = Math.round(workArea.x + workArea.width - PET_WIDTH * 0.6);

      const targetX = Math.max(minX, Math.min(maxX, curX + dx));
      // NUNCA descender por debajo de la barra de tareas (targetY <= floorY)
      const targetY = Math.min(floorY, Math.max(minY, curY + dy));

      petWindow.setPosition(Math.round(targetX), Math.round(targetY));
    }
  });

  ipcMain.on("release-pet-window", () => {
    if (!petWindow || petWindow.isDestroyed()) return;
    if (dropAnimInterval) {
      clearInterval(dropAnimInterval);
      dropAnimInterval = null;
    }

    const [curX, curY] = petWindow.getPosition();
    const display = screen.getDisplayNearestPoint({ x: curX, y: curY });
    const workArea = display.workArea;
    const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT);

    // Si ya está apoyada en la barra de tareas, asegurar posición exacta y salir
    if (curY >= floorY) {
      petWindow.setPosition(curX, floorY);
      return;
    }

    // Si fue levantada en el aire, cae por gravedad con rebote elástico hacia la barra de tareas
    let y = curY;
    let vy = 0;
    const gravity = 2.4;
    const bounceCoeff = 0.28;
    let bounces = 0;

    dropAnimInterval = setInterval(() => {
      if (!petWindow || petWindow.isDestroyed()) {
        clearInterval(dropAnimInterval);
        dropAnimInterval = null;
        return;
      }

      vy += gravity;
      y += vy;

      if (y >= floorY) {
        y = floorY;
        if (Math.abs(vy) > 6 && bounces < 2) {
          vy = -vy * bounceCoeff;
          bounces++;
          petWindow.webContents.send("pet-landed", { impact: Math.min(1.0, Math.abs(vy) / 12) });
        } else {
          clearInterval(dropAnimInterval);
          dropAnimInterval = null;
          petWindow.setPosition(curX, floorY);
          petWindow.webContents.send("pet-landed", { impact: 1.0 });
          return;
        }
      }
      petWindow.setPosition(curX, Math.round(y));
    }, 16);
  });

  ipcMain.on("set-pet-visible", (_e, visible) => {
    if (!petWindow || petWindow.isDestroyed()) return;
    if (visible) {
      petWindow.showInactive();
    } else {
      petWindow.hide();
    }
  });

  ipcMain.on("open-control-panel", () => createControlWindow());
  ipcMain.on("start-backend", (_e, opts) => startBackend(opts));
  ipcMain.on("stop-backend", () => stopBackend());

  ipcMain.on("update-pet-style", (_e, style) => {
    currentStyle = style;
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.webContents.send("pet-style-updated", style);
    }
  });

  ipcMain.handle("get-runtime-config", () => {
    if (!fs.existsSync(SETTINGS_PATH)) {
      // Generar sora_settings.json con autodetección de hardware si no existe todavía
      try {
        const pythonExe = path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe");
        if (fs.existsSync(pythonExe)) {
          require("child_process").execFileSync(
            pythonExe,
            ["-c", "import sys; sys.path.insert(0, 'backend'); import config"],
            { cwd: PROJECT_ROOT, windowsHide: true, timeout: 6000 }
          );
        }
      } catch {}
    }
    return getRuntimeConfig();
  });

  ipcMain.handle("save-app-settings", (_e, partial) => {
    try {
      const current = readSettingsFile();
      const updated = deepMerge(current, partial || {});
      fs.writeFileSync(SETTINGS_PATH, JSON.stringify(updated, null, 2), "utf8");
      return { ok: true, settings: updated };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("pick-vrm-model", async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona un modelo VTuber 3D (.vrm)",
      filters: [{ name: "Modelo VRM", extensions: ["vrm"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle("read-vrm-file", (_e, filePath) => {
    let resolved = filePath;
    if (!resolved || !fs.existsSync(resolved)) {
      if (filePath) {
        const candidate1 = path.resolve(PROJECT_ROOT, filePath);
        const candidate2 = path.resolve(PROJECT_ROOT, "avatars", path.basename(filePath));
        if (fs.existsSync(candidate1)) resolved = candidate1;
        else if (fs.existsSync(candidate2)) resolved = candidate2;
      }
    }
    if (!resolved || !fs.existsSync(resolved)) {
      const avatars = scanVrmFiles(path.resolve(PROJECT_ROOT, "avatars"));
      if (avatars.length > 0) resolved = avatars[0].path;
    }
    if (!resolved || !fs.existsSync(resolved)) return null;
    return fs.readFileSync(resolved);
  });

  ipcMain.handle("get-default-vrm-path", () => {
    const avatars = scanVrmFiles(path.resolve(PROJECT_ROOT, "avatars"));
    return avatars.length > 0 ? avatars[0].path : null;
  });

  ipcMain.handle("list-avatars", () => {
    return scanVrmFiles(path.resolve(PROJECT_ROOT, "avatars"));
  });

  ipcMain.handle("list-animations", () => {
    const animDir = path.join(__dirname, "animations");
    if (!fs.existsSync(animDir)) return [];
    try {
      const files = fs.readdirSync(animDir);
      return files
        .filter((f) => f.endsWith(".vrma") || f.endsWith(".glb") || f.endsWith(".fbx"))
        .map((f) => ({
          filename: f,
          name: f.replace(/\.(vrma|glb|fbx)$/i, "").toLowerCase(),
          path: path.join(animDir, f),
          ext: path.extname(f).toLowerCase(),
        }));
    } catch {
      return [];
    }
  });

  ipcMain.handle("read-animation-file", (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath);
  });

  function runHfVoicesCli(args) {
    return new Promise((resolve) => {
      const pythonExe = path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe");
      const scriptPath = path.join(PROJECT_ROOT, "backend", "audio", "hf_voices.py");
      execFile(
        pythonExe,
        [scriptPath, ...args],
        { cwd: PROJECT_ROOT, windowsHide: true, timeout: 180000 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: (stderr || err.message || "").trim() });
            return;
          }
          try {
            resolve(JSON.parse(stdout.trim()));
          } catch {
            resolve({ ok: false, error: `Respuesta inválida: ${stdout}` });
          }
        }
      );
    });
  }

  ipcMain.handle("hf-list-voices", async () => {
    const [installed, catalog] = await Promise.all([
      runHfVoicesCli(["list"]),
      runHfVoicesCli(["catalog"]),
    ]);
    return {
      installed: installed.voices || [],
      catalog: catalog.catalog || [],
    };
  });

  ipcMain.handle("hf-download-voice", async (_e, target) => {
    if (!target || typeof target !== "string") {
      return { ok: false, error: "Especifica una voz o URL de Hugging Face." };
    }
    sendLog(`Descargando desde Hugging Face: ${target}...`);
    const result = await runHfVoicesCli(["download", target.trim()]);
    if (result.ok) {
      sendLog(`Descarga completada: ${result.label || result.filename || target}`);
    } else {
      sendLog(`Error descargando de HF: ${result.error}`);
    }
    return result;
  });
});

app.on("before-quit", () => {
  globalShortcut.unregisterAll();
  stopBackend();
});

app.on("window-all-closed", () => {
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});
