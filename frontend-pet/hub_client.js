const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { shell, safeStorage } = require("electron");

const OAUTH_CLIENT_ID = "sora-desktop-win";
const OAUTH_SCOPES = "openid profile library:sync mods:download offline_access";
const DEFAULT_HUB_API_URL = "http://127.0.0.1:8787";
const DEFAULT_HUB_WEB_URL = "http://localhost:4321";

// Packs locales de inicio compatibles al 100% con el esquema CharacterCard v3 y ThemeTokens de Sora Hub
const BUILTIN_STARTER_PACKS = [
  {
    manifest_version: "1.0",
    pack_id: "00000000-0000-4000-8000-000000000101",
    slug: "sora-tsundere-core",
    title: "Sora Clásica (Tsundere Ligera)",
    summary: "Atenta a tus horarios de estudio y descanso con un tono juguetón y cercano.",
    semver: "1.0.0",
    min_sora_version: "2.0.0",
    content_rating: "PG-13",
    archetype_tag: "tsundere",
    mod_type: "sora_pack",
    card: {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Sora",
        description: "Asistente virtual de escritorio con personalidad tsundere ligera y gran dedicación.",
        personality: "Orgullosa, bromista, sarcástica con cariño, muy atenta a tu descanso.",
        scenario: "Comparte tu escritorio Windows mientras trabajas, estudias o descansas.",
        first_mes: "¡Hmph! Tampoco es que estuviera esperándote ni nada... pero dime, ¿qué vamos a hacer hoy?",
        mes_example: "",
        system_prompt:
          "Eres Sora con personalidad tsundere ligera. Finges desinterés o orgullo al principio, pero siempre cumples todo con esmero y te preocupas por el usuario.",
        tags: ["tsundere", "anime", "companion"],
        character_version: "1.0.0",
        extensions: {
          sora_archetype: "tsundere",
        },
      },
    },
  },
  {
    manifest_version: "1.0",
    pack_id: "00000000-0000-4000-8000-000000000102",
    slug: "sora-jarvis-pro",
    title: "Jarvis Productividad & Hogar",
    summary: "Respuestas claras y directas pensadas para trabajo diario, código y rutinas.",
    semver: "1.0.0",
    min_sora_version: "2.0.0",
    content_rating: "SFW",
    archetype_tag: "custom",
    mod_type: "sora_pack",
    card: {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Sora Pro",
        description: "Asistente ejecutiva enfocada en claridad, productividad y automatización.",
        personality: "Analítica, precisa, directa y serena.",
        scenario: "Estación de trabajo enfocada en productividad y automatización del sistema.",
        first_mes: "Sistemas listos. Dime qué tarea quieres resolver o automatizar.",
        mes_example: "",
        system_prompt:
          "Eres Sora Pro. Respondes en español claro, directo y sin relleno, priorizando precisión y ejecución eficiente.",
        tags: ["productivity", "assistant", "sfw"],
        character_version: "1.0.0",
        extensions: {
          sora_archetype: "custom",
        },
      },
    },
  },
  {
    manifest_version: "1.0",
    pack_id: "00000000-0000-4000-8000-000000000103",
    slug: "theme-brisa-clara",
    title: "Tema Brisa Clara (Estilo Sora Hub)",
    summary: "Paleta luminosa y suave inspirada en Sora Hub web, ideal para usar de día.",
    semver: "1.0.0",
    min_sora_version: "2.0.0",
    content_rating: "SFW",
    archetype_tag: "custom",
    mod_type: "theme_pack",
    theme_tokens: {
      color_primary: "#0071e3",
      color_secondary: "#6366f1",
      color_background: "#f4f6fb",
      color_surface: "#ffffff",
      color_text: "#18181b",
      color_text_muted: "#64748b",
      color_accent: "#0071e3",
      glass_opacity: 0.92,
      overlay_opacity: 0.9,
      border_radius_px: 16,
      button_radius_px: 10,
      font_family: "Segoe UI",
      transition_duration_ms: 180,
      spacing_unit_px: 8,
    },
  },
];

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {}
  return fallback;
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  try {
    if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
  } catch {}
}

function safeSlug(slug) {
  const clean = String(slug || "").trim();
  if (!/^[a-z0-9][a-z0-9-_]{0,63}$/i.test(clean)) return "";
  return clean;
}

function encryptJson(data) {
  const raw = JSON.stringify(data);
  if (!safeStorage.isEncryptionAvailable()) return null;
  return safeStorage.encryptString(raw).toString("base64");
}

function decryptJson(payload) {
  const raw = safeStorage.decryptString(Buffer.from(String(payload), "base64"));
  return JSON.parse(raw);
}

class SoraHubClient {
  constructor(projectRoot, onLog = () => {}) {
    this.projectRoot = projectRoot;
    this.onLog = onLog;
    this.memoryDir = path.join(projectRoot, "backend", "memory");
    this.packsDir = path.join(projectRoot, "backend", "packs");
    this.sessionFile = path.join(this.memoryDir, "hub_session.json");
    this.installedIndexFile = path.join(this.packsDir, "installed_index.json");
    fs.mkdirSync(this.packsDir, { recursive: true });
  }

  getUrls(settings = {}) {
    const hub = settings.hub || {};
    return {
      apiBaseUrl: String(hub.api_base_url || DEFAULT_HUB_API_URL).replace(/\/+$/, ""),
      webBaseUrl: String(hub.web_base_url || DEFAULT_HUB_WEB_URL).replace(/\/+$/, ""),
    };
  }

  loadSession() {
    const stored = readJsonSafe(this.sessionFile, null);
    const defaults = {
      access_token: "",
      refresh_token: "",
      expires_at: 0,
      user: null,
      device_id: crypto.randomUUID(),
      last_sync: null,
      last_revocation_id: 0,
    };
    if (!stored || typeof stored !== "object") return defaults;
    if (stored.encrypted && stored.payload) {
      try {
        return { ...defaults, ...decryptJson(stored.payload) };
      } catch {
        return defaults;
      }
    }
    // Compatibilidad con sesiones antiguas en texto plano.
    return { ...defaults, ...stored };
  }

  saveSession(session) {
    const encrypted = encryptJson(session);
    if (encrypted) {
      writeJsonSafe(this.sessionFile, { v: 2, encrypted: true, payload: encrypted });
      return;
    }
    writeJsonSafe(this.sessionFile, session);
  }

  clearSession() {
    const cur = this.loadSession();
    this.saveSession({
      access_token: "",
      refresh_token: "",
      expires_at: 0,
      user: null,
      device_id: cur.device_id || crypto.randomUUID(),
      last_sync: null,
      last_revocation_id: 0,
    });
  }

  async checkHealth(settings) {
    const { apiBaseUrl, webBaseUrl } = this.getUrls(settings);
    let apiOnline = false;
    let webOnline = false;
    try {
      const res = await fetch(`${apiBaseUrl}/v1/health`, { signal: AbortSignal.timeout(2200) });
      apiOnline = res.ok;
    } catch {}
    try {
      const res = await fetch(webBaseUrl, { signal: AbortSignal.timeout(2200) });
      webOnline = res.ok;
    } catch {}
    return { apiOnline, webOnline, apiBaseUrl, webBaseUrl };
  }

  async getStatus(settings) {
    const session = this.loadSession();
    const health = await this.checkHealth(settings);
    const installed = this.listInstalledPacks();
    return {
      connected: Boolean(session.access_token && session.user),
      user: session.user || null,
      lastSync: session.last_sync || null,
      installedCount: installed.length,
      ...health,
    };
  }

  async ensureValidAccessToken(settings) {
    const session = this.loadSession();
    if (!session.access_token && !session.refresh_token) return null;
    if (session.access_token && Date.now() < (session.expires_at || 0) - 30000) {
      return session.access_token;
    }
    if (!session.refresh_token) return null;

    const { apiBaseUrl } = this.getUrls(settings);
    try {
      const res = await fetch(`${apiBaseUrl}/v1/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: OAUTH_CLIENT_ID,
          refresh_token: session.refresh_token,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const tok = await res.json();
      session.access_token = tok.access_token;
      if (tok.refresh_token) session.refresh_token = tok.refresh_token;
      session.expires_at = Date.now() + Number(tok.expires_in || 900) * 1000;
      if (tok.user) session.user = tok.user;
      this.saveSession(session);
      return session.access_token;
    } catch {
      return null;
    }
  }

  async loginWithPkce(settings) {
    const { apiBaseUrl } = this.getUrls(settings);
    const codeVerifier = base64Url(crypto.randomBytes(48));
    const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
    const state = base64Url(crypto.randomBytes(24));
    const session = this.loadSession();
    const deviceId = session.device_id || crypto.randomUUID();

    return new Promise((resolve) => {
      let settled = false;
      let timeoutHandle = null;

      const server = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
          if (reqUrl.pathname !== "/callback") {
            res.writeHead(404);
            res.end("Not found");
            return;
          }
          const err = reqUrl.searchParams.get("error");
          const code = reqUrl.searchParams.get("code");
          const retState = reqUrl.searchParams.get("state");

          if (err || !code || retState !== state) {
            res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
            res.end(
              "<html><body style='font-family:sans-serif;padding:40px;text-align:center'><h2>No se pudo completar el inicio de sesión</h2><p>Puedes cerrar esta ventana e intentar nuevamente.</p></body></html>"
            );
            finish({ ok: false, error: err || "Estado o código OAuth inválido." });
            return;
          }

          const port = server.address().port;
          const redirectUri = `http://127.0.0.1:${port}/callback`;
          const tokenRes = await fetch(`${apiBaseUrl}/v1/oauth/token`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              grant_type: "authorization_code",
              client_id: OAUTH_CLIENT_ID,
              code,
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
              device_id: deviceId,
              device_name: os.hostname(),
            }),
            signal: AbortSignal.timeout(10000),
          });

          if (!tokenRes.ok) {
            const errTxt = await tokenRes.text();
            res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<html><body><h2>Error intercambiando token en Sora Hub</h2></body></html>");
            finish({ ok: false, error: `Error de token (${tokenRes.status}): ${errTxt}` });
            return;
          }

          const tok = await tokenRes.json();
          const newSession = {
            ...session,
            device_id: deviceId,
            access_token: tok.access_token,
            refresh_token: tok.refresh_token,
            expires_at: Date.now() + Number(tok.expires_in || 900) * 1000,
            user: tok.user,
            legal: tok.legal || null,
            offline_entitlement_jws: tok.offline_entitlement_jws || "",
          };
          this.saveSession(newSession);

          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            "<html><body style='font-family:system-ui,sans-serif;padding:48px;text-align:center;background:#f8f9fc;color:#18181b'><h1>¡Conectado a Sora 2.0!</h1><p>Tu cuenta de Sora Hub quedó vinculada correctamente. Ya puedes cerrar esta pestaña.</p></body></html>"
          );
          finish({ ok: true, user: tok.user });
        } catch (e) {
          finish({ ok: false, error: e.message });
        }
      });

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        try {
          server.close();
        } catch {}
        resolve(result);
      };

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const redirectUri = `http://127.0.0.1:${addr.port}/callback`;
        const authUrl = new URL(`${apiBaseUrl}/v1/oauth/authorize`);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", OAUTH_CLIENT_ID);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("code_challenge", codeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        authUrl.searchParams.set("scope", OAUTH_SCOPES);
        authUrl.searchParams.set("state", state);
        this.onLog(`Abriendo autenticación PKCE de Sora Hub en navegador...`);
        shell.openExternal(authUrl.toString());
      });

      timeoutHandle = setTimeout(() => {
        finish({ ok: false, error: "Tiempo de espera agotado esperando inicio de sesión en el navegador." });
      }, 180000);
    });
  }

  async browseCatalog(settings, filters = {}) {
    const { apiBaseUrl } = this.getUrls(settings);
    try {
      const url = new URL(`${apiBaseUrl}/v1/mods`);
      if (filters.mod_type) url.searchParams.set("mod_type", filters.mod_type);
      if (filters.archetype) url.searchParams.set("archetype", filters.archetype);
      if (filters.rating) url.searchParams.set("rating", filters.rating);
      if (filters.q) url.searchParams.set("q", filters.q);
      url.searchParams.set("limit", "30");

      const res = await fetch(url.toString(), { signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return {
        ok: true,
        source: "live",
        items: data.items || [],
        total: data.total || 0,
      };
    } catch {
      // Respaldo con paquetes de inicio locales si el Worker local aún no está levantado
      const q = String(filters.q || "").toLowerCase().trim();
      const filtered = BUILTIN_STARTER_PACKS.filter((p) => {
        if (filters.mod_type && p.mod_type !== filters.mod_type) return false;
        if (filters.archetype && p.archetype_tag !== filters.archetype) return false;
        if (filters.rating && p.content_rating !== filters.rating) return false;
        if (q && !`${p.title} ${p.summary} ${p.slug}`.toLowerCase().includes(q)) return false;
        return true;
      }).map((p) => ({
        id: p.pack_id,
        slug: p.slug,
        mod_type: p.mod_type,
        title: p.title,
        summary: p.summary,
        archetype_tag: p.archetype_tag,
        content_rating: p.content_rating,
        downloads_count: 0,
        author: { username: "sora_starter", display_name: "Sora Oficial (Local)" },
        latest_version: { semver: p.semver, min_sora_version: p.min_sora_version },
        builtin: true,
      }));
      return {
        ok: true,
        source: "offline_starter",
        items: filtered,
        total: filtered.length,
      };
    }
  }

  listInstalledPacks() {
    const idx = readJsonSafe(this.installedIndexFile, { packs: {} });
    return Object.values(idx.packs || {}).sort((a, b) =>
      String(b.installed_at || "").localeCompare(String(a.installed_at || ""))
    );
  }

  readPackManifest(slug) {
    const clean = safeSlug(slug);
    if (!clean) return null;
    const filePath = path.join(this.packsDir, clean, "manifest.json");
    return readJsonSafe(filePath, null);
  }

  _saveInstalledPack(manifest, meta = {}) {
    const slug = String(manifest.slug || `pack-${Date.now()}`).replace(/[^a-z0-9-_]/gi, "-");
    const packDir = path.join(this.packsDir, slug);
    const manifestPath = path.join(packDir, "manifest.json");
    writeJsonSafe(manifestPath, manifest);

    const idx = readJsonSafe(this.installedIndexFile, { packs: {} });
    idx.packs[slug] = {
      mod_id: meta.mod_id || manifest.pack_id || slug,
      slug,
      title: manifest.title || manifest.card?.data?.name || slug,
      summary: manifest.summary || manifest.card?.data?.description || "",
      mod_type: manifest.mod_type || "sora_pack",
      archetype_tag: manifest.archetype_tag || manifest.card?.data?.extensions?.sora_archetype || "custom",
      semver: manifest.semver || "1.0.0",
      payload_sha256: meta.payload_sha256 || sha256Hex(Buffer.from(JSON.stringify(manifest), "utf8")),
      source: meta.source || "hub",
      installed_at: new Date().toISOString(),
      manifest_path: manifestPath,
    };
    writeJsonSafe(this.installedIndexFile, idx);
    return idx.packs[slug];
  }

  removeInstalledPack(slug) {
    const clean = safeSlug(slug);
    if (!clean) return { ok: false, error: "Slug de paquete inválido." };
    const idx = readJsonSafe(this.installedIndexFile, { packs: {} });
    if (idx.packs && idx.packs[clean]) {
      delete idx.packs[clean];
      writeJsonSafe(this.installedIndexFile, idx);
    }
    const packDir = path.join(this.packsDir, clean);
    if (path.dirname(packDir) !== this.packsDir) {
      return { ok: false, error: "Ruta de paquete fuera del directorio permitido." };
    }
    if (fs.existsSync(packDir)) {
      fs.rmSync(packDir, { recursive: true, force: true });
    }
    return { ok: true, slug: clean };
  }

  async installStarterOrRemotePack(settings, modIdOrSlug) {
    const builtin = BUILTIN_STARTER_PACKS.find(
      (p) => p.pack_id === modIdOrSlug || p.slug === modIdOrSlug
    );
    if (builtin) {
      const saved = this._saveInstalledPack(builtin, { mod_id: builtin.pack_id, source: "starter" });
      return { ok: true, pack: saved, manifest: builtin };
    }

    const token = await this.ensureValidAccessToken(settings);
    if (!token) {
      return { ok: false, error: "Inicia sesión en Sora Hub para descargar paquetes de la nube." };
    }

    const { apiBaseUrl } = this.getUrls(settings);
    // Resolver detalles si llegó como slug o UUID
    let modId = modIdOrSlug;
    let ver = "";
    const detailRes = await fetch(`${apiBaseUrl}/v1/mods/${encodeURIComponent(modIdOrSlug)}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (detailRes.ok) {
      const detail = await detailRes.json();
      modId = detail.id;
      const latest = (detail.versions || []).find((v) => v.is_latest) || detail.versions?.[0];
      ver = latest?.semver || "";
    }

    const subRes = await fetch(`${apiBaseUrl}/v1/library/${encodeURIComponent(modId)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!subRes.ok && subRes.status !== 200) {
      const errTxt = await subRes.text();
      return { ok: false, error: `No se pudo suscribir el paquete: ${errTxt}` };
    }

    if (!ver) {
      const syncResult = await this.syncLibrary(settings);
      if (!syncResult.ok) return syncResult;
      const installed = this.listInstalledPacks().find((p) => p.mod_id === modId || p.slug === modIdOrSlug);
      return installed
        ? { ok: true, pack: installed, manifest: this.readPackManifest(installed.slug) }
        : { ok: false, error: "Paquete agregado pero sin versión publicada." };
    }

    return await this._downloadAndVerifyVersion(apiBaseUrl, token, modId, ver);
  }

  async _downloadAndVerifyVersion(apiBaseUrl, token, modId, semver) {
    const dlMetaRes = await fetch(
      `${apiBaseUrl}/v1/mods/${encodeURIComponent(modId)}/versions/${encodeURIComponent(semver)}/download`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!dlMetaRes.ok) {
      return { ok: false, error: `Error obteniendo descarga (${dlMetaRes.status})` };
    }
    const dlMeta = await dlMetaRes.json();
    let payloadText = dlMeta.manifest_canonical_json || "";

    if (dlMeta.download_url) {
      try {
        const binRes = await fetch(dlMeta.download_url, { signal: AbortSignal.timeout(12000) });
        if (binRes.ok) {
          const buf = Buffer.from(await binRes.arrayBuffer());
          const actualSha = sha256Hex(buf);
          if (dlMeta.payload_sha256 && actualSha !== dlMeta.payload_sha256) {
            return { ok: false, error: "Verificación SHA-256 fallida: archivo corrupto o alterado." };
          }
          payloadText = buf.toString("utf8");
        }
      } catch {
        // Si R2 presign no es alcanzable en dev local, usar manifest_canonical_json verificado por SHA-256
      }
    }

    const manifestSha = sha256Hex(Buffer.from(dlMeta.manifest_canonical_json || payloadText, "utf8"));
    if (dlMeta.payload_sha256 && dlMeta.manifest_canonical_json && manifestSha !== dlMeta.payload_sha256) {
      return { ok: false, error: "Hash del manifiesto no coincide con el registro firmado." };
    }

    const manifest = JSON.parse(payloadText);
    const saved = this._saveInstalledPack(manifest, {
      mod_id: dlMeta.mod_id || modId,
      payload_sha256: dlMeta.payload_sha256,
      source: "hub",
    });
    return { ok: true, pack: saved, manifest };
  }

  async syncLibrary(settings) {
    const token = await this.ensureValidAccessToken(settings);
    if (!token) {
      return { ok: false, error: "No hay sesión activa con Sora Hub." };
    }
    const session = this.loadSession();
    const { apiBaseUrl } = this.getUrls(settings);
    const url = new URL(`${apiBaseUrl}/v1/library/sync`);
    if (session.last_revocation_id) {
      url.searchParams.set("last_revocation_id", String(session.last_revocation_id));
    }

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { ok: false, error: `Error sincronizando biblioteca (${res.status})` };
    }
    const syncData = await res.json();
    const installedNow = [];
    const removedNow = [];

    for (const rev of syncData.revocations || []) {
      const match = this.listInstalledPacks().find((p) => p.mod_id === rev.mod_id);
      if (match) {
        this.removeInstalledPack(match.slug);
        removedNow.push(match.slug);
      }
    }

    const existingByMod = new Map(this.listInstalledPacks().map((p) => [p.mod_id, p]));
    for (const ch of syncData.changes || []) {
      if (ch.action === "removed" || ch.revoked) {
        this.removeInstalledPack(ch.slug);
        removedNow.push(ch.slug);
        continue;
      }
      if (!ch.latest_version) continue;
      const cur = existingByMod.get(ch.mod_id);
      if (cur && cur.semver === ch.latest_version.semver) continue;
      const dl = await this._downloadAndVerifyVersion(apiBaseUrl, token, ch.mod_id, ch.latest_version.semver);
      if (dl.ok) installedNow.push(dl.pack.slug);
    }

    session.last_sync = syncData.server_time || new Date().toISOString();
    session.last_revocation_id = syncData.last_revocation_id || session.last_revocation_id || 0;
    this.saveSession(session);

    return {
      ok: true,
      installed: installedNow,
      removed: removedNow,
      totalPacks: this.listInstalledPacks().length,
    };
  }

  importLocalManifest(filePath) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    let manifest = raw;
    // Permitir importar tanto SoraPackManifest completo como CharacterCard v3 directo
    if (raw.spec === "chara_card_v3" && raw.data) {
      const baseSlug = String(raw.data.name || path.basename(filePath, ".json"))
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "custom-sora";
      manifest = {
        manifest_version: "1.0",
        pack_id: crypto.randomUUID(),
        slug: baseSlug.length >= 3 ? baseSlug : `sora-${baseSlug}`,
        title: raw.data.name || baseSlug,
        summary: (raw.data.description || raw.data.personality || "Personalidad importada").slice(0, 260),
        semver: raw.data.character_version || "1.0.0",
        min_sora_version: "2.0.0",
        content_rating: "SFW",
        archetype_tag: raw.data.extensions?.sora_archetype || "custom",
        mod_type: "sora_pack",
        card: raw,
      };
    }
    const saved = this._saveInstalledPack(manifest, { source: "local_file" });
    return { ok: true, pack: saved, manifest };
  }

  buildExportPackFromPersonality(personality, titleInput = "") {
    const name = String(personality.assistant_name || "Sora").trim() || "Sora";
    const arch = ["tsundere", "cute", "mommy", "sugar", "custom"].includes(personality.archetype)
      ? personality.archetype
      : "custom";
    const title = (titleInput || `${name} (${arch})`).slice(0, 80);
    const slug = title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);

    return {
      manifest_version: "1.0",
      pack_id: crypto.randomUUID(),
      slug: slug.length >= 3 ? slug : `sora-${crypto.randomUUID().slice(0, 6)}`,
      title,
      summary: (personality.personality_traits || `Pack de personalidad ${name} creado en Sora 2.0`).slice(0, 280),
      semver: "1.0.0",
      min_sora_version: "2.0.0",
      content_rating: "SFW",
      archetype_tag: arch,
      mod_type: "sora_pack",
      card: {
        spec: "chara_card_v3",
        spec_version: "3.0",
        data: {
          name,
          description: personality.system_prompt || `Personalidad personalizada de ${name}.`,
          personality: personality.personality_traits || "Amigable y atenta.",
          scenario: personality.scenario || "Asistente personal en escritorio Windows.",
          first_mes: personality.first_mes || `¡Hola! Soy ${name}, lista para ayudarte.`,
          mes_example: "",
          system_prompt: personality.system_prompt || "",
          tags: [arch, "sora", "spanish"],
          character_version: "1.0.0",
          extensions: {
            sora_archetype: arch,
          },
        },
      },
    };
  }

  async checkAppUpdate(settings = {}, currentVersion = "1.0.0", { fetchImpl, timeoutMs = 2500 } = {}) {
    const { apiBaseUrl } = this.getUrls(settings);
    const cleanCurrent = String(currentVersion || "1.0.0").trim();
    const doFetch = fetchImpl || globalThis.fetch;
    const baseResult = {
      status: "offline",
      currentVersion: cleanCurrent,
      latestVersion: null,
      minSupportedVersion: null,
      mandatory: false,
      forceUpdate: false,
      downloadUrl: null,
      sha256: null,
      notes: "",
      error: null,
    };

    if (typeof doFetch !== "function") {
      return { ...baseResult, error: "fetch no disponible" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${apiBaseUrl}/v1/app/version?platform=${encodeURIComponent(process.platform)}&current=${encodeURIComponent(cleanCurrent)}`;

    try {
      const res = await doFetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res || !res.ok) {
        return { ...baseResult, error: `HTTP ${res ? res.status : "error"}` };
      }

      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (contentType && !contentType.includes("json")) {
        return { ...baseResult, error: "Respuesta no-JSON del servidor" };
      }

      const data = await res.json();
      if (!data || typeof data !== "object" || !data.latest_version) {
        return { ...baseResult, error: "Payload de versión inválido" };
      }

      const latestVersion = String(data.latest_version).trim();
      const minSupportedVersion = data.min_supported_version ? String(data.min_supported_version).trim() : null;
      const hasUpdate = compareSemver(latestVersion, cleanCurrent) > 0;
      const belowMin = Boolean(minSupportedVersion) && compareSemver(cleanCurrent, minSupportedVersion) < 0;
      const mandatory = Boolean(data.mandatory);
      const forceUpdate = (hasUpdate && mandatory) || belowMin;

      return {
        status: hasUpdate || belowMin ? "update_available" : "up_to_date",
        currentVersion: cleanCurrent,
        latestVersion,
        minSupportedVersion,
        mandatory,
        forceUpdate,
        downloadUrl: data.download_url ? String(data.download_url).trim() : null,
        sha256: data.sha256 ? String(data.sha256).trim() : null,
        notes: data.notes ? String(data.notes) : "",
        error: null,
      };
    } catch (err) {
      return { ...baseResult, error: err?.message || "Error de red" };
    } finally {
      clearTimeout(timer);
    }
  }
}

function parseSemver(version) {
  const clean = String(version || "0.0.0").trim().replace(/^v/i, "").split("+")[0];
  const [corePart, ...preParts] = clean.split("-");
  const [maj = "0", min = "0", pat = "0"] = corePart.split(".");
  const preRaw = preParts.join("-");
  const prerelease = preRaw
    ? preRaw.split(".").map((id) => (/^\d+$/.test(id) ? Number(id) : id))
    : [];
  return {
    major: parseInt(maj, 10) || 0,
    minor: parseInt(min, 10) || 0,
    patch: parseInt(pat, 10) || 0,
    prerelease,
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }
  const ap = pa.prerelease;
  const bp = pb.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1;
  if (bp.length === 0) return -1;
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    if (i >= ap.length) return -1;
    if (i >= bp.length) return 1;
    const ai = ap[i];
    const bi = bp[i];
    if (ai === bi) continue;
    const aNum = typeof ai === "number";
    const bNum = typeof bi === "number";
    if (aNum && bNum) return ai > bi ? 1 : -1;
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return String(ai) > String(bi) ? 1 : -1;
  }
  return 0;
}

const ALLOWED_UPDATE_HOSTS = new Set([
  "releases.sorahub.com",
  "downloads.sorahub.com",
  "sorahub.com",
  "www.sorahub.com",
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

function validateExternalUpdateUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean || clean.length > 2048) {
    return { ok: false, error: "URL inválida o demasiado larga." };
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "Solo se permiten URLs https:." };
    }
    if (!ALLOWED_UPDATE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { ok: false, error: "Host no permitido." };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "URL malformada." };
  }
}

module.exports = {
  SoraHubClient,
  BUILTIN_STARTER_PACKS,
  parseSemver,
  compareSemver,
  validateExternalUpdateUrl,
};
