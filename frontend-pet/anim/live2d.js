/**
 * Motor modular para Avatares Live2D Cubism 3/4/5 (.model3.json / .moc3)
 * usando PixiJS + pixi-live2d-display.
 *
 * Incluye:
 * - Autocalibración diferencial de vértices al cargar (ubicación exacta de ojos y signos de ejes).
 * - Seguimiento ocular/cefálico calibrado con compresión radial suave (sin snap en círculo unitario).
 * - Descubrimiento completo de .exp3.json sueltos, .cdi3.json y .vtube.json de modelos VTuber.
 * - Coreografía adaptada de todas las emociones y bailes 3D con squash & stretch, anticipación y física viva.
 */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const damp = (cur, tgt, spd, dt) => cur + (tgt - cur) * (1 - Math.exp(-spd * Math.max(0.0001, dt)));

// Evitar que una emoción o pose cambie el atuendo, armas o marcas de agua que el usuario o el modelo tenga activos
const OUTFIT_PROP_PARAM_RX =
  /uniform|school|skirt|dress|outfit|cloth|jacket|coat|hat|glasses|wing|tail|weapon|staff|magicstaff|knife|scissors|wrench|pliers|hoe|baseball|bat|saw|shovel|hammer|crowbar|baton|axe|paint|watermark|brand|logo|^xf\d+/i;

const POSE_EXP_NAME_RX = /pose|arms|staff|behind\s*back|chest|yandere/i;

const SEMANTIC_RULES = {
  cheekPuff: [/cheekpuff|cheeckpuff|鼓腮|鼓脸/i, ["ParamCheekPuff"]],
  tongueOut: [/tongueout|tongue|舌/i, ["ParamTongue", "ParamMouthTongue"]],
  blush: [/blush|tere|paramcheek|红晕|腮红|脸红/i, ["ParamCheek", "Blush", "sideBlush"]],
  tears: [/^tears$|^crying$|^ll2$|cry|tear|哭|落泪|泪/i, ["Tears", "Crying", "ll2"]],
  sweat: [/^han$|sweat|汗/i, ["han", "ParamSweat"]],
  sparkle: [/^star$|^xx2$|sparkl|star|星星/i, ["Star", "xx2"]],
  dizzy: [/dizzy|swirl|^yy$|晕/i, ["yy"]],
  question: [/question|^wh$|问号/i, ["wh"]],
  gloom: [/gloom|dark|shadow|阴暗|黑化/i, ["Gloom1", "Gloom"]],
  squint: [/squint|dxyh|眯眯眼|挤眼|><\s*eyes/i, ["dxyh"]],
  hideEyes: [/hidedefault|hide\s*default/i, ["HideDefault"]],
  angrySign: [/faceangry|生气/i, ["Angry"]],
  earDroop: [/eardroop|压耳/i, ["ParamEarDroop"]],
  catMouth: [/w嘴巴|catmouth|mouthw/i, ["ParamCatMouth"]],
  shiver: [/shiver|tremble|抖/i, ["ParamShiver"]],
  mouthShrug: [/mouthshrug|shrug|努嘴|撅嘴/i, ["MouthShrug"]],
  mouthFunnel: [/mouthfunnel|funnel|嘟嘴/i, ["Funnel"]],
  mouthPucker: [/mouthpucker|pucker|宽窄嘴/i, ["mouthpucker"]],
  mouthWide: [/widemouth|wide\s*mouth/i, ["WideMouth"]],
  jawOpen: [/jawopen|下巴/i, ["JawOpen"]],
  mouthX: [/mouthx|歪嘴/i, ["mouthx"]],
  fangedSmile: [/fanged/i, ["FangedSmile"]],
};

export class Live2DRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.app = null;
    this.model = null;
    this.active = false;
    this.currentPath = "";
    this.baseScale = 1.0;

    // Puntero tanto en normalizado [-1..1] como en píxeles CSS relativos al canvas
    this.pointerX = 0;
    this.pointerY = 0;
    this.pointerClientX = 0;
    this.pointerClientY = 0;
    this.hasClientPointer = false;
    this.pointerActive = false;
    this.pointerIdleTimer = 99;

    this._coreLoadPromise = null;
    this._pluginLoadPromise = null;
    this._loadSeq = 0;
    this._hooksBound = false;
    this._pixelBuf = new Uint8Array(4);

    this.elapsed = 0;
    this.effState = "idle";
    this.stateElapsed = 0;

    this.blinkTimer = 0;
    this.nextBlinkAt = 3.0;
    this.isBlinking = false;

    this.zoneReaction = null;
    this.zoneReactionTimer = 0;
    this.appearTimer = 0;
    this.headpatTimer = 0;
    this.dizzyTimer = 0;
    this.dropBounceY = 0;
    this.dropBounceVel = 0;

    this.expressionNames = [];
    this.motionGroups = [];
    this.lastAppliedExp = "";
    this.extraExpressions = [];
    this.extraExpressionMap = new Map();
    this.activeCustomExpWeights = new Map();
    this.paramMeta = new Map();
    this.semanticParams = {};

    this.rigCalib = {
      eyeNormX: 0.5,
      eyeNormY: 0.22,
      eyeBallXSign: 1,
      eyeBallYSign: 1,
      headXSign: 1,
      headYSign: 1,
      bodyXSign: 1,
    };

    this.paramsSmooth = {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      eyeLOpen: 1,
      eyeROpen: 1,
      eyeLSmile: 0,
      eyeRSmile: 0,
      browLY: 0,
      browRY: 0,
      browLForm: 0,
      browRForm: 0,
      cheek: 0,
      mouthOpen: 0,
      mouthForm: 0,
      scaleX: 1,
      scaleY: 1,
      rotZ: 0,
      stageX: 0,
      stageY: 0,
      camScaleMult: 1.0,
    };

    this._frameTargets = {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      eyeLOpen: 1,
      eyeROpen: 1,
      eyeLSmile: 0,
      eyeRSmile: 0,
      browLY: 0,
      browRY: 0,
      browLForm: 0,
      browRForm: 0,
      cheek: 0,
      mouthOpen: 0,
      mouthForm: 0,
      breath: 0.5,
      extras: {},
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
        script.onerror = () => {
          this._coreLoadPromise = null;
          resolve(false);
        };
        document.head.appendChild(script);
      });
    }
    return this._coreLoadPromise;
  }

  async _ensureCubism4Plugin() {
    if (window.PIXI?.live2d?.Live2DModel) return true;
    if (!window.Live2DCubismCore || !window.PIXI) return false;
    if (!this._pluginLoadPromise) {
      this._pluginLoadPromise = new Promise((resolve) => {
        const script = document.createElement("script");
        script.src = "./node_modules/pixi-live2d-display/dist/cubism4.min.js";
        script.onload = () => resolve(Boolean(window.PIXI?.live2d?.Live2DModel));
        script.onerror = () => {
          this._pluginLoadPromise = null;
          resolve(false);
        };
        document.head.appendChild(script);
      });
    }
    return this._pluginLoadPromise;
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
      preserveDrawingBuffer: true,
    });
    return this.app;
  }

  async loadModel(descriptor) {
    const seq = ++this._loadSeq;
    this.clear({ invalidatePending: false });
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
    if (seq !== this._loadSeq) return { ok: false, cancelled: true };
    if (!coreReady) {
      return {
        ok: false,
        missingCore: true,
        error: "No se pudo inicializar Live2DCubismCore.",
      };
    }

    const pluginReady = await this._ensureCubism4Plugin();
    if (seq !== this._loadSeq) return { ok: false, cancelled: true };
    const Live2DModel = window.PIXI?.live2d?.Live2DModel;
    if (!pluginReady || !Live2DModel) {
      return { ok: false, error: "pixi-live2d-display no está disponible." };
    }

    try {
      const app = this._ensurePixiApp();
      const model = await Live2DModel.from(descriptor.url, {
        autoInteract: false,
      });

      if (seq !== this._loadSeq) {
        try {
          model.destroy({ children: true });
        } catch {}
        return { ok: false, cancelled: true };
      }

      while (app.stage.children.length > 0) {
        const leftover = app.stage.removeChildAt(0);
        try {
          leftover.destroy?.({ children: true });
        } catch {}
      }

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

      this._indexModelCatalog(model, descriptor.catalog || null);
      this._calibrateEyeAndHeadRig(model);
      this._bindInternalHooks(model);
      return { ok: true };
    } catch (err) {
      if (seq !== this._loadSeq) return { ok: false, cancelled: true };
      console.warn("Error cargando modelo Live2D:", err);
      this.clear({ invalidatePending: false });
      return { ok: false, error: err?.message || String(err) };
    }
  }

  clear({ invalidatePending = true } = {}) {
    if (invalidatePending) this._loadSeq += 1;
    this.active = false;
    this.currentPath = "";
    this._hooksBound = false;
    this.activeCustomExpWeights.clear();
    if (this.model && this.app) {
      try {
        this.app.stage.removeChild(this.model);
        this.model.destroy({ children: true });
      } catch {}
    }
    if (this.app?.stage) {
      while (this.app.stage.children.length > 0) {
        const leftover = this.app.stage.removeChildAt(0);
        try {
          leftover.destroy?.({ children: true });
        } catch {}
      }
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
    if (active) this.pointerIdleTimer = 0;
  }

  setPointerClient(clientX, clientY, active = true, moved = true) {
    if (typeof clientX === "number" && typeof clientY === "number") {
      this.pointerClientX = clientX;
      this.pointerClientY = clientY;
      this.hasClientPointer = true;
      const rect = this.canvas?.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) {
        this.pointerX = clamp(((clientX - rect.left) / rect.width - 0.5) * 2, -2, 2);
        this.pointerY = clamp(((clientY - rect.top) / rect.height - 0.5) * 2, -2, 2);
      }
    }
    this.pointerActive = Boolean(active);
    if (moved) this.pointerIdleTimer = 0;
  }

  _indexModelCatalog(model, catalog = null) {
    this.expressionNames = [];
    this.motionGroups = [];
    this.lastAppliedExp = "";
    this.extraExpressions = Array.isArray(catalog?.extraExpressions) ? catalog.extraExpressions : [];
    this.extraExpressionMap.clear();
    this.paramMeta.clear();
    this.semanticParams = {};

    try {
      const existingDiskNames = new Set(
        this.extraExpressions.map((e) => (e?.name || "").trim().toLowerCase()).filter(Boolean)
      );
      this._diskExpScanned = catalog !== null && Array.isArray(catalog?.extraExpressions);
      const exps = model?.internalModel?.settings?.expressions;
      if (Array.isArray(exps)) {
        this.expressionNames = exps
          .map((e) => (e.Name || e.name || "").trim())
          .filter((name) => name && (!this._diskExpScanned || existingDiskNames.has(name.toLowerCase())));
      }
      // Si el .model3.json no declaró Expressions (muy común en modelos VTS), indexar los .exp3.json sueltos
      for (const ex of this.extraExpressions) {
        if (!ex?.name) continue;
        this.extraExpressionMap.set(ex.name, ex);
        if (!this.expressionNames.includes(ex.name)) {
          this.expressionNames.push(ex.name);
        }
      }
      const motions = model?.internalModel?.settings?.motions;
      if (motions && typeof motions === "object") {
        this.motionGroups = Object.keys(motions);
      }
    } catch {}

    // Inventariar parámetros reales de coreModel + etiquetas .cdi3.json + rango .vtube.json
    const core = model?.internalModel?.coreModel;
    const labels = catalog?.paramLabels || {};
    const vtsList = Array.isArray(catalog?.vtubeMappings) ? catalog.vtubeMappings : [];

    if (core && typeof core.getParameterCount === "function") {
      const count = core.getParameterCount();
      const ids = core._parameterIds || [];
      for (let i = 0; i < count; i++) {
        const id = ids[i] || (typeof core.getParameterId === "function" ? core.getParameterId(i) : "");
        if (!id) continue;
        const min = typeof core.getParameterMinimumValue === "function" ? core.getParameterMinimumValue(i) : -1;
        const max = typeof core.getParameterMaximumValue === "function" ? core.getParameterMaximumValue(i) : 1;
        const def = typeof core.getParameterDefaultValue === "function" ? core.getParameterDefaultValue(i) : 0;
        const label = labels[id] || id;
        const vts = vtsList.find((v) => v.output === id);
        this.paramMeta.set(id, {
          id,
          index: i,
          min,
          max,
          def,
          label,
          vtsInput: vts?.input || "",
          searchable: `${id} ${label} ${vts?.input || ""} ${vts?.name || ""}`,
        });
      }
    }

    for (const [slot, [rx, fallbacks]] of Object.entries(SEMANTIC_RULES)) {
      const found = [];
      for (const meta of this.paramMeta.values()) {
        if (rx.test(meta.searchable)) {
          found.push(meta);
        }
      }
      if (found.length === 0 && Array.isArray(fallbacks)) {
        for (const fb of fallbacks) {
          if (this.paramMeta.has(fb)) found.push(this.paramMeta.get(fb));
        }
      }
      if (found.length > 0) {
        this.semanticParams[slot] = found;
      }
    }
  }

  _calibrateEyeAndHeadRig(model) {
    this.rigCalib = {
      eyeNormX: 0.5,
      eyeNormY: 0.22,
      eyeBallXSign: 1,
      eyeBallYSign: 1,
      headXSign: 1,
      headYSign: 1,
      bodyXSign: 1,
    };

    const im = model?.internalModel;
    const core = im?.coreModel;
    if (
      !im ||
      !core ||
      typeof core.getDrawableCount !== "function" ||
      typeof core.getDrawableVertexPositions !== "function" ||
      typeof im.getDrawableVertices !== "function" ||
      typeof core.saveParameters !== "function"
    ) {
      return;
    }

    try {
      const origW = Math.max(1, im.originalWidth || model.width || 1);
      const origH = Math.max(1, im.originalHeight || model.height || 1);
      const dCount = core.getDrawableCount();
      if (dCount <= 0) return;

      const sampleCoreCenters = () => {
        const out = new Float32Array(dCount * 2);
        for (let i = 0; i < dCount; i++) {
          const verts = core.getDrawableVertexPositions(i);
          if (!verts || verts.length < 2) continue;
          let sx = 0, sy = 0;
          const n = verts.length / 2;
          for (let k = 0; k < verts.length; k += 2) {
            sx += verts[k];
            sy += verts[k + 1];
          }
          out[i * 2] = sx / n;
          out[i * 2 + 1] = sy / n;
        }
        return out;
      };

      const resetNeutral = () => {
        core.loadParameters();
        for (const pid of ["ParamEyeBallX", "ParamEyeBallY", "ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleX", "ParamBodyAngleY"]) {
          try {
            core.setParameterValueById(pid, 0);
          } catch {}
        }
        core.update();
      };

      core.saveParameters();
      resetNeutral();
      const baseCenters = sampleCoreCenters();

      // 1. Sonda diferencial de ParamEyeBallX = +1 para localizar las pupilas exactas y su signo X
      try { core.setParameterValueById("ParamEyeBallX", 1); } catch {}
      core.update();
      const exCenters = sampleCoreCenters();

      let sumDx = 0;
      let sumWeight = 0;
      let sumCanvasX = 0;
      let sumCanvasY = 0;
      const eyeDrawables = [];

      for (let i = 0; i < dCount; i++) {
        const op = typeof core.getDrawableOpacity === "function" ? core.getDrawableOpacity(i) : 1;
        if (op <= 0.05) continue;
        const dx = exCenters[i * 2] - baseCenters[i * 2];
        if (Math.abs(dx) > 0.0015) {
          eyeDrawables.push(i);
          const lv = im.getDrawableVertices(i);
          if (lv && lv.length >= 2) {
            let lx = 0, ly = 0;
            const n = lv.length / 2;
            for (let k = 0; k < lv.length; k += 2) {
              lx += lv[k];
              ly += lv[k + 1];
            }
            const weight = Math.abs(dx) * n;
            sumDx += dx * n;
            sumWeight += weight;
            sumCanvasX += (lx / n) * weight;
            sumCanvasY += (ly / n) * weight;
          }
        }
      }

      if (sumWeight > 0) {
        this.rigCalib.eyeNormX = clamp(sumCanvasX / sumWeight / origW, 0.2, 0.8);
        this.rigCalib.eyeNormY = clamp(sumCanvasY / sumWeight / origH, 0.08, 0.55);
        this.rigCalib.eyeBallXSign = sumDx >= 0 ? 1 : -1;
      } else {
        // Fallback por IDs de drawable si el rig no usa ParamEyeBallX
        const ids = typeof core.getDrawableIds === "function" ? core.getDrawableIds() : [];
        let fx = 0, fy = 0, fc = 0;
        for (let i = 0; i < dCount; i++) {
          if (/eye|iris|pupil|瞳|目/i.test(ids[i] || "")) {
            const lv = im.getDrawableVertices(i);
            if (lv && lv.length >= 2) {
              for (let k = 0; k < lv.length; k += 2) {
                fx += lv[k];
                fy += lv[k + 1];
                fc++;
              }
              eyeDrawables.push(i);
            }
          }
        }
        if (fc > 0) {
          this.rigCalib.eyeNormX = clamp(fx / fc / origW, 0.2, 0.8);
          this.rigCalib.eyeNormY = clamp(fy / fc / origH, 0.08, 0.55);
        }
      }

      // 2. Sonda diferencial de ParamEyeBallY = +1 (en CoreModel +Y es arriba)
      resetNeutral();
      try { core.setParameterValueById("ParamEyeBallY", 1); } catch {}
      core.update();
      const eyCenters = sampleCoreCenters();
      let sumDy = 0;
      for (let i = 0; i < dCount; i++) {
        const dy = eyCenters[i * 2 + 1] - baseCenters[i * 2 + 1];
        if (Math.abs(dy) > 0.0015) sumDy += dy;
      }
      if (Math.abs(sumDy) > 0.002) {
        this.rigCalib.eyeBallYSign = sumDy >= 0 ? 1 : -1;
      }

      // 3. Sonda diferencial de cabeza (ParamAngleX / ParamAngleY) sobre las drawables oculares
      const probeSet = eyeDrawables.length > 0 ? eyeDrawables : Array.from({ length: Math.min(dCount, 40) }, (_, idx) => idx);
      resetNeutral();
      try { core.setParameterValueById("ParamAngleX", 25); } catch {}
      core.update();
      const axCenters = sampleCoreCenters();
      let headDx = 0;
      for (const idx of probeSet) headDx += axCenters[idx * 2] - baseCenters[idx * 2];
      if (Math.abs(headDx) > 0.002) {
        this.rigCalib.headXSign = headDx >= 0 ? 1 : -1;
      }

      resetNeutral();
      try { core.setParameterValueById("ParamAngleY", 25); } catch {}
      core.update();
      const ayCenters = sampleCoreCenters();
      let headDy = 0;
      for (const idx of probeSet) headDy += ayCenters[idx * 2 + 1] - baseCenters[idx * 2 + 1];
      if (Math.abs(headDy) > 0.002) {
        this.rigCalib.headYSign = headDy >= 0 ? 1 : -1;
      }

      resetNeutral();
      try { core.setParameterValueById("ParamBodyAngleX", 10); } catch {}
      core.update();
      const bxCenters = sampleCoreCenters();
      let bodyDx = 0;
      for (const idx of probeSet) bodyDx += bxCenters[idx * 2] - baseCenters[idx * 2];
      if (Math.abs(bodyDx) > 0.002) {
        this.rigCalib.bodyXSign = bodyDx >= 0 ? 1 : -1;
      }

      core.loadParameters();
      core.update();
    } catch {}
  }

  _bindInternalHooks(model) {
    const im = model?.internalModel;
    if (!im || typeof im.on !== "function") {
      this._hooksBound = false;
      return;
    }
    this._hooksBound = true;
    // Sustituir el focusController por círculo unitario de pixi-live2d-display por nuestro solver calibrado antes de física
    im.updateFocus = () => this._applyFocusAndPoseToCore();
    im.updateNaturalMovements = () => {};
    im.on("beforeModelUpdate", () => this._applyFaceDetailsToCore());
  }

  _getEyeCanvasPos() {
    const w = this.canvas?.width || 800;
    const h = this.canvas?.height || 760;
    const model = this.model;
    if (!model) return { x: w * 0.5, y: h * 0.25 };

    const im = model.internalModel;
    const PointCtor = typeof window !== "undefined" ? window.PIXI?.Point : null;
    if (im && im.originalWidth > 0 && im.originalHeight > 0 && typeof model.toGlobal === "function") {
      try {
        const arg = PointCtor
          ? new PointCtor(im.originalWidth * this.rigCalib.eyeNormX, im.originalHeight * this.rigCalib.eyeNormY)
          : { x: im.originalWidth * this.rigCalib.eyeNormX, y: im.originalHeight * this.rigCalib.eyeNormY };
        const pt = model.toGlobal(arg);
        if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          return { x: pt.x, y: pt.y };
        }
      } catch {}
    }

    try {
      const b = model.getBounds();
      if (b && b.width > 0 && b.height > 0) {
        return {
          x: b.x + b.width * this.rigCalib.eyeNormX,
          y: b.y + b.height * clamp(this.rigCalib.eyeNormY, 0.14, 0.34),
        };
      }
    } catch {}
    return { x: w * 0.5, y: h * 0.25 };
  }

  _selectExpressionsForState(state) {
    if (this.expressionNames.length === 0) return { nativeMatch: "", customTargets: [] };

    // Reglas combinables: una emoción puede activar expresiones faciales y/o pose VTuber nativa (.exp3.json)
    const rulesByState = {
      celebrando: [/^star$/i, /open\s*arms/i, /happy|joy|smile|win|mmy|^anya$/i],
      festejo_paz: [/^star$/i, /overhead\s*staff|open\s*arms/i, /fanged|happy|smile|^W$/i],
      alegre: [/fanged|happy|joy|smile|mmy|^anya$/i, /^star$/i],
      saludo: [/open\s*arms/i, /fanged|happy|smile|mmy/i],
      deredere: [/hand\s*on\s*chest/i, /^star$/i, /blush|^bl$|^wh$|love|heart|tere/i, /^W$/i],
      tehepero: [/wink|tehe|fanged|^W$/i, /sweat|^han$/i, /side\s*blush|blush|^bl$/i],
      smug: [/item\s*behind\s*back/i, /anya2|anya\b|fanged|smug|niyari|grin|confident/i],
      nya_cat: [/^W$|fanged|cat|nya/i, /mmy/i],
      puchero: [/side\s*blush|blush|^bl$/i, /angry|pout|^erd/i],
      tsundere: [/item\s*behind\s*back/i, /side\s*blush|blush|^bl$/i, /^erd|angry|pout|tsun|annoy|^han$/i],
      skirt_rejected_angry: [/angry|mad|pout|squinny|^erd/i, /blush|^bl$/i],
      skirt_shy_allow: [/hand\s*on\s*chest/i, /blush|^bl$/i, /sweat|^han$|^zx$|^erd/i],
      skirt_full_allow: [/blush|^bl$/i, /fanged|mmy|^W$/i],
      timida: [/hand\s*on\s*chest/i, /blush|^bl$|^wh$|shy|tere/i, /^d$/i],
      shock_anime: [/dead\s*eyes/i, /wide\s*mouth|sweat|^han$|^d$|^zx$|shock|surpris/i],
      llorar: [/crying|^ku$/i, /tears|gloom|^lks|^erd/i],
      mareado: [/^yy$|dizzy/i, /dead\s*eyes|gloom|^d$/i],
      cosquillas: [/squinny|mmy/i, /wide\s*mouth|fanged/i, /blush|^bl$/i],
      confundido: [/^wh$|question/i, /sweat|^han$/i],
      estirarse: [/open\s*arms/i, /mmy/i],
      pensando: [/hand\s*on\s*chest/i, /^mmy$/i],
      dormida: [/anyazzz|sleep|zzz/i],
      modo_gaming_dormida: [/anyazzz|sleep|zzz/i],
      bostezo: [/anyazzz|sleep/i, /sweat|^han$/i],
      pose_dinamica: [/overhead\s*staff|open\s*arms/i, /^star$/i],
      pose_acostada: [/hand\s*on\s*chest|item\s*behind\s*back/i, /mmy|^bl$/i],
      dance_breakdance: [/open\s*arms/i, /^star$/i, /fanged/i],
      baile_loser: [/item\s*behind\s*back/i, /squinny|fanged|^W$/i],
    };

    const patterns = rulesByState[state];
    if (!patterns) return { nativeMatch: "", customTargets: [] };

    const curUniform = this.paramMeta.get("SchoolUniform")?.def ?? 0;
    const customTargets = [];
    let posePicked = false;
    for (const rx of patterns) {
      const m = this.expressionNames.find((n) => rx.test(n) && !customTargets.includes(n));
      if (m && this.extraExpressionMap.has(m)) {
        const expObj = this.extraExpressionMap.get(m);
        const isPose = POSE_EXP_NAME_RX.test(m);
        if (isPose) {
          // No mezclar poses exclusivas de otro atuendo (ej. Open Arms con mangas negras del uniforme sobre vestido rosa)
          const uniParam = expObj?.parameters?.find((p) => /^SchoolUniform$/i.test(p.id));
          if (uniParam && Math.abs(uniParam.value - curUniform) > 0.3) continue;
          if (posePicked) continue;
          posePicked = true;
        }
        customTargets.push(m);
      }
    }

    let nativeMatch = "";
    for (const rx of patterns) {
      const m = this.expressionNames.find((n) => rx.test(n));
      if (m && !this.extraExpressionMap.has(m)) {
        nativeMatch = m;
        break;
      }
    }
    return { nativeMatch, customTargets };
  }

  _syncExpressionState(state, dt) {
    const { nativeMatch, customTargets } = this._selectExpressionsForState(state);

    // 1. Expresiones registradas nativamente en model3.json (ej. Frieren)
    if (this.model && typeof this.model.expression === "function") {
      if (nativeMatch && nativeMatch !== this.lastAppliedExp) {
        this.lastAppliedExp = nativeMatch;
        try {
          this.model.expression(nativeMatch);
        } catch {}
      } else if (!nativeMatch && this.lastAppliedExp) {
        this.lastAppliedExp = "";
        try {
          this.model.internalModel?.motionManager?.expressionManager?.resetExpression?.();
        } catch {}
      }
    }

    // 2. Capas suavizadas de expresiones .exp3.json sueltas (ej. RetrynowMiku VTS)
    const wanted = new Set(customTargets);
    for (const key of this.extraExpressionMap.keys()) {
      const curW = this.activeCustomExpWeights.get(key) || 0;
      const tgtW = wanted.has(key) ? 1 : 0;
      const spd = POSE_EXP_NAME_RX.test(key) ? 14 : 9.5;
      const nextW = damp(curW, tgtW, spd, dt);
      if (nextW < 0.005 && tgtW === 0) {
        this.activeCustomExpWeights.delete(key);
      } else {
        this.activeCustomExpWeights.set(key, nextW);
      }
    }
  }

  triggerZoneReaction(reaction, duration = 1.6) {
    this.zoneReaction = reaction;
    this.zoneReactionTimer = Math.max(this.zoneReactionTimer, duration);
  }

  triggerAppear() {
    this.appearTimer = 2.0;
    this.dropBounceVel = -180;
  }

  triggerHeadpat() {
    this.headpatTimer = 1.85;
  }

  triggerDizzy(duration = 4.0) {
    this.dizzyTimer = Math.max(this.dizzyTimer, duration);
  }

  getZoneAt(clientX, clientY) {
    if (!this.active || !this.model) return null;
    const rect = this.canvas?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const px = ((clientX - rect.left) / rect.width) * this.canvas.width;
    const py = ((clientY - rect.top) / rect.height) * this.canvas.height;
    try {
      const b = this.model.getBounds();
      if (!b || !b.contains(px, py) || b.height <= 0) return null;
      const ry = (py - b.y) / b.height;
      // Anclar límite cabeza justo debajo del centro de ojos calibrado (funciona tanto en cuerpo completo como vista VTuber)
      const headLimit = clamp(this.rigCalib.eyeNormY + 0.14, 0.28, 0.44);
      if (ry < headLimit) return "head";
      if (ry < 0.64) return "belly";
      return "skirt";
    } catch {
      return null;
    }
  }

  triggerTapReaction() {
    if (!this.model) return;
    this.dropBounceVel = -165;
    try {
      this.model.motion("TapBody") || this.model.motion("Tap");
    } catch {}
  }

  triggerDropLanding(impact = 1.0) {
    const k = clamp(impact || 1.0, 0.4, 1.8);
    this.dropBounceVel = -150 * k;
  }

  hitTest(clientX, clientY) {
    if (!this.active || !this.model || !this.app) return false;
    const rect = this.canvas?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;

    const px = Math.floor(((clientX - rect.left) / rect.width) * this.canvas.width);
    const py = Math.floor(((clientY - rect.top) / rect.height) * this.canvas.height);
    if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return false;

    const gl = this.app.renderer?.gl;
    if (gl) {
      try {
        gl.readPixels(px, this.canvas.height - 1 - py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this._pixelBuf);
        return this._pixelBuf[3] > 18;
      } catch {}
    }

    try {
      const bounds = this.model.getBounds();
      return bounds.contains(px, py);
    } catch {
      return false;
    }
  }

  _safeSet(id, val) {
    const core = this.model?.internalModel?.coreModel;
    if (!core || typeof core.setParameterValueById !== "function" || !Number.isFinite(val)) return;
    try {
      core.setParameterValueById(id, val);
    } catch {}
  }

  _setSemantic(slotName, norm01) {
    const list = this.semanticParams[slotName];
    if (!list || list.length === 0) return;
    const k = clamp(norm01, 0, 1);
    for (const meta of list) {
      if (OUTFIT_PROP_PARAM_RX.test(meta.id)) continue;
      const target = meta.def + (meta.max - meta.def) * k;
      this._safeSet(meta.id, target);
    }
  }

  _applyFocusAndPoseToCore() {
    if (!this.model) return;
    const t = this._frameTargets;
    const cal = this.rigCalib;
    const ps = this.paramsSmooth;

    this._safeSet("ParamAngleX", ps.angleX * cal.headXSign);
    this._safeSet("ParamAngleY", ps.angleY * cal.headYSign);
    this._safeSet("ParamAngleZ", ps.angleZ);
    this._safeSet("ParamBodyAngleX", ps.bodyX * cal.bodyXSign);
    this._safeSet("ParamBodyAngleY", ps.bodyY);
    this._safeSet("ParamBodyAngleZ", ps.bodyZ);
    this._safeSet("ParamEyeBallX", ps.eyeBallX * cal.eyeBallXSign);
    this._safeSet("ParamEyeBallY", ps.eyeBallY * cal.eyeBallYSign);
    // Enviar apertura ocular antes de física para activar el rebote de brillos y pestañas
    this._safeSet("ParamEyeLOpen", ps.eyeLOpen);
    this._safeSet("ParamEyeROpen", ps.eyeROpen);
    this._safeSet("ParamBreath", t.breath);
    if (this.paramMeta.has("Watermark")) this._safeSet("Watermark", 1);

    // Aplicar poses de brazos VTS (ej. Open Arms, Hand on Chest Pose, Item Behind Back) antes de la física
    for (const [expName, w] of this.activeCustomExpWeights.entries()) {
      if (w <= 0.01) continue;
      const exp = this.extraExpressionMap.get(expName);
      if (!exp || !POSE_EXP_NAME_RX.test(expName)) continue;
      for (const p of exp.parameters) {
        if (OUTFIT_PROP_PARAM_RX.test(p.id)) continue;
        const meta = this.paramMeta.get(p.id);
        const defVal = meta ? meta.def : 0;
        if (/armshidden|^pose/i.test(p.id)) {
          // Las visibilidades de pose conmutan limpiamente en 0.5 para no superponer 4 brazos
          this._safeSet(p.id, w >= 0.5 ? p.value : defVal);
        } else {
          this._safeSet(p.id, defVal + (p.value - defVal) * w);
        }
      }
    }
  }

  _applyFaceDetailsToCore() {
    if (!this.model) return;
    const ps = this.paramsSmooth;
    const cal = this.rigCalib;
    const t = this._frameTargets;

    // Mantener torso coherente tras physics3.json (algunos rigs invierten ParamBodyAngleX con reflect=true)
    this._safeSet("ParamAngleX", ps.angleX * cal.headXSign);
    this._safeSet("ParamAngleY", ps.angleY * cal.headYSign);
    this._safeSet("ParamAngleZ", ps.angleZ);
    this._safeSet("ParamBodyAngleX", ps.bodyX * cal.bodyXSign);
    this._safeSet("ParamBodyAngleY", ps.bodyY);
    this._safeSet("ParamBodyAngleZ", ps.bodyZ);
    if (this.paramMeta.has("Watermark")) this._safeSet("Watermark", 1);

    // 1. Parámetros continuos base de ojos, cejas, boca y rubor
    this._safeSet("ParamEyeLOpen", ps.eyeLOpen);
    this._safeSet("ParamEyeROpen", ps.eyeROpen);
    this._safeSet("ParamEyeLSmile", ps.eyeLSmile);
    this._safeSet("ParamEyeRSmile", ps.eyeRSmile);
    this._safeSet("ParamBrowLY", ps.browLY);
    this._safeSet("ParamBrowRY", ps.browRY);
    this._safeSet("ParamBrowLForm", ps.browLForm);
    this._safeSet("ParamBrowRForm", ps.browRForm);
    this._safeSet("ParamBrowRForm2", (ps.browLForm + ps.browRForm) * 0.5);
    this._safeSet("ParamCheek", ps.cheek);

    this._safeSet("ParamMouthOpenY", ps.mouthOpen);
    this._safeSet("ParamMouthForm", ps.mouthForm);
    if (this.paramMeta.has("JawOpen")) {
      this._safeSet("JawOpen", clamp(ps.mouthOpen * 0.65, 0, 1));
    }

    // 2. Capas expresivas combinadas de .exp3.json (sin sobrescribir vestuario/armas)
    for (const [expName, w] of this.activeCustomExpWeights.entries()) {
      if (w <= 0.01 || POSE_EXP_NAME_RX.test(expName)) continue;
      const exp = this.extraExpressionMap.get(expName);
      if (!exp) continue;
      for (const p of exp.parameters) {
        if (OUTFIT_PROP_PARAM_RX.test(p.id)) continue;
        const meta = this.paramMeta.get(p.id);
        const defVal = meta ? meta.def : 0;
        if (/hide/i.test(p.id)) {
          this._safeSet(p.id, w >= 0.45 ? p.value : defVal);
        } else if (/^Param(Eye|Brow)/i.test(p.id)) {
          const baseMap = {
            ParamEyeLOpen: ps.eyeLOpen,
            ParamEyeROpen: ps.eyeROpen,
            ParamEyeLSmile: ps.eyeLSmile,
            ParamEyeRSmile: ps.eyeRSmile,
            ParamBrowLY: ps.browLY,
            ParamBrowRY: ps.browRY,
            ParamBrowLForm: ps.browLForm,
            ParamBrowRForm: ps.browRForm,
          };
          const curBase = baseMap[p.id] ?? defVal;
          const nextV = p.blend === "Multiply" ? curBase * (1 + (p.value - 1) * w) : curBase + p.value * w;
          this._safeSet(p.id, meta ? clamp(nextV, meta.min, meta.max) : nextV);
        } else {
          this._safeSet(p.id, defVal + (p.value - defVal) * w);
        }
      }
    }

    // 3. Canales semánticos nativos detectados en .cdi3.json / .vtube.json (mejillas infladas, lengua, ?...)
    if (t.extras) {
      for (const [slot, val] of Object.entries(t.extras)) {
        if (val > 0.01) this._setSemantic(slot, val);
      }
    }
    if (ps.cheek > 0.05) {
      this._setSemantic("blush", ps.cheek);
    }
  }

  _computeStateChoreography(effState, se, elapsed, smoothLevel, audioFrame, gazeX, gazeY, gazeWeight) {
    const t = this._frameTargets;
    t.extras = {};

    const ant = clamp(se / 0.14, 0, 1);
    const over = se < 0.42 ? 1 + Math.sin(clamp((se - 0.10) / 0.32, 0, 1) * Math.PI) * 0.16 : 1.0;

    // Base viva (respiración + mirada al puntero o micro-observación natural)
    const ambX = Math.sin(elapsed * 0.55) * 4.5 + Math.sin(elapsed * 1.25) * 1.5;
    const ambY = Math.sin(elapsed * 0.42) * 2.5;
    const eyeAmbX = Math.sin(elapsed * 0.7) * 0.14;
    const eyeAmbY = Math.sin(elapsed * 0.5) * 0.06;

    const trackMix = this.pointerActive ? gazeWeight : 0;
    let tgtAngleX = ambX * (1 - trackMix) + gazeX * 26 * trackMix;
    let tgtAngleY = ambY * (1 - trackMix) + gazeY * 22 * trackMix;
    let tgtAngleZ = (-gazeX * gazeY * 9) * trackMix + Math.sin(elapsed * 0.85) * 2.8;
    let tgtBodyX = Math.sin(elapsed * 0.65) * 2.2 * (1 - trackMix * 0.5) + gazeX * 9 * trackMix;
    let tgtBodyY = Math.sin(elapsed * 0.9) * 1.5 + gazeY * 6 * trackMix;
    let tgtBodyZ = Math.sin(elapsed * 0.55) * 1.8 + gazeX * 3.5 * trackMix;
    let tgtEyeBallX = eyeAmbX * (1 - trackMix) + gazeX * trackMix;
    let tgtEyeBallY = eyeAmbY * (1 - trackMix) + gazeY * trackMix;

    let tgtEyeLOpen = 1.0;
    let tgtEyeROpen = 1.0;
    // Sonrisa cálida y mirada expresiva natural al ver hacia el usuario
    const lookingAtUser = trackMix > 0.3 && Math.abs(gazeX) < 0.38 && Math.abs(gazeY) < 0.35;
    let tgtEyeLSmile = lookingAtUser ? 0.24 : 0.0;
    let tgtEyeRSmile = lookingAtUser ? 0.24 : 0.0;
    let tgtBrowLY = lookingAtUser ? 0.08 : 0.0;
    let tgtBrowRY = lookingAtUser ? 0.08 : 0.0;
    let tgtBrowLForm = 0.0;
    let tgtBrowRForm = 0.0;
    let tgtCheek = 0.0;
    let tgtMouthForm = lookingAtUser ? 0.32 : 0.18;
    let tgtBreath = 0.5 + 0.5 * Math.sin(elapsed * 1.75);

    let scaleX = 1.0;
    let scaleY = 1.0;
    let rotZ = 0.0;
    let stageX = 0.0;
    let stageY = 0.0;

    // Habla / LipSync con variación de vocales y microexpresión facial
    const rms = audioFrame?.rms || 0;
    const env = audioFrame?.env || rms;
    const isTalking =
      effState === "hablando" || effState === "speaking" || effState === "explicando" || rms > 0.035 || smoothLevel > 0.05;
    let tgtMouthOpen = isTalking ? clamp(Math.max(smoothLevel || 0, env * 2.4), 0, 1.0) : 0.0;
    if (isTalking) {
      const syll = Math.sin(elapsed * 13.5);
      tgtMouthForm += syll * 0.26;
      tgtBrowLY += (audioFrame?.onset ? 0.28 : 0.08) + env * 0.25;
      tgtBrowRY += (audioFrame?.onset ? 0.28 : 0.08) + env * 0.25;
      t.extras.mouthX = Math.sin(elapsed * 4.2) * 0.16;
      if (syll > 0.42) t.extras.mouthFunnel = 0.38 * tgtMouthOpen;
      else if (syll < -0.42) t.extras.mouthWide = 0.38 * tgtMouthOpen;
    }

    // Coreografía específica por estado (adaptación completa de gestos 3D + puntos fuertes VTuber)
    if (effState === "puchero") {
      const bounce = se < 0.16 ? (1 - ant) * 0.018 : Math.sin(elapsed * 3.8) * 0.005;
      tgtAngleX = -6 + gazeX * 7 * trackMix;
      tgtAngleY = -10 * over;
      tgtAngleZ = -10 + Math.sin(elapsed * 3.0) * 2.0;
      tgtBodyY = 5;
      tgtBodyZ = -4;
      tgtEyeBallX = 0.25 + gazeX * 0.4 * trackMix;
      tgtEyeBallY = 0.35;
      tgtBrowLY = -0.55;
      tgtBrowRY = -0.55;
      tgtBrowLForm = -0.85;
      tgtBrowRForm = -0.85;
      tgtCheek = 0.78;
      tgtMouthForm = -0.7;
      tgtMouthOpen = 0;
      t.extras.cheekPuff = 1.0;
      t.extras.mouthShrug = 0.9;
      t.extras.mouthPucker = 0.65;
      stageY = bounce;
      scaleY = 0.985;
      scaleX = 1.015;
    } else if (effState === "smug" || effState === "niyari") {
      const giggle = Math.sin(elapsed * 9.5) * 0.005 * Math.exp(-Math.max(0, se - 0.2) * 0.35);
      tgtAngleX = 9 + gazeX * 14 * trackMix;
      tgtAngleY = 9;
      tgtAngleZ = -11;
      tgtBodyX = -6;
      tgtBodyZ = -4;
      tgtEyeLOpen = 0.72;
      tgtEyeROpen = 0.72;
      tgtEyeLSmile = 0.55;
      tgtEyeRSmile = 0.55;
      tgtBrowLY = 0.55;
      tgtBrowRY = -0.35;
      tgtBrowLForm = 0.3;
      tgtBrowRForm = -0.45;
      tgtCheek = 0.35;
      tgtMouthForm = 0.92;
      t.extras.fangedSmile = 1.0;
      stageY = -Math.abs(giggle);
      rotZ = -0.025;
    } else if (effState === "tsundere") {
      const snap = se < 0.18 ? -16 * (1 - ant) : 0;
      tgtAngleX = -24 + snap * 0.3;
      tgtAngleY = 7;
      tgtAngleZ = 9;
      tgtBodyX = -10;
      tgtBodyZ = 4;
      // Mirada de reojo hacia el usuario aunque la cabeza esté volteada
      tgtEyeBallX = 0.68 + gazeX * 0.3 * trackMix;
      tgtEyeBallY = -0.05;
      tgtBrowLY = -0.65;
      tgtBrowRY = -0.65;
      tgtBrowLForm = -0.9;
      tgtBrowRForm = -0.9;
      tgtCheek = 0.92;
      tgtMouthForm = -0.6;
      t.extras.angrySign = 0.85;
      t.extras.earDroop = 0.5;
      rotZ = 0.022;
    } else if (effState === "timida" || effState === "apenada") {
      tgtAngleX = -10 + Math.sin(elapsed * 2.2) * 3;
      tgtAngleY = -13;
      tgtAngleZ = -10 + Math.sin(elapsed * 8.5) * 2.5;
      tgtBodyX = -5;
      tgtBodyZ = -4;
      tgtEyeBallX = -0.25 + gazeX * 0.35 * trackMix;
      tgtEyeBallY = -0.25;
      tgtBrowLY = -0.35;
      tgtBrowRY = -0.35;
      tgtBrowLForm = 0.85;
      tgtBrowRForm = 0.85;
      tgtCheek = 1.0;
      tgtMouthForm = -0.35;
      t.extras.shiver = 0.85;
      t.extras.earDroop = 0.9;
      scaleX = 0.98;
      scaleY = 0.975;
    } else if (effState === "tehepero") {
      tgtAngleX = 6;
      tgtAngleY = 5;
      tgtAngleZ = 17 + Math.sin(elapsed * 3.4) * 3.5;
      tgtBodyX = 5;
      tgtBodyZ = 4;
      tgtEyeLOpen = 1.0;
      tgtEyeROpen = 0.0;
      tgtEyeLSmile = 0.45;
      tgtEyeRSmile = 1.0;
      tgtBrowLY = 0.45;
      tgtBrowRY = -0.2;
      tgtCheek = 0.72;
      tgtMouthForm = 1.0;
      tgtMouthOpen = Math.max(tgtMouthOpen, 0.38);
      t.extras.tongueOut = 1.0;
      t.extras.sweat = 0.85;
      rotZ = 0.035;
      const pop = se < 0.25 ? Math.sin((se / 0.25) * Math.PI) * 0.025 : 0;
      stageY = -pop;
    } else if (effState === "skirt_shy_allow") {
      const shySq = se < 0.18 ? (se / 0.18) * 0.035 : 0.035;
      tgtAngleX = -17;
      tgtAngleY = -15;
      tgtAngleZ = -12 + Math.sin(elapsed * 11.5) * 2.6;
      tgtBodyX = -8;
      tgtBodyY = -6;
      tgtBodyZ = -6;
      tgtEyeBallX = -0.45;
      tgtEyeBallY = 0.32;
      tgtEyeLOpen = 0.78;
      tgtEyeROpen = 0.78;
      tgtBrowLY = -0.45;
      tgtBrowRY = -0.45;
      tgtBrowLForm = 0.9;
      tgtBrowRForm = 0.9;
      tgtCheek = 1.0;
      tgtMouthForm = -0.45;
      tgtBreath = 0.5 + 0.5 * Math.sin(elapsed * 4.5);
      t.extras.sweat = 0.9;
      t.extras.shiver = 0.75;
      t.extras.earDroop = 0.85;
      stageY = shySq * 0.6;
      scaleY = 0.955;
      scaleX = 1.025;
      rotZ = -0.028;
    } else if (effState === "skirt_rejected_angry") {
      const kick = Math.sin(elapsed * 16) * 0.01 * Math.exp(-se * 1.4);
      tgtAngleX = 20;
      tgtAngleY = 8;
      tgtAngleZ = -10 + Math.sin(elapsed * 14) * 3;
      tgtBodyX = -10;
      tgtEyeLOpen = 1.15;
      tgtEyeROpen = 1.15;
      tgtBrowLY = -0.9;
      tgtBrowRY = -0.9;
      tgtBrowLForm = -1.0;
      tgtBrowRForm = -1.0;
      tgtCheek = 1.0;
      tgtMouthForm = -0.85;
      tgtMouthOpen = Math.max(tgtMouthOpen, 0.45);
      t.extras.angrySign = 1.0;
      stageY = -0.025 + kick;
      scaleY = 1.03;
      scaleX = 0.97;
    } else if (effState === "skirt_full_allow") {
      tgtAngleX = -10 + gazeX * 12 * trackMix;
      tgtAngleY = -6;
      tgtAngleZ = 9 + Math.sin(elapsed * 2.6) * 2.5;
      tgtEyeLSmile = 0.72;
      tgtEyeRSmile = 0.72;
      tgtCheek = 0.95;
      tgtMouthForm = 0.85;
    } else if (effState === "celebrando" || effState === "alegre" || effState === "festejo_paz") {
      const beat = Math.abs(Math.sin(elapsed * 5.2));
      tgtAngleX = gazeX * 14 * trackMix + Math.sin(elapsed * 2.6) * 6;
      tgtAngleY = 6 + beat * 6;
      tgtAngleZ = Math.sin(elapsed * 5.2) * 11;
      tgtBodyX = Math.sin(elapsed * 5.2) * 6;
      tgtBodyZ = Math.sin(elapsed * 5.2) * 5;
      tgtEyeLSmile = 0.92;
      tgtEyeRSmile = 0.92;
      tgtBrowLY = 0.45;
      tgtBrowRY = 0.45;
      tgtCheek = 0.6;
      tgtMouthForm = 1.0;
      t.extras.sparkle = 1.0;
      stageY = -beat * 0.045;
      scaleY = 1.0 + (beat - 0.5) * 0.045;
      scaleX = 1.0 - (beat - 0.5) * 0.03;
      rotZ = Math.sin(elapsed * 5.2) * 0.025;
    } else if (effState === "deredere" || effState === "enamorada") {
      tgtAngleX = Math.sin(elapsed * 1.9) * 8 + gazeX * 12 * trackMix;
      tgtAngleY = 5;
      tgtAngleZ = Math.sin(elapsed * 1.9) * 11;
      tgtBodyX = Math.sin(elapsed * 1.9) * 6;
      tgtBodyZ = Math.sin(elapsed * 1.9) * 5;
      tgtEyeLSmile = 0.85;
      tgtEyeRSmile = 0.85;
      tgtBrowLY = 0.35;
      tgtBrowRY = 0.35;
      tgtBrowLForm = 0.4;
      tgtBrowRForm = 0.4;
      tgtCheek = 1.0;
      tgtMouthForm = 0.9;
      t.extras.sparkle = 0.9;
      t.extras.catMouth = 0.7;
    } else if (effState === "nya_cat") {
      const sway = Math.sin(elapsed * 4.4);
      tgtAngleX = sway * 10;
      tgtAngleY = 4 + Math.abs(sway) * 4;
      tgtAngleZ = sway * 12;
      tgtBodyX = sway * 7;
      tgtBodyZ = sway * 6;
      tgtEyeLSmile = 0.7;
      tgtEyeRSmile = 0.7;
      tgtCheek = 0.55;
      tgtMouthForm = 0.95;
      t.extras.catMouth = 1.0;
      t.extras.fangedSmile = 1.0;
      stageY = -Math.abs(sway) * 0.025;
      rotZ = sway * 0.03;
    } else if (effState === "llorar") {
      const sob = Math.max(0, Math.sin(elapsed * 7.2));
      tgtAngleY = -14 - sob * 5;
      tgtAngleZ = Math.sin(elapsed * 3.1) * 7;
      tgtBodyY = -7 - sob * 3;
      tgtEyeLOpen = 0.25;
      tgtEyeROpen = 0.25;
      tgtEyeLSmile = 0.9;
      tgtEyeRSmile = 0.9;
      tgtBrowLY = -0.65;
      tgtBrowRY = -0.65;
      tgtBrowLForm = 1.0;
      tgtBrowRForm = 1.0;
      tgtCheek = 0.75;
      tgtMouthForm = -0.9;
      tgtMouthOpen = Math.max(tgtMouthOpen, 0.35 + sob * 0.35);
      tgtBreath = 0.5 + 0.5 * Math.sin(elapsed * 6.5);
      t.extras.tears = 1.0;
      t.extras.gloom = 0.85;
      t.extras.earDroop = 1.0;
      stageY = sob * 0.015;
      scaleY = 0.975 - sob * 0.02;
    } else if (effState === "shock_anime" || effState === "nani") {
      const hop = se < 0.22 ? Math.sin((se / 0.22) * Math.PI) * 0.055 : 0;
      tgtAngleX = Math.sin(elapsed * 26) * 2.5 * Math.exp(-se * 2.0);
      tgtAngleY = 12 * over;
      tgtAngleZ = -4;
      tgtBodyY = 5;
      tgtEyeLOpen = 1.3;
      tgtEyeROpen = 1.3;
      tgtEyeBallX = Math.sin(elapsed * 35) * 0.08 * Math.exp(-se * 2);
      tgtBrowLY = 0.9;
      tgtBrowRY = 0.9;
      tgtBrowLForm = 0.8;
      tgtBrowRForm = 0.8;
      tgtMouthForm = -0.35;
      tgtMouthOpen = Math.max(tgtMouthOpen, 0.85);
      t.extras.sweat = 0.9;
      t.extras.shiver = 0.8;
      t.extras.mouthWide = 0.9;
      stageY = -hop;
      scaleY = 1.0 + hop * 1.1;
      scaleX = 1.0 - hop * 0.6;
    } else if (effState === "mareado") {
      tgtAngleX = Math.sin(elapsed * 3.8) * 18;
      tgtAngleY = Math.cos(elapsed * 3.8) * 12 - 4;
      tgtAngleZ = Math.sin(elapsed * 2.7) * 16;
      tgtBodyX = Math.sin(elapsed * 3.8) * 7;
      tgtBodyZ = Math.cos(elapsed * 2.7) * 7;
      tgtEyeBallX = Math.cos(elapsed * 6.0) * 0.7;
      tgtEyeBallY = Math.sin(elapsed * 6.0) * 0.7;
      tgtEyeLOpen = 0.55;
      tgtEyeROpen = 0.42;
      tgtBrowLY = -0.3;
      tgtBrowRY = 0.4;
      tgtMouthForm = -0.5;
      tgtMouthOpen = 0.25;
      t.extras.dizzy = 1.0;
      t.extras.gloom = 0.75;
      t.extras.mouthX = 0.6;
      rotZ = Math.sin(elapsed * 2.7) * 0.045;
    } else if (effState === "cosquillas" || effState === "belly_tickles") {
      const laugh = Math.abs(Math.sin(elapsed * 12));
      tgtAngleX = Math.sin(elapsed * 9) * 14;
      tgtAngleY = 8;
      tgtAngleZ = Math.sin(elapsed * 11) * 15;
      tgtBodyZ = Math.sin(elapsed * 9) * 8;
      tgtEyeLOpen = 0.0;
      tgtEyeROpen = 0.0;
      tgtEyeLSmile = 1.0;
      tgtEyeRSmile = 1.0;
      tgtCheek = 1.0;
      tgtMouthForm = 1.0;
      tgtMouthOpen = 0.65 + laugh * 0.3;
      t.extras.squint = 1.0;
      t.extras.mouthWide = 1.0;
      stageY = -laugh * 0.025;
      scaleY = 1.0 - laugh * 0.03;
      scaleX = 1.0 + laugh * 0.025;
      rotZ = Math.sin(elapsed * 11) * 0.035;
    } else if (effState === "belly_defend") {
      tgtAngleX = 16;
      tgtAngleY = -6;
      tgtAngleZ = -9;
      tgtBodyY = -5;
      tgtBrowLY = -0.7;
      tgtBrowRY = -0.7;
      tgtBrowLForm = -0.8;
      tgtBrowRForm = -0.8;
      tgtCheek = 0.85;
      tgtMouthForm = -0.75;
      stageY = 0.02;
    } else if (effState === "confundido") {
      tgtAngleX = 7;
      tgtAngleY = 5;
      tgtAngleZ = 16;
      tgtEyeBallX = 0.3;
      tgtEyeBallY = 0.35;
      tgtBrowLY = 0.65;
      tgtBrowRY = -0.35;
      tgtBrowLForm = 0.5;
      tgtBrowRForm = -0.4;
      tgtMouthForm = -0.25;
      t.extras.question = 1.0;
      t.extras.sweat = 0.6;
      t.extras.mouthX = 0.45;
      rotZ = 0.028;
    } else if (effState === "pensando" || effState === "pensando_arquitectura") {
      tgtAngleX = 13;
      tgtAngleY = 11;
      tgtAngleZ = 9;
      tgtBodyX = 4;
      tgtEyeBallX = 0.62;
      tgtEyeBallY = 0.6;
      tgtBrowLY = 0.25;
      tgtBrowRY = -0.3;
      tgtMouthForm = -0.15;
    } else if (effState === "estirarse") {
      const st = Math.sin(clamp(se / 2.2, 0, 1) * Math.PI);
      tgtAngleY = st * 17;
      tgtAngleZ = Math.sin(elapsed * 1.8) * 6;
      tgtBodyY = st * 8;
      tgtEyeLOpen = 1 - st * 0.85;
      tgtEyeROpen = 1 - st * 0.85;
      tgtEyeLSmile = st * 0.8;
      tgtEyeRSmile = st * 0.8;
      tgtBreath = 0.5 + st * 0.5;
      tgtMouthOpen = st > 0.35 && st < 0.8 ? 0.35 : 0;
      scaleY = 1.0 + st * 0.05;
      scaleX = 1.0 - st * 0.03;
      stageY = -st * 0.02;
    } else if (effState === "bostezo" || effState === "idle_sleepy_nod") {
      const yw = Math.sin(clamp((se - 0.3) / 1.8, 0, 1) * Math.PI);
      tgtAngleY = -12 + Math.sin(elapsed * 1.4) * 5;
      tgtAngleZ = 9;
      tgtEyeLOpen = 0.22;
      tgtEyeROpen = 0.22;
      tgtMouthOpen = Math.max(0, yw * 0.88);
      tgtMouthForm = -0.3;
      t.extras.sweat = 0.4;
      scaleY = 0.99 - yw * 0.015;
    } else if (effState === "dormida" || effState === "modo_gaming_dormida") {
      tgtAngleX = Math.sin(elapsed * 0.5) * 3;
      tgtAngleY = -17 + Math.sin(elapsed * 1.1) * 2.5;
      tgtAngleZ = 9;
      tgtBodyY = -3;
      tgtEyeLOpen = 0;
      tgtEyeROpen = 0;
      tgtMouthOpen = 0.08 * (0.5 + 0.5 * Math.sin(elapsed * 1.1));
      tgtMouthForm = 0.2;
      tgtBreath = 0.5 + 0.5 * Math.sin(elapsed * 1.1);
    } else if (effState === "asentir") {
      const nod = Math.sin(elapsed * 10.5);
      tgtAngleY = nod * 18;
      tgtBodyY = nod * 4;
      tgtEyeLSmile = 0.55;
      tgtEyeRSmile = 0.55;
      tgtMouthForm = 0.65;
    } else if (effState === "negar") {
      const shake = Math.sin(elapsed * 12.0);
      tgtAngleX = shake * 22;
      tgtAngleZ = -shake * 5;
      tgtBrowLY = -0.35;
      tgtBrowRY = -0.35;
      tgtMouthForm = -0.4;
    } else if (effState === "explicando" || effState === "hablando") {
      const phrase = Math.sin(elapsed * 2.6);
      tgtAngleX = phrase * 7 + gazeX * 14 * trackMix;
      tgtAngleY = Math.sin(elapsed * 4.8) * 5 + gazeY * 12 * trackMix + (audioFrame?.onset ? 5 : 0);
      tgtAngleZ = phrase * 6;
      tgtBodyX = phrase * 4;
      tgtBodyZ = phrase * 3;
      tgtBrowLY = 0.2 + env * 0.45;
      tgtBrowRY = 0.2 + env * 0.45;
      tgtMouthForm = 0.42 + (audioFrame?.peak || 0) * 0.35;
    } else if (effState === "dance_breakdance" || effState === "baile_loser") {
      const ph = elapsed * 7.2;
      const bounce = Math.abs(Math.sin(ph));
      tgtAngleX = Math.sin(ph * 0.5) * 20;
      tgtAngleY = bounce * 10 - 5;
      tgtAngleZ = Math.cos(ph * 0.5) * 16;
      tgtBodyX = Math.sin(ph * 0.5) * 10;
      tgtBodyZ = Math.cos(ph * 0.5) * 9;
      tgtEyeLSmile = 0.8;
      tgtEyeRSmile = effState === "baile_loser" ? 1.0 : 0.8;
      if (effState === "baile_loser") tgtEyeROpen = 0;
      tgtMouthForm = 0.95;
      t.extras.sparkle = 1.0;
      stageX = Math.sin(ph * 0.5) * 0.045;
      stageY = -bounce * 0.055;
      scaleY = 0.96 + bounce * 0.07;
      scaleX = 1.02 - bounce * 0.04;
      rotZ = Math.sin(ph * 0.5) * 0.08;
    } else if (effState === "pose_dinamica") {
      tgtAngleX = -12;
      tgtAngleY = 10;
      tgtAngleZ = -14;
      tgtBodyX = 8;
      tgtBodyZ = 7;
      tgtEyeLSmile = 0.7;
      tgtEyeRSmile = 0.7;
      tgtMouthForm = 0.85;
      t.extras.sparkle = 1.0;
      rotZ = -0.055;
      scaleX = 1.02;
      scaleY = 1.02;
    } else if (effState === "pose_acostada") {
      tgtAngleY = -10;
      tgtAngleZ = 18;
      tgtBodyZ = 10;
      tgtEyeLOpen = 0.65;
      tgtEyeROpen = 0.65;
      tgtEyeLSmile = 0.6;
      tgtEyeRSmile = 0.6;
      tgtCheek = 0.5;
      rotZ = 0.14;
      stageY = 0.06;
    }

    // Superposiciones transitorias (headpat / saludo / mareo)
    if (this.headpatTimer > 0) {
      tgtAngleZ += Math.sin(elapsed * 10) * 8;
      tgtAngleY += 6;
      tgtEyeLOpen = 0.12;
      tgtEyeROpen = 0.12;
      tgtEyeLSmile = 1.0;
      tgtEyeRSmile = 1.0;
      tgtCheek = Math.max(tgtCheek, 0.95);
      tgtMouthForm = Math.max(tgtMouthForm, 0.88);
      t.extras.earDroop = 0.5 + 0.5 * Math.sin(elapsed * 12);
    }
    if (this.appearTimer > 0) {
      const hop = Math.sin(clamp(1 - this.appearTimer / 2.0, 0, 1) * Math.PI) * 0.04;
      stageY -= hop;
      tgtEyeLSmile = Math.max(tgtEyeLSmile, 0.85);
      tgtEyeRSmile = Math.max(tgtEyeRSmile, 0.85);
      tgtMouthForm = Math.max(tgtMouthForm, 0.9);
    }

    // Parpadeo biológico sobre ojos cuando no están guiñando ni cerrados
    if (this.isBlinking && tgtEyeLOpen > 0.35 && tgtEyeROpen > 0.35 && effState !== "shock_anime") {
      tgtEyeLOpen = 0;
      tgtEyeROpen = 0;
    }

    t.angleX = tgtAngleX;
    t.angleY = tgtAngleY;
    t.angleZ = tgtAngleZ;
    t.bodyX = tgtBodyX;
    t.bodyY = tgtBodyY;
    t.bodyZ = tgtBodyZ;
    t.eyeBallX = tgtEyeBallX;
    t.eyeBallY = tgtEyeBallY;
    t.eyeLOpen = tgtEyeLOpen;
    t.eyeROpen = tgtEyeROpen;
    t.eyeLSmile = tgtEyeLSmile;
    t.eyeRSmile = tgtEyeRSmile;
    t.browLY = tgtBrowLY;
    t.browRY = tgtBrowRY;
    t.browLForm = tgtBrowLForm;
    t.browRForm = tgtBrowRForm;
    t.cheek = tgtCheek;
    t.mouthOpen = tgtMouthOpen;
    t.mouthForm = tgtMouthForm;
    t.breath = tgtBreath;
    t.scaleX = scaleX;
    t.scaleY = scaleY;
    t.rotZ = rotZ;
    t.stageX = stageX;
    t.stageY = stageY;
  }

  render(dt, backendState, smoothLevel, audioFrame, style) {
    if (!this.active || !this.model || !this.app) return;

    const safeDt = clamp(dt || 0.016, 0.001, 0.08);
    this.elapsed += safeDt;
    this.pointerIdleTimer += safeDt;

    if (this.zoneReactionTimer > 0) {
      this.zoneReactionTimer = Math.max(0, this.zoneReactionTimer - safeDt);
      if (this.zoneReactionTimer === 0) this.zoneReaction = null;
    }
    if (this.appearTimer > 0) this.appearTimer = Math.max(0, this.appearTimer - safeDt);
    if (this.headpatTimer > 0) this.headpatTimer = Math.max(0, this.headpatTimer - safeDt);
    if (this.dizzyTimer > 0) this.dizzyTimer = Math.max(0, this.dizzyTimer - safeDt);

    this.dropBounceVel += 950 * safeDt;
    this.dropBounceY += this.dropBounceVel * safeDt;
    if (this.dropBounceY > 0) {
      this.dropBounceY = 0;
      this.dropBounceVel = 0;
    }

    // Parpadeo biológico con doble parpadeo ocasional
    this.blinkTimer += safeDt;
    if (!this.isBlinking && this.blinkTimer >= this.nextBlinkAt) {
      this.isBlinking = true;
      this.blinkTimer = 0;
      const doubleBlink = Math.random() < 0.22;
      this.nextBlinkAt = doubleBlink ? 0.22 : 2.3 + Math.random() * 2.7;
    } else if (this.isBlinking && this.blinkTimer >= 0.13) {
      this.isBlinking = false;
      this.blinkTimer = 0;
    }

    const effState =
      this.zoneReactionTimer > 0 && this.zoneReaction
        ? this.zoneReaction
        : this.dizzyTimer > 0
        ? "mareado"
        : backendState || "idle";

    if (effState !== this.effState) {
      this.effState = effState;
      this.stateElapsed = 0;
    } else {
      this.stateElapsed += safeDt;
    }

    this._syncExpressionState(effState, safeDt);

    const w = this.canvas.width;
    const h = this.canvas.height;
    const userScale = (style?.scale ?? 1.0) * (style?.zoom ?? 1.0);
    const offsetY = (style?.offsetY ?? 0.0) * 140;

    // Calcular mirada calibrada en píxeles desde el centro real medido de los ojos
    let gazeX = clamp(this.pointerX, -1, 1);
    let gazeY = clamp(-this.pointerY, -1, 1);
    if (this.pointerActive && this.hasClientPointer) {
      const rect = this.canvas?.getBoundingClientRect?.();
      const cx = rect && rect.width > 0 ? ((this.pointerClientX - rect.left) / rect.width) * w : this.pointerClientX;
      const cy = rect && rect.height > 0 ? ((this.pointerClientY - rect.top) / rect.height) * h : this.pointerClientY;
      const eyePt = this._getEyeCanvasPos();
      const dx = cx - eyePt.x;
      const dy = cy - eyePt.y; // + abajo, - arriba en canvas
      const refR = Math.max(95, Math.min(w, h) * 0.34 * Math.min(1.3, Math.max(0.75, userScale)));
      gazeX = clamp(Math.tanh(dx / refR), -1, 1);
      gazeY = clamp(Math.tanh(-dy / (refR * 0.85)), -1, 1);
    }
    // Si el ratón lleva varios segundos sin moverse, atenúa el bloqueo visual suavemente
    const gazeWeight = this.pointerActive ? (this.pointerIdleTimer > 4.5 ? 0.32 : 1.0) : 0.0;

    this._computeStateChoreography(effState, this.stateElapsed, this.elapsed, smoothLevel, audioFrame, gazeX, gazeY, gazeWeight);

    // Suavizado de segundo orden por canal
    const ps = this.paramsSmooth;
    const tgt = this._frameTargets;
    ps.angleX = damp(ps.angleX, tgt.angleX, 10, safeDt);
    ps.angleY = damp(ps.angleY, tgt.angleY, 10, safeDt);
    ps.angleZ = damp(ps.angleZ, tgt.angleZ, 9.5, safeDt);
    ps.bodyX = damp(ps.bodyX, tgt.bodyX, 7.5, safeDt);
    ps.bodyY = damp(ps.bodyY, tgt.bodyY, 7.5, safeDt);
    ps.bodyZ = damp(ps.bodyZ, tgt.bodyZ, 7.5, safeDt);
    ps.eyeBallX = damp(ps.eyeBallX, tgt.eyeBallX, 18, safeDt);
    ps.eyeBallY = damp(ps.eyeBallY, tgt.eyeBallY, 18, safeDt);
    ps.eyeLOpen = damp(ps.eyeLOpen, tgt.eyeLOpen, 28, safeDt);
    ps.eyeROpen = damp(ps.eyeROpen, tgt.eyeROpen, 28, safeDt);
    ps.eyeLSmile = damp(ps.eyeLSmile, tgt.eyeLSmile, 12, safeDt);
    ps.eyeRSmile = damp(ps.eyeRSmile, tgt.eyeRSmile, 12, safeDt);
    ps.browLY = damp(ps.browLY, tgt.browLY, 11, safeDt);
    ps.browRY = damp(ps.browRY, tgt.browRY, 11, safeDt);
    ps.browLForm = damp(ps.browLForm, tgt.browLForm, 11, safeDt);
    ps.browRForm = damp(ps.browRForm, tgt.browRForm, 11, safeDt);
    ps.cheek = damp(ps.cheek, tgt.cheek, 10, safeDt);
    ps.mouthOpen = damp(ps.mouthOpen, tgt.mouthOpen, 24, safeDt);
    ps.mouthForm = damp(ps.mouthForm, tgt.mouthForm, 16, safeDt);
    ps.scaleX = damp(ps.scaleX, tgt.scaleX, 12, safeDt);
    ps.scaleY = damp(ps.scaleY, tgt.scaleY, 12, safeDt);
    ps.rotZ = damp(ps.rotZ, tgt.rotZ, 10, safeDt);
    ps.stageX = damp(ps.stageX, tgt.stageX, 10, safeDt);
    ps.stageY = damp(ps.stageY, tgt.stageY, 12, safeDt);

    // Vista de Cámara: "full" (cuerpo completo), "medium" (VTuber busto/cintura arriba), "portrait" (primer plano rostro)
    const camMode = style?.cameraMode || "full";
    let tgtCamScaleMult = 1.0;
    if (camMode === "medium") {
      const upperSpan = clamp(this.rigCalib.eyeNormY + 0.34, 0.44, 0.62);
      tgtCamScaleMult = clamp(0.94 / (upperSpan * 0.88), 1.55, 2.35);
    } else if (camMode === "portrait") {
      const upperSpan = clamp(this.rigCalib.eyeNormY + 0.20, 0.30, 0.44);
      tgtCamScaleMult = clamp(0.94 / (upperSpan * 0.88), 2.15, 3.05);
    }
    ps.camScaleMult = damp(ps.camScaleMult ?? 1.0, tgtCamScaleMult, 9.5, safeDt);

    const zoomDropPx = camMode === "full" ? Math.max(0, (style?.zoom ?? 1.0) - 1.0) * h * 0.42 : 0;
    const totalScaleX = this.baseScale * userScale * ps.camScaleMult * ps.scaleX;
    const totalScaleY = this.baseScale * userScale * ps.camScaleMult * ps.scaleY;
    this.model.scale.set(totalScaleX, totalScaleY);
    this.model.rotation = ps.rotZ;
    this.model.x = w * 0.5 + ps.stageX * w;

    const fullY = h * 0.97 - offsetY + zoomDropPx;
    const natH = this.model.internalModel?.originalHeight || this.model.height || h;
    const upperY = h * 0.04 + natH * totalScaleY - offsetY;
    const upperBlend = clamp((ps.camScaleMult - 1.0) / 0.75, 0, 1);
    const baseY = fullY + (upperY - fullY) * upperBlend;
    this.model.y = baseY + this.dropBounceY + ps.stageY * h;

    if (!this._hooksBound) {
      // Modo mock/headless sin eventos internos de Cubism4InternalModel
      this._applyFocusAndPoseToCore();
      this._applyFaceDetailsToCore();
    }

    this.model.update(Math.max(1, safeDt * 1000));
    this.app.render();
  }
}
