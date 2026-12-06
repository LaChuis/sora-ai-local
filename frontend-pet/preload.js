const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("petAPI", {
  setIgnoreMouse: (ignore) => ipcRenderer.send("set-ignore-mouse", ignore),
  movePetWindow: (dx, dy) => ipcRenderer.send("move-pet-window", { dx, dy }),
  releasePetWindow: () => ipcRenderer.send("release-pet-window"),
  onPetLanded: (cb) => ipcRenderer.on("pet-landed", (_e, data) => cb(data)),
  setPetVisible: (visible) => ipcRenderer.send("set-pet-visible", visible),
  openControlPanel: () => ipcRenderer.send("open-control-panel"),
  getRuntimeConfig: () => ipcRenderer.invoke("get-runtime-config"),
  readVrmFile: (filePath) => ipcRenderer.invoke("read-vrm-file", filePath),
  getDefaultVrmPath: () => ipcRenderer.invoke("get-default-vrm-path"),
  listAvatars: () => ipcRenderer.invoke("list-avatars"),
  listAnimations: () => ipcRenderer.invoke("list-animations"),
  readAnimationFile: (filePath) => ipcRenderer.invoke("read-animation-file", filePath),
  notifyWsEvent: (data) => ipcRenderer.send("ws-event", data),
  onStyleUpdate: (cb) => ipcRenderer.on("pet-style-updated", (_e, style) => cb(style)),
  onWsCommand: (cb) => ipcRenderer.on("ws-send", (_e, payload) => cb(payload)),
});

contextBridge.exposeInMainWorld("controlAPI", {
  startBackend: (opts) => ipcRenderer.send("start-backend", opts),
  stopBackend: () => ipcRenderer.send("stop-backend"),
  sendWsCommand: (payload) => ipcRenderer.send("send-ws-command", payload),
  setVoice: (voice) => ipcRenderer.send("set-voice", voice),
  updatePetStyle: (style) => ipcRenderer.send("update-pet-style", style),
  getRuntimeConfig: () => ipcRenderer.invoke("get-runtime-config"),
  saveAppSettings: (partial) => ipcRenderer.invoke("save-app-settings", partial),
  pickVrmModel: () => ipcRenderer.invoke("pick-vrm-model"),
  listAvatars: () => ipcRenderer.invoke("list-avatars"),
  listHfVoices: () => ipcRenderer.invoke("hf-list-voices"),
  downloadHfVoice: (target) => ipcRenderer.invoke("hf-download-voice", target),
  onBackendLog: (cb) => ipcRenderer.on("backend-log", (_e, msg) => cb(msg)),
  onBackendStatus: (cb) => ipcRenderer.on("backend-status", (_e, running) => cb(running)),
  onWsEvent: (cb) => ipcRenderer.on("ws-event", (_e, data) => cb(data)),
});
