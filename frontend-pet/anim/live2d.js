/**
 * Motor modular para Avatares Live2D Cubism 3/4/5 (.model3.json / .moc3)
 * usando PixiJS + pixi-live2d-display.
 * Requiere que el usuario proporcione live2dcubismcore.min.js en frontend-pet/vendor/.
 */
export class Live2DRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.app = null;
    this.model = null;
    this.active = false;
    this.currentPath = "";
    this.baseScale = 1.0;
    this.pointerX = 0;
    this.pointerY = 0;
    this.pointerActive = false;
    this._coreLoadPromise = null;
    this._pixelBuf = new Uint8Array(4);
    this.elapsed = 0;
    this.blinkTimer = 0;
    this.nextBlinkAt = 3.0;
    this.isBlinking = false;
    this.zoneReaction = null;
    this.zoneReactionTimer = 0;
    this.dropBounceY = 0;
    this.dropBounceVel = 0;
    this.expressionNames = [];
    this.motionGroups = [];
    this.lastAppliedExp = "";
    this.paramsSmooth = {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      cheek: 0,
      mouth: 0,
    };
  }

  async _ensureCubismCore(coreUrl) {
    if (window.Live2DCubismCore) return true;
    if (!coreUrl) return false;
    if (!this._coreLoadPromise) {
      this._coreLoadPromise = new Promise((resolve) => {
        const script = document.createElement("script");
        script.src = coreUrl;
        script.onload = () => resolve(Boolean(window.Live2DCubismCore));
        script.onerror = () => resolve(false);
        document.head.appendChild(script);
      });
    }
    return this._coreLoadPromise;
  }

  _ensurePixiApp() {
    if (this.app) return this.app;
    if (!window.PIXI) throw new Error("PIXI no está cargado.");
    this.app = new window.PIXI.Application({
      view: this.canvas,
      width: this.canvas.width,
      height: this.canvas.height,
      backgroundAlpha: 0,
      antialias: true,
      autoStart: false,
      preserveDrawingBuffer: false,
    });
    return this.app;
  }

  async loadModel(descriptor) {
    this.clear();
    if (!descriptor?.ok || !descriptor.url) {
      return { ok: false, error: descriptor?.error || "Descriptor Live2D inválido." };
    }

    if (!descriptor.coreInstalled && !window.Live2DCubismCore) {
      return {
        ok: false,
        missingCore: true,
        error: "Falta live2dcubismcore.min.js para cargar modelos Live2D (.moc3).",
      };
    }

    const coreReady = await this._ensureCubismCore(descriptor.coreUrl);
    if (!coreReady) {
      return {
        ok: false,
        missingCore: true,
        error: "No se pudo inicializar Live2DCubismCore.",
      };
    }

    const Live2DModel = window.PIXI?.live2d?.Live2DModel;
    if (!Live2DModel) {
      return { ok: false, error: "pixi-live2d-display no está disponible." };
    }

    try {
      const app = this._ensurePixiApp();
      const model = await Live2DModel.from(descriptor.url, {
        autoInteract: false,
      });

      const w = this.canvas.width;
      const h = this.canvas.height;
      const naturalW = Math.max(1, model.width);
      const naturalH = Math.max(1, model.height);
      this.baseScale = Math.min((w * 0.88) / naturalW, (h * 0.88) / naturalH);

      model.anchor.set(0.5, 1.0);
      model.scale.set(this.baseScale);
      model.x = w * 0.5;
      model.y = h * 0.97;

      app.stage.addChild(model);
      this.model = model;
      this.active = true;
      this.currentPath = descriptor.path || "";
      this._indexModelCatalog(model);
      return { ok: true };
    } catch (err) {
      console.warn("Error cargando modelo Live2D:", err);
      this.clear();
      return { ok: false, error: err?.message || String(err) };
    }
  }

  clear() {
    this.active = false;
    this.currentPath = "";
    if (this.model && this.app) {
      try {
        this.app.stage.removeChild(this.model);
        this.model.destroy({ children: true });
      } catch {}
    }
    this.model = null;
    if (this.app) {
      try {
        this.app.render();
      } catch {}
    }
  }

  setPointerLook(nx, ny, active) {
    this.pointerX = nx || 0;
    this.pointerY = ny || 0;
    this.pointerActive = Boolean(active);
  }

  _indexModelCatalog(model) {
    this.expressionNames = [];
    this.motionGroups = [];
    this.lastAppliedExp = "";
    try {
      const exps = model?.internalModel?.settings?.expressions;
      if (Array.isArray(exps)) {
        this.expressionNames = exps.map((e) => e.Name || e.name).filter(Boolean);
      }
      const motions = model?.internalModel?.settings?.motions;
      if (motions && typeof motions === "object") {
        this.motionGroups = Object.keys(motions);
      }
    } catch {}
  }

  _tryTriggerExpressionForState(state) {
    if (!this.model || this.expressionNames.length === 0) return;
    const patternsByState = {
      celebrando: /happy|joy|smile|win|star/i,
      alegre: /happy|joy|smile/i,
      deredere: /love|heart|blush|shy|tere/i,
      tehepero: /wink|tehe|fun|happy/i,
      smug: /smug|niyari|grin|confident/i,
      tsundere: /angry|pout|tsun|annoy/i,
      skirt_rejected_angry: /angry|mad|pout/i,
      skirt_shy_allow: /shy|blush|embarrass|tere|surpris/i,
      timida: /shy|blush|embarrass|tere/i,
      shock_anime: /shock|surpris|nani|wide/i,
      llorar: /cry|sad|tear|sorrow/i,
      dormida: /sleep|close/i,
    };
    const rx = patternsByState[state];
    if (!rx) {
      this.lastAppliedExp = "";
      return;
    }
    const match = this.expressionNames.find((n) => rx.test(n));
    if (match && match !== this.lastAppliedExp) {
      this.lastAppliedExp = match;
      try {
        this.model.expression(match);
      } catch {}
    }
  }

  triggerZoneReaction(reaction, duration = 1.6) {
    this.zoneReaction = reaction;
    this.zoneReactionTimer = Math.max(this.zoneReactionTimer, duration);
  }

  getZoneAt(clientX, clientY) {
    if (!this.active || !this.model) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = ((clientX - rect.left) / rect.width) * this.canvas.width;
    const py = ((clientY - rect.top) / rect.height) * this.canvas.height;
    try {
      const b = this.model.getBounds();
      if (!b || !b.contains(px, py) || b.height <= 0) return null;
      const ry = (py - b.y) / b.height;
      if (ry < 0.34) return "head";
      if (ry < 0.62) return "belly";
      return "skirt";
    } catch {
      return null;
    }
  }

  triggerTapReaction() {
    if (!this.model) return;
    this.dropBounceVel = -160;
    try {
      this.model.motion("TapBody") || this.model.motion("Tap") || this.model.motion("");
    } catch {}
  }

  triggerDropLanding(impact = 1.0) {
    const k = Math.min(1.8, Math.max(0.4, impact || 1.0));
    this.dropBounceVel = -140 * k;
  }

  hitTest(clientX, clientY) {
    if (!this.active || !this.model || !this.app) return false;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;

    const px = Math.floor(((clientX - rect.left) / rect.width) * this.canvas.width);
    const py = Math.floor(((clientY - rect.top) / rect.height) * this.canvas.height);
    if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return false;

    const gl = this.app.renderer?.gl;
    if (gl) {
      try {
        gl.readPixels(px, this.canvas.height - 1 - py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this._pixelBuf);
        if (this._pixelBuf[3] > 12) return true;
      } catch {}
    }

    try {
      const bounds = this.model.getBounds();
      return bounds.contains(px, py);
    } catch {
      return false;
    }
  }

  render(dt, backendState, smoothLevel, audioFrame, style) {
    if (!this.active || !this.model || !this.app) return;

    this.elapsed += dt;
    if (this.zoneReactionTimer > 0) {
      this.zoneReactionTimer = Math.max(0, this.zoneReactionTimer - dt);
      if (this.zoneReactionTimer === 0) this.zoneReaction = null;
    }

    this.dropBounceVel += 950 * dt;
    this.dropBounceY += this.dropBounceVel * dt;
    if (this.dropBounceY > 0) {
      this.dropBounceY = 0;
      this.dropBounceVel = 0;
    }

    // Parpadeo biológico
    this.blinkTimer += dt;
    if (!this.isBlinking && this.blinkTimer >= this.nextBlinkAt) {
      this.isBlinking = true;
      this.blinkTimer = 0;
      this.nextBlinkAt = 2.4 + Math.random() * 2.6;
    } else if (this.isBlinking && this.blinkTimer >= 0.14) {
      this.isBlinking = false;
      this.blinkTimer = 0;
    }

    const w = this.canvas.width;
    const h = this.canvas.height;
    const userScale = (style?.scale ?? 1.0) * (style?.zoom ?? 1.0);
    const offsetY = (style?.offsetY ?? 0.0) * 140;

    const effState = this.zoneReactionTimer > 0 && this.zoneReaction ? this.zoneReaction : (backendState || "idle");
    this._tryTriggerExpressionForState(effState);

    this.model.scale.set(this.baseScale * userScale);
    this.model.x = w * 0.5;
    this.model.y = h * 0.97 - offsetY + this.dropBounceY;

    if (this.pointerActive) {
      const lookX = w * 0.5 + this.pointerX * (w * 0.45);
      const lookY = h * 0.35 + this.pointerY * (h * 0.35);
      this.model.focus(lookX, lookY);
    }

    // Control expresivo continuo sobre parámetros estándar Cubism
    const coreModel = this.model.internalModel?.coreModel;
    if (coreModel && typeof coreModel.setParameterValueById === "function") {
      const rms = audioFrame?.rms || 0;
      const isTalking =
        effState === "hablando" || effState === "speaking" || effState === "explicando" || rms > 0.035;
      const mouthOpen = isTalking ? Math.min(1.0, Math.max(smoothLevel || 0, rms * 2.4)) : 0;

      const dampVal = (cur, tgt, spd) => cur + (tgt - cur) * (1 - Math.exp(-spd * dt));
      let tgtAngleX = this.pointerActive ? this.pointerX * 18 : Math.sin(this.elapsed * 0.65) * 4;
      let tgtAngleY = this.pointerActive ? -this.pointerY * 14 : Math.sin(this.elapsed * 0.45) * 2.5;
      let tgtAngleZ = Math.sin(this.elapsed * 0.85) * 3;
      let tgtBodyX = Math.sin(this.elapsed * 0.7) * 2.5;
      let tgtBodyZ = Math.sin(this.elapsed * 0.55) * 2.0;
      let tgtCheek = 0;

      if (effState === "skirt_shy_allow" || effState === "timida") {
        tgtAngleX = -14;
        tgtAngleY = -12;
        tgtAngleZ = -10 + Math.sin(this.elapsed * 9) * 2.5;
        tgtBodyX = -6;
        tgtBodyZ = -4;
        tgtCheek = 1.0;
      } else if (effState === "skirt_rejected_angry" || effState === "tsundere") {
        tgtAngleX = 18;
        tgtAngleY = 8;
        tgtAngleZ = -8;
        tgtCheek = 0.85;
      } else if (effState === "tehepero") {
        tgtAngleZ = 14 + Math.sin(this.elapsed * 3) * 3;
        tgtCheek = 0.7;
      } else if (effState === "pensando" || effState === "pensando_arquitectura") {
        tgtAngleX = 12;
        tgtAngleY = 10;
        tgtAngleZ = 8;
      } else if (effState === "celebrando" || effState === "alegre" || effState === "festejo_paz") {
        tgtAngleZ = Math.sin(this.elapsed * 4.5) * 9;
        tgtBodyX = Math.sin(this.elapsed * 4.5) * 5;
        tgtCheek = 0.55;
      } else if (effState === "dormida" || effState === "modo_gaming_dormida") {
        tgtAngleY = -18;
        tgtAngleZ = 8;
      }

      const ps = this.paramsSmooth;
      ps.angleX = dampVal(ps.angleX, tgtAngleX, 8);
      ps.angleY = dampVal(ps.angleY, tgtAngleY, 8);
      ps.angleZ = dampVal(ps.angleZ, tgtAngleZ, 8);
      ps.bodyX = dampVal(ps.bodyX, tgtBodyX, 6);
      ps.bodyZ = dampVal(ps.bodyZ, tgtBodyZ, 6);
      ps.cheek = dampVal(ps.cheek, tgtCheek, 10);
      ps.mouth = dampVal(ps.mouth, mouthOpen, 22);

      const safeSet = (id, val) => {
        try {
          coreModel.setParameterValueById(id, val);
        } catch {}
      };
      safeSet("ParamMouthOpenY", ps.mouth);
      safeSet("ParamAngleX", ps.angleX);
      safeSet("ParamAngleY", ps.angleY);
      safeSet("ParamAngleZ", ps.angleZ);
      safeSet("ParamBodyAngleX", ps.bodyX);
      safeSet("ParamBodyAngleZ", ps.bodyZ);
      safeSet("ParamCheek", ps.cheek);
      safeSet("ParamBreath", 0.5 + 0.5 * Math.sin(this.elapsed * 1.65));
      if (effState === "dormida" || effState === "modo_gaming_dormida") {
        safeSet("ParamEyeLOpen", 0);
        safeSet("ParamEyeROpen", 0);
      } else if (effState === "tehepero") {
        safeSet("ParamEyeLOpen", this.isBlinking ? 0 : 1);
        safeSet("ParamEyeROpen", 0);
      } else {
        const eyeVal = this.isBlinking ? 0 : 1;
        safeSet("ParamEyeLOpen", eyeVal);
        safeSet("ParamEyeROpen", eyeVal);
      }
    }

    this.model.update(Math.max(1, dt * 1000));
    this.app.render();
  }
}
