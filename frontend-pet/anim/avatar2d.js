/**
 * Motor modular para Avatares 2D tipo VTuber / PNGTuber.
 * Soporta tanto una imagen única (.png/.webp/.gif) como packs multi-estado (avatar2d.json o carpeta de sprites).
 */
export class Avatar2DRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { willReadFrequently: true });
    this.active = false;
    this.sprites = new Map(); // estado -> HTMLImageElement
    this.currentPath = "";
    this.elapsed = 0;

    // Parpadeo biológico
    this.blinkTimer = 0;
    this.nextBlinkAt = 3.2;
    this.isBlinking = false;
    this.blinkDuration = 0.14;

    // Físicas y reactividad
    this.pointerX = 0;
    this.pointerY = 0;
    this.pointerActive = false;
    this.bounceVel = 0;
    this.bounceY = 0;
    this.squash = 0;
    this.tapTimer = 0;
    this.userRotationDeg = 0;
    this.zoneReaction = null;
    this.zoneReactionTimer = 0;
    this.lastDrawRect = null;
  }

  async loadFromDescriptor(descriptor) {
    this.clear();
    if (!descriptor) return false;

    const loadImg = (src) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = (e) => reject(e);
        img.src = src;
      });

    try {
      if (descriptor.type === "single" && descriptor.url) {
        const img = await loadImg(descriptor.url);
        this.sprites.set("idle", img);
      } else if (descriptor.type === "pack" && descriptor.states) {
        const entries = Object.entries(descriptor.states);
        await Promise.all(
          entries.map(async ([stateName, url]) => {
            try {
              const img = await loadImg(url);
              this.sprites.set(stateName, img);
            } catch {}
          })
        );
      }
      if (!this.sprites.has("idle") && this.sprites.size > 0) {
        this.sprites.set("idle", this.sprites.values().next().value);
      }
      this.active = this.sprites.size > 0;
      this.currentPath = descriptor.path || "";
      this.triggerTapReaction();
      return this.active;
    } catch (err) {
      console.warn("Error cargando avatar 2D:", err);
      this.clear();
      return false;
    }
  }

  clear() {
    this.active = false;
    this.sprites.clear();
    this.currentPath = "";
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  setPointerLook(nx, ny, active) {
    this.pointerX = nx || 0;
    this.pointerY = ny || 0;
    this.pointerActive = Boolean(active);
  }

  triggerTapReaction() {
    this.tapTimer = 0.65;
    this.bounceVel = -240;
  }

  triggerDropLanding(impact = 1.0) {
    const k = Math.min(1.8, Math.max(0.4, impact || 1.0));
    this.squash = 0.14 * k;
    this.bounceVel = -120 * k;
  }

  triggerZoneReaction(reaction, duration = 1.6) {
    this.zoneReaction = reaction;
    this.zoneReactionTimer = Math.max(this.zoneReactionTimer, duration);
    if (reaction === "belly_tickles" || reaction === "skirt_rejected_angry") {
      this.squash = 0.10;
      this.bounceVel = -160;
    } else if (reaction === "skirt_shy_allow") {
      this.squash = 0.06;
    }
  }

  getZoneAt(clientX, clientY) {
    if (!this.active || !this.lastDrawRect) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = ((clientX - rect.left) / rect.width) * this.canvas.width;
    const py = ((clientY - rect.top) / rect.height) * this.canvas.height;
    const d = this.lastDrawRect;
    if (px < d.x || px > d.x + d.w || py < d.y || py > d.y + d.h || d.h <= 0) return null;
    const ry = (py - d.y) / d.h;
    if (ry < 0.34) return "head";
    if (ry < 0.62) return "belly";
    return "skirt";
  }

  _pickSprite(backendState, isTalking) {
    if (this.isBlinking) {
      if (isTalking && this.sprites.has("talking_blink")) return this.sprites.get("talking_blink");
      if (this.sprites.has("blinking")) return this.sprites.get("blinking");
    }

    if (isTalking && this.sprites.has("talking")) {
      return this.sprites.get("talking");
    }

    const stateMap = {
      celebrando: ["happy", "celebrating", "alegre"],
      alegre: ["happy", "alegre"],
      festejo_paz: ["happy", "celebrating", "alegre"],
      asentir: ["happy", "alegre"],
      tehepero: ["tehepero", "wink", "happy"],
      smug: ["smug", "happy"],
      deredere: ["deredere", "shy", "happy"],
      nya_cat: ["nya", "happy"],
      explicando: ["talking", "happy"],
      estirarse: ["relaxed", "happy", "idle"],
      pensando: ["thinking", "pensando"],
      pensando_arquitectura: ["thinking", "pensando"],
      escuchando: ["listening", "escuchando"],
      wake_detected: ["listening", "happy", "alert"],
      alerta_sistema: ["alert", "surprised", "alerta"],
      shock_anime: ["surprised", "alert", "shock"],
      caida_equilibrio: ["surprised", "shy", "sad"],
      mareado: ["confused", "sad", "surprised"],
      dormida: ["sleeping", "dormida", "blinking"],
      modo_gaming_dormida: ["sleeping", "dormida", "blinking"],
      timida: ["shy", "timida", "happy"],
      skirt_shy_allow: ["shy", "timida", "surprised"],
      skirt_full_allow: ["shy", "happy"],
      skirt_rejected_angry: ["angry", "tsundere", "alert"],
      tsundere: ["angry", "tsundere", "shy"],
      belly_defend: ["angry", "alert"],
      belly_tickles: ["happy", "laugh"],
      cosquillas: ["happy", "laugh"],
      llorar: ["sad", "cry", "shy"],
      confundido: ["confused", "thinking"],
      negar: ["confused", "angry"],
    };

    const candidates = stateMap[backendState] || [];
    for (const key of candidates) {
      if (this.sprites.has(key)) return this.sprites.get(key);
    }
    return this.sprites.get("idle") || null;
  }

  hitTest(clientX, clientY) {
    if (!this.active || !this.ctx) return false;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;

    const px = Math.floor(((clientX - rect.left) / rect.width) * this.canvas.width);
    const py = Math.floor(((clientY - rect.top) / rect.height) * this.canvas.height);
    if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return false;

    try {
      const alpha = this.ctx.getImageData(px, py, 1, 1).data[3];
      return alpha > 12;
    } catch {
      return false;
    }
  }

  render(dt, backendState, smoothLevel, audioFrame, style, isDragging = false) {
    if (!this.active || !this.ctx) return;

    this.elapsed += dt;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Parpadeo biológico
    this.blinkTimer += dt;
    if (!this.isBlinking && this.blinkTimer >= this.nextBlinkAt) {
      this.isBlinking = true;
      this.blinkTimer = 0;
      this.nextBlinkAt = 2.6 + Math.random() * 2.4;
    } else if (this.isBlinking && this.blinkTimer >= this.blinkDuration) {
      this.isBlinking = false;
      this.blinkTimer = 0;
    }

    // Físicas de rebote y squash & stretch
    if (this.tapTimer > 0) this.tapTimer = Math.max(0, this.tapTimer - dt);
    if (this.zoneReactionTimer > 0) {
      this.zoneReactionTimer = Math.max(0, this.zoneReactionTimer - dt);
      if (this.zoneReactionTimer === 0) this.zoneReaction = null;
    }
    const effState = this.zoneReactionTimer > 0 && this.zoneReaction ? this.zoneReaction : (backendState || "idle");

    this.squash = Math.max(0, this.squash - dt * 0.85);
    this.bounceVel += 1200 * dt;
    this.bounceY += this.bounceVel * dt;
    if (this.bounceY > 0) {
      this.bounceY = 0;
      this.bounceVel = 0;
    }

    const isTalking = smoothLevel > 0.045 || effState === "hablando" || effState === "explicando";
    if (audioFrame?.onset && isTalking && this.bounceY >= -2) {
      this.bounceVel = -75 - Math.min(90, smoothLevel * 120);
    }

    const img = this._pickSprite(effState, isTalking);
    if (!img || !img.width || !img.height) return;

    const scale = typeof style?.scale === "number" ? style.scale : 1.0;
    const zoom = typeof style?.zoom === "number" ? style.zoom : 1.0;
    const offsetY = typeof style?.offsetY === "number" ? style.offsetY : 0.0;

    // Ajuste proporcional anclado al borde inferior (barra de tareas)
    const maxDrawH = h * 0.78 * scale * zoom;
    const maxDrawW = w * 0.86 * scale * zoom;
    const ratio = Math.min(maxDrawW / img.width, maxDrawH / img.height);
    const drawW = img.width * ratio;
    const drawH = img.height * ratio;

    const breath = Math.sin(this.elapsed * 2.2) * 0.012;
    const talkPulse = isTalking ? Math.min(0.035, smoothLevel * 0.05) : 0;
    const blinkSquash = this.isBlinking && !this.sprites.has("blinking") ? 0.018 : 0;
    const shyTremble = effState === "skirt_shy_allow" || effState === "timida" ? Math.sin(this.elapsed * 18) * 2.2 : 0;
    const shySquash = effState === "skirt_shy_allow" ? 0.045 : 0;
    const blushIntensity =
      effState === "skirt_shy_allow" || effState === "timida" || effState === "deredere"
        ? 0.55
        : effState === "skirt_rejected_angry" || effState === "tsundere" || effState === "tehepero"
        ? 0.40
        : 0;

    const scaleX = 1.0 + (this.squash + shySquash) * 0.45 - breath * 0.3;
    const scaleY = 1.0 - (this.squash + shySquash) + breath + talkPulse - blinkSquash;

    const swayX =
      Math.sin(this.elapsed * 1.15) * 4 +
      (this.pointerActive ? this.pointerX * 8 : 0) +
      shyTremble;
    const tiltRad =
      (this.pointerActive ? this.pointerX * 0.045 : Math.sin(this.elapsed * 0.9) * 0.014) +
      (isDragging ? Math.sin(this.elapsed * 10) * 0.04 : 0) +
      (isTalking ? Math.sin(this.elapsed * 7.5) * 0.012 : 0) +
      (effState === "skirt_shy_allow" ? -0.08 : effState === "tehepero" ? 0.09 : 0);

    const anchorX = w * 0.5 + swayX;
    const anchorY = h - 8 + this.bounceY - offsetY * 180;
    this.lastDrawRect = { x: anchorX - drawW / 2, y: anchorY - drawH, w: drawW, h: drawH };

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.rotate(tiltRad);
    ctx.scale(scaleX, scaleY);

    // Sombra sutil en el suelo (barra de tareas)
    ctx.save();
    ctx.scale(1, 0.2);
    const grad = ctx.createRadialGradient(0, 0, 10, 0, 0, drawW * 0.42);
    grad.addColorStop(0, "rgba(0, 0, 0, 0.42)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, drawW * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.drawImage(img, -drawW / 2, -drawH, drawW, drawH);

    // Rubor procedural suave sobre zona de mejillas cuando el estado lo requiere
    if (blushIntensity > 0.05) {
      const cheekY = -drawH * 0.72;
      const cheekDX = drawW * 0.11;
      const r = Math.max(10, drawW * 0.07);
      for (const sx of [-1, 1]) {
        const bg = ctx.createRadialGradient(sx * cheekDX, cheekY, 1, sx * cheekDX, cheekY, r);
        bg.addColorStop(0, `rgba(255, 110, 150, ${blushIntensity * 0.55})`);
        bg.addColorStop(1, "rgba(255, 110, 150, 0)");
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(sx * cheekDX, cheekY, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
