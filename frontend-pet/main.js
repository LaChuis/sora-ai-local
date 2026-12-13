const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { pathToFileURL } = require("url");
const { execFile, spawn } = require("child_process");
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen } = require("electron");

app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");

const PET_WIDTH = 460;
const PET_HEIGHT = 540;
const TASKBAR_MARGIN = 6;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SETTINGS_PATH = path.join(PROJECT_ROOT, "sora_settings.json");
const WS_TOKEN_PATH = path.join(PROJECT_ROOT, "runtime", "ws_token.txt");

// F1-02: el renderer no debe poder leer archivos arbitrarios del disco.
// Solo se permite el árbol del proyecto, los datos de usuario de Electron y
// carpetas que el usuario eligió explícitamente en un diálogo nativo.
const approvedReadRoots = new Set();

function isInsideRoot(target, root) {
  try {
    const rel = path.relative(path.resolve(root), path.resolve(target));
    if (!rel) return true;
    const normalized = process.platform === "win32" ? rel.toLowerCase() : rel;
    return !normalized.startsWith("..") && !path.isAbsolute(normalized);
  } catch {
    return false;
  }
}

function approveReadRoot(filePath) {
  if (!filePath) return;
  try {
    approvedReadRoots.add(path.dirname(path.resolve(filePath)));
  } catch {}
}

function isAllowedReadPath(filePath) {
  if (!filePath) return false;
  const roots = [PROJECT_ROOT, app.getPath("userData"), ...approvedReadRoots];
  return roots.some((root) => isInsideRoot(filePath, root));
}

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

function readWsToken() {
  if (process.env.SORA_WS_TOKEN) return process.env.SORA_WS_TOKEN.trim();
  try {
    return fs.readFileSync(WS_TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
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
    wsToken: readWsToken(),
    ollamaBaseUrl,
    defaultVoice,
    settings: s,
  };
}

const IMAGE_2D_EXTS = new Set([".png", ".webp", ".gif", ".jpg", ".jpeg"]);
const PACK_STATE_NAMES = [
  "idle",
  "talking",
  "blinking",
  "talking_blink",
  "happy",
  "thinking",
  "listening",
  "sleeping",
  "alert",
  "shy",
  "confused",
];

function formatAvatarLabel(filename) {
  return filename
    .replace(/\.model3\.json$/i, "")
    .replace(/\.(vrm|glb|fbx|blend|png|webp|gif|jpg|jpeg|json)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findFilesByExt(dir, exts, maxDepth = 4, depth = 0) {
  if (!dir || !fs.existsSync(dir) || depth > maxDepth) return [];
  const out = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...findFilesByExt(full, exts, maxDepth, depth + 1));
      } else if (exts.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
        out.push(full);
      }
    }
  } catch {}
  return out;
}

function findBlenderExecutable() {
  const candidates = ["blender"];
  if (process.platform === "win32") {
    const baseDirs = ["C:\\Program Files\\Blender Foundation", "C:\\Program Files (x86)\\Blender Foundation"];
    for (const bd of baseDirs) {
      try {
        if (!fs.existsSync(bd)) continue;
        const dirs = fs.readdirSync(bd, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => b.name.localeCompare(a.name));
        for (const d of dirs) {
          const exe = path.join(bd, d.name, "blender.exe");
          if (fs.existsSync(exe)) candidates.unshift(exe);
        }
      } catch {}
    }
  }
  return candidates;
}

function convertBlendToGlb(blendPath) {
  return new Promise((resolve) => {
    try {
      const stat = fs.statSync(blendPath);
      const cacheDir = path.resolve(PROJECT_ROOT, "avatars", "_blend_cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      const base = path.basename(blendPath, ".blend").replace(/[^\w.-]+/g, "_");
      const outGlb = path.join(cacheDir, `${base}_${Math.floor(stat.mtimeMs)}.glb`);
      if (fs.existsSync(outGlb) && fs.statSync(outGlb).size > 256) {
        resolve({ ok: true, glbPath: outGlb, cached: true });
        return;
      }

      const pyScript = [
        "import bpy, sys",
        "bpy.ops.wm.read_factory_settings(use_empty=True)",
        "bpy.ops.wm.open_mainfile(filepath=sys.argv[-2])",
        "bpy.ops.export_scene.gltf(filepath=sys.argv[-1], export_format='GLB', export_morph=True, export_skins=True, export_apply=True)",
      ].join("; ");

      const candidates = findBlenderExecutable();
      const tryNext = (idx) => {
        if (idx >= candidates.length) {
          resolve({
            ok: false,
            error: "No se encontró Blender CLI para convertir .blend automáticamente. Exporta a .glb/.fbx o instala Blender.",
          });
          return;
        }
        execFile(
          candidates[idx],
          ["--background", "--python-expr", pyScript, "--", blendPath, outGlb],
          { cwd: PROJECT_ROOT, windowsHide: true, timeout: 120000 },
          (err, _stdout, stderr) => {
            if (!err && fs.existsSync(outGlb) && fs.statSync(outGlb).size > 256) {
              resolve({ ok: true, glbPath: outGlb, cached: false });
            } else if (err && err.code === "ENOENT") {
              tryNext(idx + 1);
            } else {
              resolve({ ok: false, error: stderr || err?.message || "Fallo al exportar .blend a .glb" });
            }
          }
        );
      };
      tryNext(0);
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

function runUnityPackageExtractor(pkgPath, destDir) {
  return new Promise((resolve) => {
    const venvPython = path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe");
    const pythonExe = fs.existsSync(venvPython) ? venvPython : "python";
    const scriptPath = path.join(PROJECT_ROOT, "backend", "tools", "extract_unitypackage.py");
    execFile(
      pythonExe,
      [scriptPath, pkgPath, destDir],
      { cwd: PROJECT_ROOT, windowsHide: true, timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: stderr || err.message });
          return;
        }
        try {
          resolve(JSON.parse((stdout || "").trim()));
        } catch (parseErr) {
          resolve({ ok: false, error: parseErr.message });
        }
      }
    );
  });
}

function scanVrmFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  let results = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    // 1. Detectar si esta carpeta es un modelo Live2D Cubism (*.model3.json)
    const model3Entry = entries.find(
      (e) => e.isFile() && e.name.toLowerCase().endsWith(".model3.json")
    );
    if (model3Entry) {
      results.push({
        name: `${formatAvatarLabel(model3Entry.name)} (Live2D)`,
        filename: model3Entry.name,
        path: path.join(dir, model3Entry.name),
        kind: "live2d",
      });
      // Retornar sin descender a subcarpetas de texturas (*.8192, textures/, etc.)
      return results;
    }

    // 2. Detectar si esta carpeta es un Pack 2D (tiene avatar2d.json o idle.png/webp)
    const fileNames = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    const isUnityAssetsTree =
      path.basename(dir).toLowerCase() === "assets" ||
      entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith(".meta"));
    const hasPackJson = fileNames.has("avatar2d.json");
    const hasIdleSprite = PACK_STATE_NAMES.some((s) =>
      [".png", ".webp", ".gif"].some((ext) => fileNames.has(`${s}${ext}`))
    );

    if (hasPackJson || (hasIdleSprite && !isUnityAssetsTree && dir !== path.resolve(PROJECT_ROOT, "avatars"))) {
      const packTarget = hasPackJson ? path.join(dir, "avatar2d.json") : dir;
      results.push({
        name: `${formatAvatarLabel(path.basename(dir))} (2D Pack)`,
        filename: path.basename(dir),
        path: packTarget,
        kind: "2d",
      });
      return results;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "_blend_cache" || entry.name === "node_modules" || entry.name === ".git") continue;
        results = results.concat(scanVrmFiles(fullPath));
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === ".vrm") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D)`,
            filename: entry.name,
            path: fullPath,
            kind: "vrm",
          });
        } else if (ext === ".glb") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D GLB)`,
            filename: entry.name,
            path: fullPath,
            kind: "glb",
          });
        } else if (ext === ".fbx" && !entry.name.toLowerCase().includes("anim")) {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D FBX)`,
            filename: entry.name,
            path: fullPath,
            kind: "fbx",
          });
        } else if (ext === ".blend") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (Blender .blend)`,
            filename: entry.name,
            path: fullPath,
            kind: "blend",
          });
        } else if (IMAGE_2D_EXTS.has(ext) && !isUnityAssetsTree) {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (2D)`,
            filename: entry.name,
            path: fullPath,
            kind: "2d",
          });
        }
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
    backgroundColor: "#0d0f13",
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
  const posY = Math.round(workArea.y + workArea.height - PET_HEIGHT - TASKBAR_MARGIN);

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

  petWindow.setAlwaysOnTop(true, "floating");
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

  // Rastreo suave del cursor en toda la pantalla para que la mirada VTuber/3D siga el puntero con precisión
  let lastTrackedCursorX = -99999;
  let lastTrackedCursorY = -99999;
  let lastTrackedWinX = -99999;
  let lastTrackedWinY = -99999;
  const cursorTrackInterval = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
    try {
      const pt = screen.getCursorScreenPoint();
      const b = petWindow.getBounds();
      if (
        Math.abs(pt.x - lastTrackedCursorX) >= 2 ||
        Math.abs(pt.y - lastTrackedCursorY) >= 2 ||
        Math.abs(b.x - lastTrackedWinX) >= 2 ||
        Math.abs(b.y - lastTrackedWinY) >= 2
      ) {
        lastTrackedCursorX = pt.x;
        lastTrackedCursorY = pt.y;
        lastTrackedWinX = b.x;
        lastTrackedWinY = b.y;
        petWindow.webContents.send("cursor-screen-pos", {
          cursorX: pt.x,
          cursorY: pt.y,
          winX: b.x,
          winY: b.y,
          winW: b.width,
          winH: b.height,
        });
      }
    } catch {}
  }, 33);
  app.on("before-quit", () => clearInterval(cursorTrackInterval));

  ipcMain.on("move-pet-window", (_e, { dx, dy }) => {
    if (petWindow && !petWindow.isDestroyed()) {
      if (dropAnimInterval) {
        clearInterval(dropAnimInterval);
        dropAnimInterval = null;
      }
      const [curX, curY] = petWindow.getPosition();
      const display = screen.getDisplayNearestPoint({ x: curX, y: curY });
      const workArea = display.workArea;

      // El suelo físico es exactamente la barra de tareas de Windows (con margen de seguridad DPI)
      const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT - TASKBAR_MARGIN);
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
    const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT - TASKBAR_MARGIN);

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
      title: "Selecciona un modelo 3D (.vrm/.glb/.fbx/.blend), Live2D (.model3.json) o 2D (.png/.webp/.gif)",
      filters: [
        { name: "Todos los Avatares", extensions: ["vrm", "glb", "fbx", "blend", "png", "webp", "gif", "jpg", "json"] },
        { name: "Modelos 3D (VRM / GLB / FBX / Blender)", extensions: ["vrm", "glb", "fbx", "blend"] },
        { name: "Modelo Live2D (.model3.json)", extensions: ["json"] },
        { name: "Avatar 2D / PNGTuber", extensions: ["png", "webp", "gif", "jpg", "json"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return null;
    approveReadRoot(res.filePaths[0]);
    return res.filePaths[0];
  });

  ipcMain.handle("import-avatar-source", async (_e, mode = "folder") => {
    const avatarsRoot = path.resolve(PROJECT_ROOT, "avatars");
    fs.mkdirSync(avatarsRoot, { recursive: true });

    if (mode === "unitypackage") {
      const res = await dialog.showOpenDialog(controlWindow, {
        title: "Importar paquete Unity (.unitypackage)",
        filters: [{ name: "Unity Package", extensions: ["unitypackage"] }],
        properties: ["openFile"],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      const pkgPath = res.filePaths[0];
      approveReadRoot(pkgPath);
      const baseName = path.basename(pkgPath, path.extname(pkgPath)).trim() || `unity_${Date.now()}`;
      const destDir = path.join(avatarsRoot, baseName);
      const extracted = await runUnityPackageExtractor(pkgPath, destDir);
      if (!extracted.ok) return { ok: false, error: extracted.error };
      const found = scanVrmFiles(destDir);
      const bestPath = extracted.best || found[0]?.path;
      if (!bestPath) {
        return { ok: false, error: "El .unitypackage no contiene un modelo .vrm, .fbx, .glb o Live2D compatible." };
      }
      return {
        ok: true,
        path: bestPath,
        kind: found.find((f) => f.path === bestPath)?.kind || path.extname(bestPath).slice(1).toLowerCase(),
        name: formatAvatarLabel(path.basename(bestPath)),
        count: extracted.count,
      };
    }

    if (mode === "zip") {
      const res = await dialog.showOpenDialog(controlWindow, {
        title: "Importar paquete .zip de modelo Live2D, Unity (.unitypackage) o 2D",
        filters: [{ name: "Paquete ZIP", extensions: ["zip"] }],
        properties: ["openFile"],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      const zipPath = res.filePaths[0];
      const baseName = path.basename(zipPath, path.extname(zipPath)).trim() || `avatar_${Date.now()}`;
      const destDir = path.join(avatarsRoot, baseName);
      fs.mkdirSync(destDir, { recursive: true });

      const extractResult = await new Promise((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", "Expand-Archive -LiteralPath $env:SORA_SRC_ZIP -DestinationPath $env:SORA_DEST_DIR -Force"],
          {
            windowsHide: true,
            env: { ...process.env, SORA_SRC_ZIP: zipPath, SORA_DEST_DIR: destDir },
          },
          (err, _stdout, stderr) => {
            if (err) resolve({ ok: false, error: stderr || err.message });
            else resolve({ ok: true });
          }
        );
      });

      if (!extractResult.ok) return { ok: false, error: extractResult.error };

      // Si el .zip contiene un .unitypackage (ej. MesmerizerMiku.zip), desempaquetarlo automáticamente
      const unityPkgs = findFilesByExt(destDir, [".unitypackage"], 3);
      for (const pkg of unityPkgs) {
        const pkgBase = path.basename(pkg, ".unitypackage").trim() || "unpacked";
        await runUnityPackageExtractor(pkg, path.join(destDir, pkgBase));
      }

      const found = scanVrmFiles(destDir);
      if (!found.length) {
        return { ok: false, error: "No se encontró un modelo (.model3.json, .vrm, .fbx, .glb, avatar2d.json o imagen 2D) dentro del .zip." };
      }
      // Priorizar VRM > Live2D > GLB > FBX > 2D
      const priority = { vrm: 0, live2d: 1, glb: 2, fbx: 3, "2d": 4 };
      found.sort((a, b) => (priority[a.kind] ?? 9) - (priority[b.kind] ?? 9));
      return { ok: true, path: found[0].path, kind: found[0].kind, name: found[0].name, count: found.length };
    }

    // Modo carpeta (Live2D, Unity o Pack 2D)
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona la carpeta del modelo (Live2D con .model3.json, 3D o Pack 2D)",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const srcDir = res.filePaths[0];
    const folderName = path.basename(srcDir).trim() || `avatar_${Date.now()}`;
    const destDir = path.join(avatarsRoot, folderName);
    if (path.resolve(srcDir).toLowerCase() !== path.resolve(destDir).toLowerCase()) {
      fs.cpSync(srcDir, destDir, { recursive: true, force: true });
    }
    const found = scanVrmFiles(destDir);
    if (!found.length) {
      return { ok: false, error: "La carpeta seleccionada no contiene un modelo compatible (.model3.json, .vrm, .fbx, .glb o sprites 2D)." };
    }
    return { ok: true, path: found[0].path, kind: found[0].kind, name: found[0].name, count: found.length };
  });

  ipcMain.handle("load-3d-asset-info", async (_e, filePath) => {
    if (!filePath || !isAllowedReadPath(filePath) || !fs.existsSync(filePath)) return null;
    let resolvedFilePath = filePath;
    if (path.extname(filePath).toLowerCase() === ".blend") {
      const conv = await convertBlendToGlb(filePath);
      if (!conv.ok) {
        return { url: null, ext: ".blend", error: conv.error, textureMap: {}, materialMap: {} };
      }
      resolvedFilePath = conv.glbPath;
    }
    const modelDir = path.dirname(filePath);
    // Buscar raíz de paquete (subir hasta 4 niveles sin salir de avatars/) para indexar texturas y materiales
    let searchRoot = modelDir;
    const avatarsRoot = path.resolve(PROJECT_ROOT, "avatars");
    for (let i = 0; i < 4; i++) {
      const parent = path.dirname(searchRoot);
      if (parent && parent.startsWith(avatarsRoot) && parent !== avatarsRoot) {
        searchRoot = parent;
      } else {
        break;
      }
    }

    // Si hay un .unitypackage en searchRoot pero aún no existen archivos .meta, extraerlos una sola vez para resolver GUIDs
    let metaFiles = findFilesByExt(searchRoot, [".meta"], 6);
    if (!metaFiles.length) {
      const pkgFiles = findFilesByExt(searchRoot, [".unitypackage"], 2);
      if (pkgFiles.length) {
        const pkgBase = path.basename(pkgFiles[0], ".unitypackage").trim() || "unpacked";
        await runUnityPackageExtractor(pkgFiles[0], path.join(searchRoot, pkgBase));
        metaFiles = findFilesByExt(searchRoot, [".meta"], 6);
      }
    }

    const textureFiles = findFilesByExt(searchRoot, [".png", ".jpg", ".jpeg", ".webp", ".tga"], 6);
    const textureMap = {};
    const guidToTexUrl = {};
    for (const tf of textureFiles) {
      const base = path.basename(tf).toLowerCase();
      const url = pathToFileURL(tf).href;
      if (!textureMap[base]) textureMap[base] = url;
      const metaPath = `${tf}.meta`;
      if (fs.existsSync(metaPath)) {
        try {
          const metaTxt = fs.readFileSync(metaPath, "utf8");
          const m = metaTxt.match(/^guid:\s*([a-f0-9]+)/mi);
          if (m) guidToTexUrl[m[1].toLowerCase()] = url;
        } catch {}
      }
    }

    // Parsear materiales Unity (*.mat) para enlazar _MainTex (por GUID) y _Color
    const matFiles = findFilesByExt(searchRoot, [".mat"], 6);
    const materialMap = {};
    for (const mf of matFiles) {
      try {
        const txt = fs.readFileSync(mf, "utf8");
        const nameMatch = txt.match(/^\s*m_Name:\s*(.+)$/m);
        const matName = (nameMatch ? nameMatch[1].trim() : path.basename(mf, ".mat")).toLowerCase();
        const mainTexMatch = txt.match(/- _MainTex:\s*\r?\n\s*m_Texture:\s*\{[^}]*guid:\s*([a-f0-9]+)/i);
        const texGuid = mainTexMatch ? mainTexMatch[1].toLowerCase() : null;
        const colorMatch = txt.match(/- _Color:\s*\{r:\s*([\d.eE+-]+),\s*g:\s*([\d.eE+-]+),\s*b:\s*([\d.eE+-]+)/i);
        const color = colorMatch
          ? [parseFloat(colorMatch[1]), parseFloat(colorMatch[2]), parseFloat(colorMatch[3])]
          : [1, 1, 1];
        const fallbackTex = textureMap[`${matName}.png`] || textureMap[`${matName}.jpg`] || null;
        materialMap[matName] = {
          texUrl: (texGuid && guidToTexUrl[texGuid]) || fallbackTex,
          color,
        };
      } catch {}
    }

    return {
      url: pathToFileURL(resolvedFilePath).href,
      ext: path.extname(resolvedFilePath).toLowerCase(),
      textureMap,
      materialMap,
    };
  });

  ipcMain.handle("get-live2d-core-status", () => {
    const corePath = path.join(__dirname, "vendor", "live2dcubismcore.min.js");
    return {
      installed: fs.existsSync(corePath),
      path: corePath,
      url: pathToFileURL(corePath).href,
    };
  });

  ipcMain.handle("install-live2d-core", async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona live2dcubismcore.min.js (Live2D Cubism SDK for Web)",
      filters: [{ name: "JavaScript", extensions: ["js"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const src = res.filePaths[0];
    const vendorDir = path.join(__dirname, "vendor");
    fs.mkdirSync(vendorDir, { recursive: true });
    const dest = path.join(vendorDir, "live2dcubismcore.min.js");
    fs.copyFileSync(src, dest);
    return { ok: true, path: dest };
  });

  ipcMain.handle("load-live2d-model", (_e, filePath) => {
    if (!filePath || !isAllowedReadPath(filePath) || !fs.existsSync(filePath)) {
      return { ok: false, error: "Archivo .model3.json no encontrado." };
    }
    const corePath = path.join(__dirname, "vendor", "live2dcubismcore.min.js");
    const modelDir = path.dirname(filePath);
    const catalog = {
      paramLabels: {},
      vtubeMappings: [],
      extraExpressions: [],
      extraMotions: [],
      idleMotionFile: "",
    };

    try {
      const siblingFiles = fs.readdirSync(modelDir, { withFileTypes: true }).filter((e) => e.isFile());
      for (const entry of siblingFiles) {
        const lower = entry.name.toLowerCase();
        const full = path.join(modelDir, entry.name);
        if (lower.endsWith(".cdi3.json")) {
          try {
            const cdi = JSON.parse(fs.readFileSync(full, "utf8"));
            for (const p of cdi?.Parameters || []) {
              if (p?.Id && p?.Name) catalog.paramLabels[p.Id] = String(p.Name).trim();
            }
          } catch {}
        } else if (lower.endsWith(".vtube.json")) {
          try {
            const vts = JSON.parse(fs.readFileSync(full, "utf8"));
            if (vts?.FileReferences?.IdleAnimation) {
              catalog.idleMotionFile = String(vts.FileReferences.IdleAnimation);
            }
            for (const ps of vts?.ParameterSettings || []) {
              if (ps?.OutputLive2D) {
                catalog.vtubeMappings.push({
                  name: ps.Name || "",
                  input: ps.Input || "",
                  output: ps.OutputLive2D,
                  inMin: Number(ps.InputRangeLower ?? -1),
                  inMax: Number(ps.InputRangeUpper ?? 1),
                  outMin: Number(ps.OutputRangeLower ?? -1),
                  outMax: Number(ps.OutputRangeUpper ?? 1),
                });
              }
            }
          } catch {}
        } else if (lower.endsWith(".exp3.json")) {
          try {
            const expJson = JSON.parse(fs.readFileSync(full, "utf8"));
            const expName = entry.name.replace(/\.exp3\.json$/i, "").trim();
            if (Array.isArray(expJson?.Parameters) && expJson.Parameters.length > 0) {
              catalog.extraExpressions.push({
                name: expName,
                file: entry.name,
                parameters: expJson.Parameters.map((p) => ({
                  id: p.Id,
                  value: Number(p.Value) || 0,
                  blend: p.Blend || "Add",
                })),
              });
            }
          } catch {}
        } else if (lower.endsWith(".motion3.json")) {
          catalog.extraMotions.push({
            name: entry.name.replace(/\.motion3\.json$/i, "").trim(),
            file: entry.name,
            url: pathToFileURL(full).href,
          });
        }
      }
    } catch {}

    return {
      ok: true,
      path: filePath,
      url: pathToFileURL(filePath).href,
      coreInstalled: fs.existsSync(corePath),
      coreUrl: pathToFileURL(corePath).href,
      catalog,
    };
  });

  ipcMain.handle("load-2d-avatar", (_e, filePath) => {
    if (!filePath || !isAllowedReadPath(filePath) || !fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      const states = {};
      for (const s of PACK_STATE_NAMES) {
        for (const ext of [".png", ".webp", ".gif", ".jpg"]) {
          const candidate = path.join(filePath, `${s}${ext}`);
          if (fs.existsSync(candidate)) {
            states[s] = pathToFileURL(candidate).href;
            break;
          }
        }
      }
      return { type: "pack", path: filePath, states };
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".json") {
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
        const baseDir = path.dirname(filePath);
        const rawStates = raw.states || raw;
        const states = {};
        for (const [k, rel] of Object.entries(rawStates)) {
          if (typeof rel === "string") {
            const abs = path.isAbsolute(rel) ? rel : path.resolve(baseDir, rel);
            if (fs.existsSync(abs)) {
              states[k.toLowerCase()] = pathToFileURL(abs).href;
            }
          }
        }
        return { type: "pack", path: filePath, states };
      } catch {
        return null;
      }
    }

    if (IMAGE_2D_EXTS.has(ext)) {
      return { type: "single", path: filePath, url: pathToFileURL(filePath).href };
    }
    return null;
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
    if (!resolved || !isAllowedReadPath(resolved) || !fs.existsSync(resolved)) return null;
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
    if (!filePath || !isAllowedReadPath(filePath) || !fs.existsSync(filePath)) return null;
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
