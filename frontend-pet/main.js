const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { pathToFileURL } = require("url");
const { execFile, spawn } = require("child_process");
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, net: electronNet, screen, shell } = require("electron");
const parseUnityFacialPresets = require("./unity_face_presets");
const { SoraHubClient, validateExternalUpdateUrl } = require("./hub_client");
const { SoraAuthStore } = require("./auth_store");

app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.commandLine.appendSwitch("no-sandbox");

const PET_WIDTH = 460;
const PET_HEIGHT = 540;
const TASKBAR_MARGIN = 6;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SETTINGS_PATH = path.join(PROJECT_ROOT, "sora_settings.json");
const LOCAL_API_TOKEN_PATH = path.join(PROJECT_ROOT, "backend", "memory", "integrations", "api.token");

let petWindow = null;
// MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
// let extraPetWindows = new Map();
// let primaryPetSoraId = "";
const petDropIntervals = new WeakMap();
// const pendingSpeakResolvers = new Map();
let controlWindow = null;
let arcadeWindow = null;
let backendProc = null;
let apiStandaloneProc = null;
let ollamaProc = null;
let currentStyle = null;
let pendingDeepLinkUrl = null;

// function getAllPetWindows() { ... }
// function closeExtraPetWindows() { ... }
let petAllowedVisible = false;
const hubClient = new SoraHubClient(PROJECT_ROOT, (msg) => sendLog(msg));
const authStore = new SoraAuthStore({
  accountsPath: path.join(PROJECT_ROOT, "backend", "memory", "local_accounts.json"),
  profilePath: path.join(PROJECT_ROOT, "backend", "memory", "perfil_usuario.json"),
});

function buildCleanEnv(extraEnv = {}, unsetKeys = []) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of unsetKeys) {
    delete env[key];
  }
  return env;
}

function spawnHidden(executablePath, args = [], options = {}) {
  if (process.platform === "win32" && /\.(bat|cmd)$/i.test(executablePath)) {
    throw new Error(
      `No ejecutes ${executablePath} directamente. Usa el .exe real o cmd.exe /d /s /c.`
    );
  }
  const stdio =
    options.stdio && options.stdio !== "inherit"
      ? options.stdio
      : ["ignore", "pipe", "pipe"];
  if (Array.isArray(stdio) && stdio.includes("inherit")) {
    throw new Error("stdio no puede contener 'inherit' en Windows si se requiere CREATE_NO_WINDOW.");
  }
  return spawn(executablePath, args, {
    ...options,
    cwd: options.cwd,
    env: buildCleanEnv(options.env, options.unsetEnv),
    shell: false,
    detached: false,
    windowsHide: true,
    stdio,
  });
}

function getVenvPython() {
  const py = path.join(PROJECT_ROOT, ".venv", "Scripts", "python.exe");
  if (fs.existsSync(py)) return py;
  return "python";
}

function extractSoraDeepLink(argv = []) {
  return (argv || []).find((a) => typeof a === "string" && a.startsWith("sora://")) || null;
}

function handleSoraDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "sora:") return;
    const modId = parsed.searchParams.get("mod_id") || "";
    const payload = { url: rawUrl, action: parsed.hostname || "install", modId };
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
      controlWindow.webContents.send("hub-deep-link", payload);
    } else {
      pendingDeepLinkUrl = rawUrl;
    }
  } catch {}
}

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
    .replace(/\.(vrm|glb|gltf|fbx|blend|pmx|pmd|dae|obj|png|webp|gif|jpg|jpeg|json)$/i, "")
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
    const pythonExe = getVenvPython();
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

function scanVrmFiles(dir, inside3dAssetDir = false) {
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

    const MODEL_3D_EXTS = new Set([".vrm", ".glb", ".gltf", ".fbx", ".blend", ".pmx", ".pmd", ".dae", ".obj"]);
    const has3dModelHere =
      dir !== path.resolve(PROJECT_ROOT, "avatars") &&
      entries.some((e) => e.isFile() && MODEL_3D_EXTS.has(path.extname(e.name).toLowerCase()));
    const suppressLooseImages = inside3dAssetDir || has3dModelHere;

    // 2. Detectar si esta carpeta es un Pack 2D (tiene avatar2d.json o idle.png/webp)
    const fileNames = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
    const isUnityAssetsTree =
      path.basename(dir).toLowerCase() === "assets" ||
      entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith(".meta"));
    const hasPackJson = fileNames.has("avatar2d.json");
    const hasIdleSprite = PACK_STATE_NAMES.some((s) =>
      [".png", ".webp", ".gif"].some((ext) => fileNames.has(`${s}${ext}`))
    );

    if (!suppressLooseImages && (hasPackJson || (hasIdleSprite && !isUnityAssetsTree && dir !== path.resolve(PROJECT_ROOT, "avatars")))) {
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
        if (entry.name === "_blend_cache" || entry.name === "node_modules" || entry.name === ".git" || entry.name === "__MACOSX") continue;
        results = results.concat(scanVrmFiles(fullPath, suppressLooseImages));
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === ".vrm") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D)`,
            filename: entry.name,
            path: fullPath,
            kind: "vrm",
          });
        } else if (ext === ".pmx") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (MMD PMX)`,
            filename: entry.name,
            path: fullPath,
            kind: "pmx",
          });
        } else if (ext === ".pmd") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (MMD PMD)`,
            filename: entry.name,
            path: fullPath,
            kind: "pmd",
          });
        } else if (ext === ".glb" || ext === ".gltf") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D ${ext.slice(1).toUpperCase()})`,
            filename: entry.name,
            path: fullPath,
            kind: ext.slice(1),
          });
        } else if (ext === ".fbx" && !entry.name.toLowerCase().includes("anim")) {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D FBX)`,
            filename: entry.name,
            path: fullPath,
            kind: "fbx",
          });
        } else if (ext === ".dae") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D DAE)`,
            filename: entry.name,
            path: fullPath,
            kind: "dae",
          });
        } else if (ext === ".obj") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (3D OBJ)`,
            filename: entry.name,
            path: fullPath,
            kind: "obj",
          });
        } else if (ext === ".blend") {
          results.push({
            name: `${formatAvatarLabel(entry.name)} (Blender .blend)`,
            filename: entry.name,
            path: fullPath,
            kind: "blend",
          });
        } else if (IMAGE_2D_EXTS.has(ext) && !isUnityAssetsTree && !suppressLooseImages) {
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

function selectPreferredAvatar(found) {
  if (!Array.isArray(found) || found.length === 0) return null;

  // Algunos paquetes incluyen el mismo personaje como VRM y FBX. Preferimos
  // el FBX en ese caso: suele conservar más blendshapes (p. ej. Miku NT: 85
  // en FBX frente a 16 morph targets en su exportación VRM). Si no hay pareja,
  // conservamos la prioridad de formatos habitual.
  const baseName = (item) =>
    path.basename(item?.filename || item?.path || "")
      .replace(/\.(vrm|glb|gltf|fbx|blend|pmx|pmd|dae|obj|model3\.json)$/i, "")
      .trim()
      .toLowerCase();
  const pairedFbx = found.find(
    (item) =>
      item.kind === "fbx" &&
      found.some((other) => other.kind === "vrm" && baseName(other) === baseName(item))
  );
  if (pairedFbx) return pairedFbx;

  const priority = { vrm: 0, live2d: 1, glb: 2, gltf: 2, pmx: 2, fbx: 3, pmd: 3, dae: 4, blend: 4, obj: 5, "2d": 6 };
  return [...found].sort((a, b) => (priority[a.kind] ?? 9) - (priority[b.kind] ?? 9))[0];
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

function sendBootProgress(stage, progress, message, isError = false) {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("boot-progress", { stage, progress, message, isError });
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
  if (await checkOllamaUp()) {
    sendBootProgress("ollama", 20, "Ollama local conectado.");
    return true;
  }

  const { ollamaBaseUrl } = getRuntimeConfig();
  const localAppData = process.env.LOCALAPPDATA || "";
  const ollamaExe = path.join(localAppData, "Programs", "Ollama", "ollama.exe");
  const exe = fs.existsSync(ollamaExe) ? ollamaExe : "ollama";

  sendBootProgress("ollama", 12, "Iniciando servidor local de Ollama...");
  sendLog("Iniciando servidor local de Ollama...");
  try {
    let ollamaHost = "127.0.0.1:11434";
    try {
      ollamaHost = new URL(ollamaBaseUrl).host || ollamaHost;
    } catch {}
    const s = loadSettings();
    const ov = (s && typeof s.ollama_vram === "object" && s.ollama_vram) || {};
    const flashAttention = ov.flash_attention === false ? "0" : "1";
    const kvCacheType = String(ov.kv_cache_type || "q8_0");
    const maxLoadedModels = String(Number.isFinite(Number(ov.max_loaded_models)) ? Number(ov.max_loaded_models) : 1);
    const numParallel = String(Number.isFinite(Number(ov.num_parallel)) ? Number(ov.num_parallel) : 1);
    const gpuOverhead = String(
      Number.isFinite(Number(ov.gpu_overhead_bytes)) ? Number(ov.gpu_overhead_bytes) : 1073741824
    );
    ollamaProc = spawnHidden(exe, ["serve"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        OLLAMA_HOST: ollamaHost,
        OLLAMA_FLASH_ATTENTION: flashAttention,
        OLLAMA_KV_CACHE_TYPE: kvCacheType,
        OLLAMA_MAX_LOADED_MODELS: maxLoadedModels,
        OLLAMA_NUM_PARALLEL: numParallel,
        OLLAMA_GPU_OVERHEAD: gpuOverhead,
      },
      unsetEnv: ["OLLAMA_MAX_VRAM"],
    });
    ollamaProc.stdout?.on("data", () => {});
    ollamaProc.stderr?.on("data", () => {});
    ollamaProc.on("close", () => {
      ollamaProc = null;
    });
  } catch (err) {
    sendLog(`No se pudo iniciar Ollama: ${err.message}`);
    sendBootProgress("error", 12, `No se pudo iniciar Ollama: ${err.message}`, true);
    return false;
  }

  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    sendBootProgress("ollama", Math.min(22, 13 + i), "Esperando respuesta de Ollama...");
    if (await checkOllamaUp()) {
      sendLog(`Ollama activo en ${ollamaBaseUrl}.`);
      sendBootProgress("ollama", 24, "Ollama listo.");
      return true;
    }
  }
  sendLog(`Ollama no respondió a tiempo en ${ollamaBaseUrl}.`);
  sendBootProgress("error", 20, `Ollama no respondió a tiempo en ${ollamaBaseUrl}.`, true);
  return false;
}

function readAppPackageVersion() {
  try {
    const pkgPath = path.join(app.getAppPath(), "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg?.version) return String(pkg.version).trim();
    }
  } catch {}
  return app.getVersion() || "1.0.0";
}

function isAllowedIpcSender(event) {
  const frameUrl = event?.senderFrame?.url || "";
  if (!frameUrl) return false;
  try {
    const parsed = new URL(frameUrl);
    if (parsed.protocol === "file:" || parsed.protocol === "app:") return true;
    if (!app.isPackaged && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
      return true;
    }
  } catch {}
  return false;
}

function checkApiServerUp() {
  const port = process.env.SORA_API_PORT || "8766";
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/soras`, { timeout: 900 }, (res) => {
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

async function stopApiStandalone() {
  if (apiStandaloneProc && apiStandaloneProc.pid && !apiStandaloneProc.killed) {
    try {
      apiStandaloneProc.stdin?.end();
    } catch {}
    try {
      spawnHidden("C:\\Windows\\System32\\taskkill.exe", ["/F", "/T", "/PID", String(apiStandaloneProc.pid)], {
        stdio: "ignore",
      });
    } catch {}
    apiStandaloneProc = null;
    await new Promise((r) => setTimeout(r, 180));
  }
}

let apiStandaloneStartPromise = null;

async function startApiStandalone() {
  if (await checkApiServerUp()) return true;
  if (backendProc && !backendProc.killed) return false;
  if (apiStandaloneStartPromise) return apiStandaloneStartPromise;

  apiStandaloneStartPromise = (async () => {
    const pythonExe = getVenvPython();
    const apiPy = path.join(PROJECT_ROOT, "backend", "server", "api_standalone.py");
    if (pythonExe === "python" || !fs.existsSync(pythonExe) || !fs.existsSync(apiPy)) {
      return false;
    }

    if (!apiStandaloneProc || apiStandaloneProc.killed) {
      apiStandaloneProc = spawnHidden(pythonExe, ["-u", apiPy], {
        cwd: PROJECT_ROOT,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          PYTHONUNBUFFERED: "1",
          PYTHONIOENCODING: "utf-8",
          PYTHONUTF8: "1",
          ANONYMIZED_TELEMETRY: "false",
          NO_PROXY: "127.0.0.1,localhost,::1",
          SORA_USER_DATA_DIR: app.getPath("userData"),
          SORA_API_PORT: "8766",
        },
      });
      apiStandaloneProc.stdout?.on("data", () => {});
      apiStandaloneProc.stderr?.on("data", (d) => sendLog(String(d).trim()));
      apiStandaloneProc.on("close", () => {
        apiStandaloneProc = null;
      });
    }

    for (let i = 0; i < 120; i++) {
      if (await checkApiServerUp()) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  })();

  try {
    return await apiStandaloneStartPromise;
  } finally {
    apiStandaloneStartPromise = null;
  }
}

function stopBackend() {
  if (backendProc && backendProc.pid && !backendProc.killed) {
    try {
      backendProc.stdin?.end();
    } catch {}
    try {
      spawnHidden("C:\\Windows\\System32\\taskkill.exe", ["/F", "/T", "/PID", String(backendProc.pid)], {
        stdio: "ignore",
      });
    } catch {}
    backendProc = null;
  }
  sendStatus(false);
  sendBootProgress("stopped", 0, "Motor detenido.", false);
}

async function startBackend(opts) {
  await stopApiStandalone();
  const cfg = getRuntimeConfig();
  const isWsUp = await checkWsServerUp();
  if (backendProc || isWsUp) {
    sendLog(`Sora ya está en ejecución (servidor WebSocket activo en ${cfg.wsUrl}).`);
    sendStatus(true);
    sendBootProgress("ready", 100, "Sora lista para acompañarte.");
    petAllowedVisible = true;
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
    }
    return;
  }

  const voice = typeof opts === "string" ? opts : opts?.voice || cfg.defaultVoice;
  const wakeWordEnabled = typeof opts === "object" && opts?.wakeWordEnabled === false ? "0" : "1";
  const soraId = typeof opts === "object" && opts?.soraId ? String(opts.soraId) : "";

  sendBootProgress("ollama", 8, "Preparando entorno local de Sora...");
  const ok = await ensureOllama();
  if (!ok) {
    sendStatus(false);
    return;
  }

  const pythonExe = getVenvPython();
  const mainPy = path.join(PROJECT_ROOT, "backend", "main.py");

  if (pythonExe === "python" || !fs.existsSync(pythonExe)) {
    sendLog(`No se encontró Python del entorno virtual en .venv\\Scripts.`);
    sendBootProgress("error", 24, "No se encontró el entorno virtual .venv de Sora.", true);
    sendStatus(false);
    return;
  }

  sendBootProgress("spawn", 25, "Despertando núcleo neuronal y avatar...");
  sendLog(`Iniciando Sora (voz=${voice}, activacionPorNombre=${wakeWordEnabled})...`);
  backendProc = spawnHidden(pythonExe, ["-u", mainPy], {
    cwd: PROJECT_ROOT,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      PIPER_VOICE: voice,
      WAKE_WORD_ENABLED: wakeWordEnabled,
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
      ANONYMIZED_TELEMETRY: "false",
      NO_PROXY: "127.0.0.1,localhost,::1",
      SORA_USER_DATA_DIR: app.getPath("userData"),
      SORA_API_PORT: "8766",
      SORA_ACTIVE_ID: soraId,
    },
  });

  sendStatus(true);

  let stdoutBuffer = "";
  backendProc.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || "";
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("SORA_BOOT_STAGE:")) {
        const parts = line.split(":");
        const stage = parts[1] || "boot";
        const pct = Number(parts[2] || 50);
        const msg = parts.slice(3).join(":") || "Cargando...";
        sendBootProgress(stage, Number.isFinite(pct) ? pct : 50, msg, false);
        if (stage === "ready") {
          petAllowedVisible = true;
          if (petWindow && !petWindow.isDestroyed()) {
            petWindow.showInactive();
          }
        }
        continue;
      }
      sendLog(line);
    }
  });

  backendProc.stderr.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text) sendLog(text);
  });

  backendProc.on("close", (code) => {
    sendLog(`Backend finalizado (código ${code}).`);
    backendProc = null;
    sendStatus(false);
    if (code !== 0 && code !== null) {
      sendBootProgress("error", 0, `El motor terminó inesperadamente (código ${code}).`, true);
    }
  });
}

function readWindowState() {
  try {
    const p = path.join(app.getPath("userData"), "window_state.json");
    if (!fs.existsSync(p)) return null;
    const st = JSON.parse(fs.readFileSync(p, "utf8"));
    const w = Math.max(820, Number(st?.width) || 1040);
    const h = Math.max(580, Number(st?.height) || 700);
    if (typeof st?.x === "number" && typeof st?.y === "number") {
      const visible = screen.getAllDisplays().some((d) => {
        const a = d.workArea;
        return st.x < a.x + a.width - 80 && st.x + w > a.x + 80 && st.y < a.y + a.height - 80 && st.y + h > a.y + 40;
      });
      if (visible) return { width: w, height: h, x: Math.round(st.x), y: Math.round(st.y), maximized: Boolean(st.maximized) };
    }
    return { width: w, height: h, maximized: Boolean(st?.maximized) };
  } catch {
    return null;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const p = path.join(app.getPath("userData"), "window_state.json");
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(p, JSON.stringify({ ...bounds, maximized }), "utf8");
  } catch {}
}

function createControlWindow() {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.show();
    controlWindow.focus();
    return;
  }

  const savedWin = readWindowState();
  const winOpts = {
    width: savedWin?.width || 1040,
    height: savedWin?.height || 700,
    minWidth: 820,
    minHeight: 580,
    resizable: true,
    autoHideMenuBar: true,
    title: "Sora",
    backgroundColor: "#11141b",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
  if (typeof savedWin?.x === "number" && typeof savedWin?.y === "number") {
    winOpts.x = savedWin.x;
    winOpts.y = savedWin.y;
  }

  controlWindow = new BrowserWindow(winOpts);
  if (savedWin?.maximized) controlWindow.maximize();

  let winSaveTimer = null;
  const scheduleWinSave = () => {
    if (winSaveTimer) clearTimeout(winSaveTimer);
    winSaveTimer = setTimeout(() => saveWindowState(controlWindow), 250);
  };
  controlWindow.on("resize", scheduleWinSave);
  controlWindow.on("move", scheduleWinSave);
  controlWindow.on("close", () => saveWindowState(controlWindow));

  controlWindow.loadFile(path.join(__dirname, "control.html"));
  controlWindow.webContents.on("did-finish-load", async () => {
    const isUp = Boolean(backendProc && !backendProc.killed) || (await checkWsServerUp());
    sendStatus(isUp);
    if (pendingDeepLinkUrl) {
      const link = pendingDeepLinkUrl;
      pendingDeepLinkUrl = null;
      handleSoraDeepLink(link);
    }
  });
  controlWindow.on("closed", () => {
    controlWindow = null;
    if (arcadeWindow && !arcadeWindow.isDestroyed()) {
      arcadeWindow.close();
      arcadeWindow = null;
    }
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
    show: false,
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
    if (currentStyle?.vrmPath) {
      petWindow.webContents.send("pet-style-updated", currentStyle);
    }
  });
}

if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient("sora", process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient("sora");
}
pendingDeepLinkUrl = extractSoraDeepLink(process.argv);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    const deep = extractSoraDeepLink(commandLine);
    if (deep) handleSoraDeepLink(deep);
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
    }
    if (petAllowedVisible && petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
    }
  });
}

app.whenReady().then(() => {
  createPetWindow();
  createControlWindow();
  startApiStandalone().catch(() => {});

  globalShortcut.register("Alt+S", () => {
    if (petAllowedVisible && petWindow && !petWindow.isDestroyed()) {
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

  ipcMain.on("set-ignore-mouse", (event, ignore) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender) || petWindow;
    if (targetWin && !targetWin.isDestroyed()) {
      const ign = Boolean(ignore);
      targetWin.setIgnoreMouseEvents(ign, { forward: true });
      if (!ign) {
        targetWin.focus();
      }
    }
  });

  // Rastreo suave del cursor en toda la pantalla para que la mirada VTuber/3D siga el puntero con precisión
  const cursorTrackedState = new WeakMap();
  const cursorTrackInterval = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
    const pt = screen.getCursorScreenPoint();
    try {
      const b = petWindow.getBounds();
      const prev = cursorTrackedState.get(petWindow) || { x: -99999, y: -99999, wx: -99999, wy: -99999 };
      if (
        Math.abs(pt.x - prev.x) >= 2 ||
        Math.abs(pt.y - prev.y) >= 2 ||
        Math.abs(b.x - prev.wx) >= 2 ||
        Math.abs(b.y - prev.wy) >= 2
      ) {
        cursorTrackedState.set(petWindow, { x: pt.x, y: pt.y, wx: b.x, wy: b.y });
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

  ipcMain.on("move-pet-window", (event, { dx, dy }) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender) || petWindow;
    if (targetWin && !targetWin.isDestroyed()) {
      const oldInt = petDropIntervals.get(targetWin);
      if (oldInt) {
        clearInterval(oldInt);
        petDropIntervals.delete(targetWin);
      }
      const [curX, curY] = targetWin.getPosition();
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

      targetWin.setPosition(Math.round(targetX), Math.round(targetY));
    }
  });

  ipcMain.on("release-pet-window", (event) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender) || petWindow;
    if (!targetWin || targetWin.isDestroyed()) return;
    const oldInt = petDropIntervals.get(targetWin);
    if (oldInt) {
      clearInterval(oldInt);
      petDropIntervals.delete(targetWin);
    }

    const [curX, curY] = targetWin.getPosition();
    const display = screen.getDisplayNearestPoint({ x: curX, y: curY });
    const workArea = display.workArea;
    const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT - TASKBAR_MARGIN);

    // Si ya está apoyada en la barra de tareas, asegurar posición exacta y salir
    if (curY >= floorY) {
      targetWin.setPosition(curX, floorY);
      return;
    }

    // Si fue levantada en el aire, cae por gravedad con rebote elástico hacia la barra de tareas
    let y = curY;
    let vy = 0;
    const gravity = 2.4;
    const bounceCoeff = 0.28;
    let bounces = 0;

    const animInt = setInterval(() => {
      if (!targetWin || targetWin.isDestroyed()) {
        clearInterval(animInt);
        petDropIntervals.delete(targetWin);
        return;
      }

      vy += gravity;
      y += vy;

      if (y >= floorY) {
        y = floorY;
        if (Math.abs(vy) > 6 && bounces < 2) {
          vy = -vy * bounceCoeff;
          bounces++;
          targetWin.webContents.send("pet-landed", { impact: Math.min(1.0, Math.abs(vy) / 12) });
        } else {
          clearInterval(animInt);
          petDropIntervals.delete(targetWin);
          targetWin.setPosition(curX, floorY);
          targetWin.webContents.send("pet-landed", { impact: 1.0 });
          return;
        }
      }
      targetWin.setPosition(curX, Math.round(y));
    }, 16);
    petDropIntervals.set(targetWin, animInt);
  });

  // MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
  /*
  ipcMain.on("pet-speak-done", (_e, data = {}) => {
    const token = String(data?.token || "");
    const resolver = pendingSpeakResolvers.get(token);
    if (resolver) {
      pendingSpeakResolvers.delete(token);
      resolver();
    }
  });

  ipcMain.handle("room-open-pets", async (event, members = []) => {
    if (!isAllowedIpcSender(event)) return { ok: false, error: "Remitente IPC no autorizado." };
    const cleanMembers = Array.isArray(members) ? members.slice(0, 3) : [];
    if (cleanMembers.length < 2) return { ok: false, error: "Se requieren al menos 2 Soras." };

    const keepIds = new Set(cleanMembers.slice(1).map((m) => String(m.id)));
    for (const [sid, win] of extraPetWindows.entries()) {
      if (!keepIds.has(sid)) {
        try {
          if (win && !win.isDestroyed()) win.close();
        } catch {}
        extraPetWindows.delete(sid);
      }
    }

    petAllowedVisible = true;
    const { workArea } = screen.getPrimaryDisplay();
    const floorY = Math.round(workArea.y + workArea.height - PET_HEIGHT - TASKBAR_MARGIN);
    const stepX = Math.round(PET_WIDTH * 0.68);
    const rightX = Math.round(workArea.x + workArea.width - PET_WIDTH - 16);

    const first = cleanMembers[0];
    primaryPetSoraId = String(first.id);
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.setPosition(rightX, floorY);
      petWindow.showInactive();
      const firstStyle = { vrmPath: first.vrm_path || first.vrmPath || "", soraName: first.name || "Sora" };
      currentStyle = { ...(currentStyle || {}), ...firstStyle };
      petWindow.webContents.send("pet-style-updated", firstStyle);
    }

    for (let i = 1; i < cleanMembers.length; i++) {
      const m = cleanMembers[i];
      const sid = String(m.id);
      const posX = Math.max(workArea.x, rightX - i * stepX);
      let win = extraPetWindows.get(sid);
      const mStyle = { vrmPath: m.vrm_path || m.vrmPath || "", soraName: m.name || "Sora" };

      if (!win || win.isDestroyed()) {
        win = new BrowserWindow({
          width: PET_WIDTH,
          height: PET_HEIGHT,
          x: posX,
          y: floorY,
          show: true,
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
        win.setAlwaysOnTop(true, "floating");
        win.setIgnoreMouseEvents(true, { forward: true });
        win.loadFile(path.join(__dirname, "index.html"), {
          query: { soraId: sid, primary: "0", soraName: m.name || "Sora" },
        });
        win.webContents.once("did-finish-load", () => {
          if (win && !win.isDestroyed()) {
            win.webContents.send("pet-style-updated", mStyle);
          }
        });
        win.on("closed", () => {
          if (extraPetWindows.get(sid) === win) extraPetWindows.delete(sid);
        });
        extraPetWindows.set(sid, win);
      } else {
        win.setPosition(posX, floorY);
        win.showInactive();
        win.webContents.send("pet-style-updated", mStyle);
      }
    }
    return { ok: true, count: cleanMembers.length };
  });

  ipcMain.handle("room-close-pets", (event) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    closeExtraPetWindows();
    return { ok: true };
  });

  ipcMain.handle("room-dispatch-turn", async (event, turn = {}) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    const sid = String(turn.sora_id || turn.soraId || "");
    const targetWin = sid && extraPetWindows.has(sid) ? extraPetWindows.get(sid) : petWindow;
    if (!targetWin || targetWin.isDestroyed()) return { ok: false };

    const token = `spk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const waitPromise = new Promise((resolve) => {
      const t = setTimeout(() => {
        pendingSpeakResolvers.delete(token);
        resolve();
      }, 15000);
      pendingSpeakResolvers.set(token, () => {
        clearTimeout(t);
        resolve();
      });
    });

    targetWin.showInactive();
    targetWin.webContents.send("ws-send", {
      accion: "sora_room_speak",
      turnToken: token,
      visualState: turn.visual_state || turn.visualState || "hablando",
      texto: turn.text || turn.texto || "",
      audioBase64: turn.audio_base64 || turn.audioBase64 || "",
      soraName: turn.sora_name || turn.soraName || "",
    });
    await waitPromise;
    return { ok: true };
  });
  */

  ipcMain.on("set-pet-visible", (_e, visible) => {
    petAllowedVisible = Boolean(visible);
    if (!petWindow || petWindow.isDestroyed()) return;
    if (petAllowedVisible) {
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
        const pythonExe = getVenvPython();
        if (pythonExe !== "python" && fs.existsSync(pythonExe)) {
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
      title: "Selecciona un modelo 3D (.vrm/.pmx/.pmd/.glb/.gltf/.fbx/.dae/.obj/.blend), Live2D (.model3.json) o 2D",
      filters: [
        { name: "Todos los Avatares", extensions: ["vrm", "pmx", "pmd", "glb", "gltf", "fbx", "dae", "obj", "blend", "png", "webp", "gif", "jpg", "json"] },
        { name: "Modelos 3D (VRM / PMX / PMD / GLB / GLTF / FBX / DAE / OBJ / Blender)", extensions: ["vrm", "pmx", "pmd", "glb", "gltf", "fbx", "dae", "obj", "blend"] },
        { name: "Modelos MMD (PMX / PMD)", extensions: ["pmx", "pmd"] },
        { name: "Modelo Live2D (.model3.json)", extensions: ["json"] },
        { name: "Avatar 2D / PNGTuber", extensions: ["png", "webp", "gif", "jpg", "json"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return null;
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
      const baseName = path.basename(pkgPath, path.extname(pkgPath)).trim() || `unity_${Date.now()}`;
      const destDir = path.join(avatarsRoot, baseName);
      const extracted = await runUnityPackageExtractor(pkgPath, destDir);
      if (!extracted.ok) return { ok: false, error: extracted.error };
      const found = scanVrmFiles(destDir);
      const preferred = selectPreferredAvatar(found);
      const bestPath = preferred?.path || extracted.best;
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
        return { ok: false, error: "No se encontró un modelo (.vrm, .pmx, .pmd, .glb, .gltf, .fbx, .dae, .obj, .model3.json o 2D) dentro del .zip." };
      }
      const preferred = selectPreferredAvatar(found);
      return { ok: true, path: preferred.path, kind: preferred.kind, name: preferred.name, count: found.length };
    }

    // Modo carpeta (Live2D, MMD, Unity o Pack 2D)
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona la carpeta del modelo (VRM, MMD PMX/PMD, FBX, Live2D o 2D)",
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
      return { ok: false, error: "La carpeta seleccionada no contiene un modelo compatible (.vrm, .pmx, .pmd, .glb, .fbx, .dae, .obj, .model3.json o sprites 2D)." };
    }
    const preferred = selectPreferredAvatar(found);
    return { ok: true, path: preferred.path, kind: preferred.kind, name: preferred.name, count: found.length };
  });

  ipcMain.handle("load-3d-asset-info", async (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return null;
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

    const textureFiles = findFilesByExt(
      searchRoot,
      [".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp", ".gif", ".tif", ".tiff", ".dds", ".spa", ".sph"],
      6
    );
    const textureMap = {};
    const textureRelMap = {};
    const guidToTexUrl = {};
    for (const tf of textureFiles) {
      const base = path.basename(tf).toLowerCase();
      const relFromModel = path.relative(modelDir, tf).replace(/\\/g, "/").toLowerCase();
      const relFromRoot = path.relative(searchRoot, tf).replace(/\\/g, "/").toLowerCase();
      const url = pathToFileURL(tf).href;
      if (!textureMap[base]) textureMap[base] = url;
      if (relFromModel && !relFromModel.startsWith("..") && !textureRelMap[relFromModel]) {
        textureRelMap[relFromModel] = url;
      }
      if (relFromRoot && !relFromRoot.startsWith("..") && !textureRelMap[relFromRoot]) {
        textureRelMap[relFromRoot] = url;
      }
      const metaPath = `${tf}.meta`;
      if (fs.existsSync(metaPath)) {
        try {
          const metaTxt = fs.readFileSync(metaPath, "utf8");
          const m = metaTxt.match(/^guid:\s*([a-f0-9]+)/mi);
          if (m) guidToTexUrl[m[1].toLowerCase()] = url;
        } catch {}
      }
    }

    let mtlUrl = null;
    if (path.extname(resolvedFilePath).toLowerCase() === ".obj") {
      const sameStemMtl = resolvedFilePath.replace(/\.obj$/i, ".mtl");
      if (fs.existsSync(sameStemMtl)) {
        mtlUrl = pathToFileURL(sameStemMtl).href;
      } else {
        const mtls = findFilesByExt(modelDir, [".mtl"], 2);
        if (mtls.length) mtlUrl = pathToFileURL(mtls[0]).href;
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

    const facePresets = parseUnityFacialPresets(searchRoot, filePath);

    return {
      url: pathToFileURL(resolvedFilePath).href,
      ext: path.extname(resolvedFilePath).toLowerCase(),
      textureMap,
      textureRelMap,
      mtlUrl,
      materialMap,
      facePresets,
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
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: "Archivo .model3.json no encontrado." };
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
    if (!filePath || !fs.existsSync(filePath)) return null;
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
      const pythonExe = getVenvPython();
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
      rvcModels: installed.rvc_models || [],
      audioRefs: installed.audio_refs || [],
      kokoroInstalled: Boolean(installed.kokoro_installed),
      catalog: catalog.catalog || [],
    };
  });

  ipcMain.handle("import-voice-asset", async (_e, kind = "rvc") => {
    if (kind === "ref_audio") {
      const res = await dialog.showOpenDialog(controlWindow, {
        title: "Selecciona audio limpio de personaje (6-10s .wav/.mp3/.flac sin música)",
        filters: [{ name: "Audio de Referencia", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }],
        properties: ["openFile"],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      const src = res.filePaths[0];
      const destDir = path.join(PROJECT_ROOT, "backend", "models", "audio_refs");
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, path.basename(src));
      if (path.resolve(src).toLowerCase() !== path.resolve(dest).toLowerCase()) {
        fs.copyFileSync(src, dest);
      }
      return { ok: true, filename: path.basename(dest), path: dest };
    }

    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona modelo RVC v2 (.pth y opcionalmente su .index)",
      filters: [{ name: "Modelo RVC v2 (.pth / .index)", extensions: ["pth", "index"] }],
      properties: ["openFile", "multiSelections"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const destDir = path.join(PROJECT_ROOT, "backend", "models", "rvc");
    fs.mkdirSync(destDir, { recursive: true });
    let pthPath = "";
    let indexPath = "";
    for (const src of res.filePaths) {
      const dest = path.join(destDir, path.basename(src));
      if (path.resolve(src).toLowerCase() !== path.resolve(dest).toLowerCase()) {
        fs.copyFileSync(src, dest);
      }
      if (dest.toLowerCase().endsWith(".pth")) pthPath = dest;
      if (dest.toLowerCase().endsWith(".index")) indexPath = dest;
    }
    return { ok: true, pthPath, indexPath, count: res.filePaths.length };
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

  function runPersonalityCli(cmd, stdinJson = null) {
    return new Promise((resolve) => {
      const pythonExe = getVenvPython();
      const scriptPath = path.join(PROJECT_ROOT, "backend", "memory", "personality_store.py");
      const proc = execFile(
        pythonExe,
        [scriptPath, cmd],
        { cwd: PROJECT_ROOT, windowsHide: true, timeout: 10000 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: (stderr || err.message || "").trim() });
            return;
          }
          try {
            resolve({ ok: true, data: JSON.parse(stdout.trim()) });
          } catch {
            resolve({ ok: false, error: stdout || "Respuesta inválida de personality_store" });
          }
        }
      );
      if (stdinJson !== null && proc.stdin) {
        proc.stdin.write(JSON.stringify(stdinJson));
        proc.stdin.end();
      }
    });
  }

  ipcMain.handle("get-personality", async () => {
    return await runPersonalityCli("get");
  });

  ipcMain.handle("save-personality", async (_e, patch) => {
    return await runPersonalityCli("update", patch || {});
  });

  ipcMain.handle("apply-personality-pack", async (_e, manifest) => {
    return await runPersonalityCli("apply_pack", manifest || {});
  });

  ipcMain.handle("update-pet-theme", (_e, themeTokens) => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.webContents.send("pet-style-updated", { themeTokens });
    }
    return { ok: true };
  });

  ipcMain.on("set-window-theme", (event, mode) => {
    if (!isAllowedIpcSender(event)) return;
    nativeTheme.themeSource = mode === "light" ? "light" : "dark";
  });

  ipcMain.handle("hub-status", async () => {
    return await hubClient.getStatus(readSettingsFile());
  });

  ipcMain.handle("hub-login", async () => {
    return await hubClient.loginWithPkce(readSettingsFile());
  });

  ipcMain.handle("hub-logout", () => {
    hubClient.clearSession();
    return { ok: true };
  });

  ipcMain.handle("hub-browse", async (_e, filters = {}) => {
    return await hubClient.browseCatalog(readSettingsFile(), filters);
  });

  ipcMain.handle("hub-install", async (_e, modIdOrSlug) => {
    return await hubClient.installStarterOrRemotePack(readSettingsFile(), modIdOrSlug);
  });

  ipcMain.handle("hub-sync", async () => {
    return await hubClient.syncLibrary(readSettingsFile());
  });

  ipcMain.handle("hub-list-installed", () => {
    return hubClient.listInstalledPacks();
  });

  ipcMain.handle("hub-read-pack", (_e, slug) => {
    return hubClient.readPackManifest(slug);
  });

  ipcMain.handle("hub-remove-pack", (_e, slug) => {
    return hubClient.removeInstalledPack(slug);
  });

  ipcMain.handle("hub-import-pack", async () => {
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Importar paquete Sora Hub (.json) o CharacterCard v3",
      filters: [{ name: "Paquetes Sora / JSON", extensions: ["json"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    try {
      return hubClient.importLocalManifest(res.filePaths[0]);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("hub-export-personality", async (_e, titleInput = "") => {
    const cur = await runPersonalityCli("get");
    if (!cur.ok || !cur.data) return { ok: false, error: cur.error || "No se pudo leer personalidad." };
    const manifest = hubClient.buildExportPackFromPersonality(cur.data, titleInput);
    const res = await dialog.showSaveDialog(controlWindow, {
      title: "Guardar pack Sora para compartir o subir a Sora Hub",
      defaultPath: path.join(PROJECT_ROOT, "backend", "packs", `${manifest.slug}.sora-pack.json`),
      filters: [{ name: "Sora Pack JSON", extensions: ["json"] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(manifest, null, 2), "utf8");
    return { ok: true, path: res.filePath, slug: manifest.slug };
  });

  ipcMain.handle("hub-open-web", (_e, subPath = "") => {
    const { webBaseUrl } = hubClient.getUrls(readSettingsFile());
    const target = subPath ? `${webBaseUrl}${subPath.startsWith("/") ? "" : "/"}${subPath}` : webBaseUrl;
    shell.openExternal(target);
    return { ok: true, url: target };
  });

  ipcMain.handle("app-check-server-version", async (event) => {
    if (!isAllowedIpcSender(event)) {
      return {
        status: "offline",
        currentVersion: readAppPackageVersion(),
        latestVersion: null,
        minSupportedVersion: null,
        mandatory: false,
        forceUpdate: false,
        downloadUrl: null,
        sha256: null,
        notes: "",
        error: "Remitente IPC no autorizado",
      };
    }
    const currentVersion = readAppPackageVersion();
    return await hubClient.checkAppUpdate(readSettingsFile(), currentVersion, {
      fetchImpl: electronNet.fetch.bind(electronNet),
      timeoutMs: 2500,
    });
  });

  ipcMain.handle("open-external-url", async (event, rawUrl) => {
    if (!isAllowedIpcSender(event)) {
      return { ok: false, error: "Remitente IPC no autorizado." };
    }
    const check = validateExternalUpdateUrl(rawUrl);
    if (!check.ok) return check;
    await shell.openExternal(check.url);
    return { ok: true };
  });

  ipcMain.handle("pick-vrm-only", async (event) => {
    if (!isAllowedIpcSender(event)) return { ok: false, error: "No autorizado" };
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Selecciona un modelo 3D (.vrm)",
      filters: [{ name: "Modelo VRM", extensions: ["vrm"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const picked = res.filePaths[0];
    if (path.extname(picked).toLowerCase() !== ".vrm") {
      return { ok: false, error: "Solo se permiten archivos .vrm." };
    }
    return { ok: true, path: picked };
  });

  ipcMain.handle("soras-api", async (event, req = {}) => {
    if (!isAllowedIpcSender(event)) {
      return { ok: false, status: 403, error: "Remitente IPC no autorizado." };
    }
    const method = String(req.method || "GET").toUpperCase();
    const ep = String(req.path || "/soras").startsWith("/") ? String(req.path) : `/${req.path}`;
    const apiPort = process.env.SORA_API_PORT || "8766";
    const url = `http://127.0.0.1:${apiPort}${ep}`;
    try {
      const fetchOpts = {
        method,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
      };
      if (req.body !== undefined && method !== "GET" && method !== "DELETE") {
        fetchOpts.body = JSON.stringify(req.body);
      }
      const res = await electronNet.fetch(url, fetchOpts);
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return { ok: res.ok, status: res.status, data, error: res.ok ? null : data.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, status: 0, data: {}, error: err?.message || "Backend Sora no disponible" };
    }
  });

  ipcMain.handle("integrations-api", async (event, req = {}) => {
    if (!isAllowedIpcSender(event)) {
      return { ok: false, status: 403, error: "Remitente IPC no autorizado." };
    }
    const method = String(req.method || "GET").toUpperCase();
    const ep = String(req.path || "/integrations").startsWith("/") ? String(req.path) : `/${req.path}`;
    const apiPort = process.env.SORA_API_PORT || "8766";
    const url = `http://127.0.0.1:${apiPort}${ep}`;
    let token = "";
    try {
      token = fs.readFileSync(LOCAL_API_TOKEN_PATH, "utf8").trim();
    } catch {}
    if (!token) {
      return { ok: false, status: 0, data: {}, error: "Token local no disponible. Inicia el motor de Sora." };
    }
    try {
      const fetchOpts = {
        method,
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Sora-Token": token },
      };
      if (req.body !== undefined && method !== "GET" && method !== "DELETE") {
        fetchOpts.body = JSON.stringify(req.body);
      }
      const res = await electronNet.fetch(url, fetchOpts);
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return { ok: res.ok, status: res.status, data, error: res.ok ? null : data.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, status: 0, data: {}, error: err?.message || "Backend Sora no disponible" };
    }
  });

  ipcMain.handle("pick-sora-import-file", async (event) => {
    if (!isAllowedIpcSender(event)) return { ok: false, error: "Remitente IPC no autorizado." };
    const res = await dialog.showOpenDialog(controlWindow, {
      title: "Importar personalidad o paquete Sora (.sora.json / .sorapack)",
      filters: [{ name: "Archivos Sora", extensions: ["json", "sorapack"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    return { ok: true, filePath: res.filePaths[0] };
  });

  ipcMain.handle("save-sora-export-file", async (event, opts = {}) => {
    if (!isAllowedIpcSender(event)) return { ok: false, error: "Remitente IPC no autorizado." };
    const fmt = opts.format === "sorapack" ? "sorapack" : "sora.json";
    const defaultName = String(opts.defaultFilename || (fmt === "sorapack" ? "sora.sorapack" : "sora.sora.json"));
    const res = await dialog.showSaveDialog(controlWindow, {
      title: fmt === "sorapack" ? "Guardar paquete .sorapack firmado" : "Guardar personalidad .sora.json firmada",
      defaultPath: path.join(app.getPath("documents"), defaultName),
      filters: [
        fmt === "sorapack"
          ? { name: "Sora Pack (.sorapack)", extensions: ["sorapack"] }
          : { name: "Sora Persona (.sora.json)", extensions: ["json"] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };

    const apiPort = process.env.SORA_API_PORT || "8766";
    const soraId = encodeURIComponent(String(opts.soraId || ""));
    try {
      const resp = await electronNet.fetch(`http://127.0.0.1:${apiPort}/soras/${soraId}/export-sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          format: fmt,
          payload: opts.payload,
          audit_edits: opts.audit_edits || {},
          output_path: res.filePath,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.ok) {
        return { ok: false, error: data?.error || `HTTP ${resp.status}` };
      }
      return { ok: true, filePath: res.filePath, data };
    } catch (err) {
      return { ok: false, error: err?.message || "Error al firmar exportación" };
    }
  });

  ipcMain.handle("open-arcade-window", async (event, opts = {}) => {
    if (!isAllowedIpcSender(event)) return { ok: false, error: "Remitente IPC no autorizado." };
    const gameId = String(opts.gameId || "minesweeper").trim().toLowerCase();
    const soraId = String(opts.soraId || "").trim();
    const soraName = String(opts.soraName || "Sora").trim();
    const theme = opts.theme === "light" ? "light" : "dark";
    const apiPort = process.env.SORA_API_PORT || "8766";

    try {
      const resp = await electronNet.fetch(`http://127.0.0.1:${apiPort}/system/flags`);
      if (resp.ok) {
        const flags = await resp.json();
        if (!flags?.sections?.minijuegos) {
          return { ok: false, code: "FEATURE_DISABLED", error: "Sección Minijuegos desactivada." };
        }
        if (!flags?.games?.[gameId]) {
          return { ok: false, code: "FEATURE_DISABLED", error: `Juego '${gameId}' desactivado.` };
        }
      }
    } catch {
      // Si standalone no responde aún, arcade.html volverá a comprobar al cargar
    }

    const launchPayload = { gameId, soraId, soraName, theme };
    if (arcadeWindow && !arcadeWindow.isDestroyed()) {
      arcadeWindow.show();
      arcadeWindow.focus();
      arcadeWindow.webContents.send("arcade-launch", launchPayload);
      return { ok: true, reused: true };
    }

    arcadeWindow = new BrowserWindow({
      width: 560,
      height: 650,
      minWidth: 460,
      minHeight: 520,
      frame: false,
      resizable: true,
      alwaysOnTop: false,
      title: "Sora Arcade",
      backgroundColor: "#0b0e17",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    arcadeWindow.loadFile(path.join(__dirname, "arcade.html"), {
      query: { gameId, soraId, soraName, theme },
    });
    arcadeWindow.on("closed", () => {
      arcadeWindow = null;
    });
    return { ok: true, reused: false };
  });

  ipcMain.handle("arcade-window-action", (event, action) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    if (!arcadeWindow || arcadeWindow.isDestroyed()) return { ok: false };
    if (action === "close") {
      arcadeWindow.close();
      return { ok: true };
    }
    if (action === "minimize") {
      arcadeWindow.minimize();
      return { ok: true };
    }
    if (action === "toggle-pin") {
      const nextPin = !arcadeWindow.isAlwaysOnTop();
      arcadeWindow.setAlwaysOnTop(nextPin, "floating");
      return { ok: true, pinned: nextPin };
    }
    return { ok: false };
  });

  ipcMain.on("arcade-visual-state", (event, data = {}) => {
    if (!isAllowedIpcSender(event)) return;
    if (petWindow && !petWindow.isDestroyed() && data?.estado) {
      petWindow.webContents.send("ws-send", {
        accion: "estado_visual",
        estado: String(data.estado),
      });
    }
  });

  ipcMain.handle("trigger-pet-birth", (event, payload = {}) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    petAllowedVisible = true;
    if (payload.vrmPath) {
      currentStyle = { ...(currentStyle || {}), vrmPath: payload.vrmPath };
    }
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
      if (payload.vrmPath) {
        petWindow.webContents.send("pet-style-updated", { vrmPath: payload.vrmPath });
      }
      petWindow.webContents.send("ws-send", {
        accion: "sora_birth_greeting",
        visualState: payload.visualState || "saludo",
        texto: payload.texto || "",
        audioBase64: payload.audioBase64 || "",
      });
    }
    return { ok: true };
  });

  ipcMain.handle("auth-get-session", () => {
    return authStore.getSessionSnapshot();
  });

  ipcMain.handle("auth-register", (_e, payload) => {
    return authStore.register(payload);
  });

  ipcMain.handle("auth-login", (_e, payload) => {
    return authStore.login(payload);
  });

  ipcMain.handle("auth-login-hub", async (_e, opts = {}) => {
    const remember = opts?.remember !== false;
    const hubRes = await hubClient.loginWithPkce(readSettingsFile());
    if (!hubRes || !hubRes.ok || !hubRes.user) {
      return { ok: false, error: hubRes?.error || "No se pudo completar el inicio con Sora Hub." };
    }
    return authStore.loginWithHubUser(hubRes.user, remember);
  });

  ipcMain.handle("sora-ensure-standalone-api", async (event) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    const ok = await startApiStandalone();
    return { ok };
  });

  ipcMain.handle("sora-switch-launcher", async (event) => {
    if (!isAllowedIpcSender(event)) return { ok: false };
    petAllowedVisible = false;
    stopBackend();
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.hide();
    }
    const ok = await startApiStandalone();
    return { ok };
  });

  ipcMain.handle("auth-logout", async () => {
    petAllowedVisible = false;
    stopBackend();
    await stopApiStandalone();
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.hide();
    }
    return authStore.logout();
  });

  ipcMain.handle("set-pet-ready-visible", (_e, visible) => {
    petAllowedVisible = Boolean(visible);
    if (petWindow && !petWindow.isDestroyed()) {
      if (petAllowedVisible) {
        petWindow.showInactive();
      } else {
        petWindow.hide();
      }
    }
    return { ok: true, visible: petAllowedVisible };
  });
});

app.on("before-quit", () => {
  globalShortcut.unregisterAll();
  stopBackend();
  stopApiStandalone();
});

app.on("window-all-closed", () => {
  stopBackend();
  stopApiStandalone();
  if (process.platform !== "darwin") app.quit();
});
