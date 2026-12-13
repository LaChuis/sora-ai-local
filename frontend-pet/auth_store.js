const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

class SoraAuthStore {
  constructor(options = {}) {
    this.accountsPath =
      options.accountsPath ||
      path.join(__dirname, "..", "backend", "memory", "local_accounts.json");
    this.profilePath =
      options.profilePath ||
      path.join(__dirname, "..", "backend", "memory", "perfil_usuario.json");
    this._memorySession = null;
  }

  _readStore() {
    try {
      if (fs.existsSync(this.accountsPath)) {
        const raw = fs.readFileSync(this.accountsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            users: Array.isArray(parsed.users) ? parsed.users : [],
            activeSession: parsed.activeSession || null,
          };
        }
      }
    } catch {
      // Archivo corrupto o vacío: se reconstruye estructura limpia
    }
    return { users: [], activeSession: null };
  }

  _writeStore(data) {
    fs.mkdirSync(path.dirname(this.accountsPath), { recursive: true });
    fs.writeFileSync(this.accountsPath, JSON.stringify(data, null, 2), "utf8");
  }

  _hashPassword(password, salt) {
    return crypto.scryptSync(String(password), salt, 64).toString("hex");
  }

  _verifyPassword(password, salt, expectedHashHex) {
    try {
      const actual = Buffer.from(this._hashPassword(password, salt), "hex");
      const expected = Buffer.from(String(expectedHashHex || ""), "hex");
      if (actual.length !== expected.length || actual.length === 0) {
        return false;
      }
      return crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  _syncProfileName(displayName) {
    const clean = String(displayName || "").trim();
    if (!clean) return;
    try {
      let profile = {
        nombre: clean,
        correo: "",
        telefono: "",
        ciudad: "",
        horarios_preferidos: "tarde",
        preferencias: [],
        reglas_personales: [
          "Confirmar antes de enviar formularios finales o realizar acciones destructivas.",
        ],
      };
      if (fs.existsSync(this.profilePath)) {
        const existing = JSON.parse(fs.readFileSync(this.profilePath, "utf8"));
        if (existing && typeof existing === "object") {
          profile = { ...profile, ...existing, nombre: clean };
        }
      }
      fs.mkdirSync(path.dirname(this.profilePath), { recursive: true });
      fs.writeFileSync(this.profilePath, JSON.stringify(profile, null, 2), "utf8");
    } catch {
      // No bloquear login si el perfil no pudo escribirse
    }
  }

  _makeInitials(name) {
    const parts = String(name || "S")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return "S";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  _publicProfiles(users) {
    return [...(users || [])]
      .sort((a, b) => String(b.lastLoginAt || "").localeCompare(String(a.lastLoginAt || "")))
      .map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName || u.username,
        provider: u.provider || "local",
        avatarInitials: this._makeInitials(u.displayName || u.username),
        lastLoginAt: u.lastLoginAt || u.createdAt || null,
      }));
  }

  getSessionSnapshot() {
    const store = this._readStore();
    const session = this._memorySession || store.activeSession || null;
    return {
      authenticated: Boolean(session),
      session,
      profiles: this._publicProfiles(store.users),
    };
  }

  register({ username, displayName, password, remember = true } = {}) {
    const cleanUser = String(username || "").trim();
    const cleanDisplay = String(displayName || cleanUser).trim() || cleanUser;
    const rawPass = String(password || "");

    if (cleanUser.length < 2) {
      return {
        ok: false,
        error: "El usuario debe tener al menos 2 caracteres.",
      };
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(cleanUser)) {
      return {
        ok: false,
        error: "Usa solo letras, números, puntos o guiones en tu usuario.",
      };
    }
    if (rawPass.length < 4) {
      return {
        ok: false,
        error: "La contraseña debe tener al menos 4 caracteres.",
      };
    }

    const store = this._readStore();
    const exists = store.users.some(
      (u) => String(u.username || "").toLowerCase() === cleanUser.toLowerCase()
    );
    if (exists) {
      return {
        ok: false,
        error: "Ese usuario ya existe. Inicia sesión con tu contraseña.",
      };
    }

    const now = new Date().toISOString();
    const salt = crypto.randomBytes(16).toString("hex");
    const userRecord = {
      id: `local_${crypto.randomUUID()}`,
      username: cleanUser,
      displayName: cleanDisplay,
      provider: "local",
      salt,
      passwordHash: this._hashPassword(rawPass, salt),
      createdAt: now,
      lastLoginAt: now,
    };

    const session = {
      userId: userRecord.id,
      username: userRecord.username,
      displayName: userRecord.displayName,
      provider: "local",
      avatarInitials: this._makeInitials(userRecord.displayName),
      remember: Boolean(remember),
      signedInAt: now,
    };

    store.users.push(userRecord);
    store.activeSession = remember ? session : null;
    this._memorySession = session;
    this._writeStore(store);
    this._syncProfileName(cleanDisplay);

    return { ok: true, ...this.getSessionSnapshot() };
  }

  login({ username, password, remember = true } = {}) {
    const cleanUser = String(username || "").trim();
    const rawPass = String(password || "");

    if (!cleanUser || !rawPass) {
      return { ok: false, error: "Ingresa tu usuario y contraseña." };
    }

    const store = this._readStore();
    const user = store.users.find(
      (u) => String(u.username || "").toLowerCase() === cleanUser.toLowerCase()
    );
    if (!user || !this._verifyPassword(rawPass, user.salt, user.passwordHash)) {
      return { ok: false, error: "Usuario o contraseña incorrectos." };
    }

    const now = new Date().toISOString();
    user.lastLoginAt = now;

    const session = {
      userId: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      provider: user.provider || "local",
      avatarInitials: this._makeInitials(user.displayName || user.username),
      remember: Boolean(remember),
      signedInAt: now,
    };

    store.activeSession = remember ? session : null;
    this._memorySession = session;
    this._writeStore(store);
    this._syncProfileName(session.displayName);

    return { ok: true, ...this.getSessionSnapshot() };
  }

  loginWithHubUser(hubUser, remember = true) {
    if (!hubUser || typeof hubUser !== "object") {
      return { ok: false, error: "No se recibieron datos válidos de Sora Hub." };
    }
    const handle = String(
      hubUser.handle || hubUser.username || hubUser.email || hubUser.name || "hub-user"
    ).trim();
    const displayName = String(
      hubUser.name || hubUser.displayName || hubUser.handle || handle
    ).trim();
    const now = new Date().toISOString();

    const session = {
      userId: String(hubUser.id || hubUser.sub || `hub_${handle}`),
      username: handle,
      displayName,
      provider: "sora-hub",
      avatarInitials: this._makeInitials(displayName),
      remember: Boolean(remember),
      signedInAt: now,
    };

    const store = this._readStore();
    store.activeSession = remember ? session : null;
    this._memorySession = session;
    this._writeStore(store);
    this._syncProfileName(displayName);

    return { ok: true, ...this.getSessionSnapshot() };
  }

  logout() {
    const store = this._readStore();
    store.activeSession = null;
    this._memorySession = null;
    this._writeStore(store);
    return { ok: true, ...this.getSessionSnapshot() };
  }
}

module.exports = { SoraAuthStore };
