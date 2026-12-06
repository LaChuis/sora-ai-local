/**
 * Motor facial: parpadeo, mirada, emociones, cejas y visemas.
 *
 * Antes de este módulo el rostro se controlaba con senos puros compartidos
 * por todo el cuerpo, lo que hacia que:
 *   - El ritmo de parpadeo fuera perfectamente regular y el parpadeo se anulara
 *     al sonreir (mirada fija de muneco).
 *   - El lip-sync fuera una puerta senoidal de 2.5 Hz en lugar del ritmo
 *     silabico real, con los cinco visemas encendidos a la vez.
 *   - Las micro-sacadas fueran un "pendulo" lento en lugar de saltos
 *     balisticos, y la cabeza apenas acompañara a los ojos.
 *
 * FaceController centraliza estos canales y entrega al motor por arquetipos
 * (VRoid / MMD / Romaji / ARKit / VRM estandar) valores ya suavizados:
 *
 *   blink / blinkLeft / blinkRight -> parpadeo y guinos
 *   browAccent / browWobble        -> vida de las cejas
 *   aa / ih / ou / ee / oh          -> visemas con coarticulacion
 *   happy / sad / angry / ...       -> emociones con ataque y liberacion
 *   headYaw / headPitch             -> giro de cabeza que sigue a la mirada
 */

import {
  clamp,
  damp,
  moveTowards,
  easeOutCubic,
  easeInOutSine,
  smoothstep,
} from "./easing.js";
import { createRng, valueNoise1D } from "./rng.js";

const EMOTION_CHANNELS = ["happy", "sad", "angry", "relaxed", "surprised", "blush"];

/**
 * Ataque rapido / liberacion lenta: la emocion "aterriza" y se queda.
 */
const EMOTION_RATES = {
  happy: { attack: 22, release: 6.0 },
  sad: { attack: 16, release: 4.5 },
  angry: { attack: 26, release: 7.0 },
  relaxed: { attack: 8, release: 3.5 },
  surprised: { attack: 30, release: 9.0 },
  blush: { attack: 10, release: 2.2 },
};

const MOUTH_KEYS = ["aa", "ih", "ou", "ee", "oh"];

/**
 * Forma de cada visema (mezcla de morphs). Un mismo fonema puede necesitar
 * varios morphs a la vez en los rigs VRM.
 */
const VISEME_SHAPES = {
  aa: { aa: 1.0, oh: 0.22, ih: 0.05, ou: 0.06, ee: 0.0 },
  oh: { aa: 0.34, oh: 1.0, ih: 0.0, ou: 0.42, ee: 0.0 },
  ih: { aa: 0.1, oh: 0.0, ih: 1.0, ou: 0.05, ee: 0.14 },
  ee: { aa: 0.04, oh: 0.0, ih: 0.12, ou: 0.0, ee: 1.0 },
  ou: { aa: 0.08, oh: 0.44, ih: 0.0, ou: 1.0, ee: 0.0 },
};

/**
 * Ciclo de visemas: se avanza un paso por cada acento prosodico detectado.
 * La variacion evita la "boca mecanica" de repetir siempre el mismo fonema.
 */
const VISEME_CYCLE = ["aa", "ee", "ou", "aa", "ih", "oh", "ee", "ou", "aa", "ih"];

const BLINK_CLOSE = 0.08;
const BLINK_OPEN = 0.15;
const MICRO_CLOSE = 0.035;
const MICRO_OPEN = 0.055;

export class FaceController {
  constructor({ capabilities = {}, rng = createRng(), headDistance = 2.0 } = {}) {
    this.caps = capabilities;
    this.rng = rng;
    this.headDistance = headDistance;

    // --- Emociones ---
    this.emotion = {};
    this.intent = {};
    for (const key of EMOTION_CHANNELS) {
      this.emotion[key] = 0;
      this.intent[key] = 0;
    }

    // --- Intenciones adicionales ---
    this.intent.brow = { innerUp: 0, down: 0, outerUpL: 0, outerUpR: 0 };
    this.intent.concentration = 0;
    this.intent.confusion = 0;
    this.intent.eyesClosed = false;

    // --- Cejas ---
    this.brow = { innerUp: 0, down: 0, outerUpL: 0, outerUpR: 0 };
    this.browAccent = 0;
    this.browWobble = 0;
    this.speakingAccent = 0;

    // --- Parpadeo ---
    this.blinkValue = 0;
    this.blinkTimer = 0;
    this.nextBlinkAt = this._scheduleNextBlink();
    this.blinkPhase = null;
    this.pendingBlink = -1;
    this.eyeLidLeft = 0;
    this.eyeLidRight = 0;

    // --- Guino ---
    this.wink = { side: null, timer: 0, duration: 0 };

    // --- Mirada ---
    this.gazeOffsetX = 0;
    this.gazeOffsetY = 0;
    this.saccade = null;
    this.fixationTimer = this.rng.range(0.3, 1.2);
    this.driftSeed = this.rng.range(0, 100);
    this.headYaw = 0;
    this.headPitch = 0;
    this.headYawTarget = 0;
    this.headPitchTarget = 0;

    // --- Visemas ---
    this.viseme = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.visemeIndex = 0;
    this.visemeHold = 0;

    this.time = 0;

    this.output = {
      happy: 0,
      sad: 0,
      angry: 0,
      relaxed: 0,
      surprised: 0,
      blush: 0,
      blink: 0,
      blinkLeft: 0,
      blinkRight: 0,
      squint: 0,
      browAccent: 0,
      browWobble: 0,
      browInnerUp: 0,
      browDown: 0,
      browOuterUpL: 0,
      browOuterUpR: 0,
      aa: 0,
      ih: 0,
      ou: 0,
      ee: 0,
      oh: 0,
      speechTotal: 0,
    };
  }

  // ------------------------------------------------------------------
  // Utilidades internas
  // ------------------------------------------------------------------

  _scheduleNextBlink() {
    const d = this.rng.exponential(3.2);
    return clamp(d, 1.6, 7.0);
  }

  /**
   * Reinicia los canales faciales (cambio de avatar).
   */
  reset() {
    for (const key of EMOTION_CHANNELS) {
      this.emotion[key] = 0;
      this.intent[key] = 0;
    }
    this.blinkValue = 0;
    this.blinkPhase = null;
    this.blinkTimer = 0;
    this.nextBlinkAt = this._scheduleNextBlink();
    this.pendingBlink = -1;
    this.eyeLidLeft = 0;
    this.eyeLidRight = 0;
    this.wink = { side: null, timer: 0, duration: 0 };
    this.gazeOffsetX = 0;
    this.gazeOffsetY = 0;
    this.saccade = null;
    this.headYaw = 0;
    this.headPitch = 0;
    this.brow = { innerUp: 0, down: 0, outerUpL: 0, outerUpR: 0 };
    for (const key of MOUTH_KEYS) this.viseme[key] = 0;
  }

  /**
   * Pide un guino temporal (por ejemplo el "tehepero" con el ojo derecho).
   */
  requestWink(side = "right", duration = 1.2) {
    this.wink = { side, timer: duration, duration };
  }

  // ------------------------------------------------------------------
  // Mirada
  // ------------------------------------------------------------------

  /**
   * Calcula la direccion de la mirada y el giro de cabeza que la acompana.
   *
   * @param {number} dt
   * @param {{offsetX:number, offsetY:number, track:boolean}} intent
   */
  updateGaze(dt, intent) {
    const targetX = intent?.offsetX ?? 0;
    const targetY = intent?.offsetY ?? 0;
    const track = Boolean(intent?.track);

    if (track) {
      // Seguimiento del cursor: rapido pero continuo, con salto balistico
      // cuando el puntero se aleja de golpe (como el ojo humano).
      const dx = targetX - this.gazeOffsetX;
      const dy = targetY - this.gazeOffsetY;
      if (!this.saccade && Math.hypot(dx, dy) > 0.26) {
        this.saccade = {
          t: 0,
          dur: this.rng.range(0.03, 0.05),
          fromX: this.gazeOffsetX,
          fromY: this.gazeOffsetY,
          toX: targetX,
          toY: targetY,
          idle: false,
        };
      } else if (!this.saccade) {
        this.gazeOffsetX = damp(this.gazeOffsetX, targetX, 9, dt);
        this.gazeOffsetY = damp(this.gazeOffsetY, targetY, 9, dt);
      }
    } else if (!this.saccade) {
      // Reposo: fijaciones con micro-sacadas propias (no un pendulo senoidal).
      this.fixationTimer -= dt;
      if (this.fixationTimer <= 0) {
        this.fixationTimer = this.rng.range(0.45, 2.6);
        const amp = this.rng.range(0.05, 0.26);
        const ang = this.rng.range(0, Math.PI * 2);
        this.saccade = {
          t: 0,
          dur: this.rng.range(0.028, 0.055),
          fromX: this.gazeOffsetX,
          fromY: this.gazeOffsetY,
          toX: targetX + Math.cos(ang) * amp,
          toY: targetY + Math.sin(ang) * amp * 0.45,
          idle: true,
          holdTime: this.fixationTimer,
        };
      }
    }

    if (this.saccade) {
      const s = this.saccade;
      s.t += dt;
      const p = clamp(s.t / s.dur, 0, 1);
      const e = easeOutCubic(p);
      this.gazeOffsetX = s.fromX + (s.toX - s.fromX) * e;
      this.gazeOffsetY = s.fromY + (s.toY - s.fromY) * e;
      if (p >= 1) {
        this.saccade = null;
        // Micro-parpadeo post-sacadico (comportamiento biologico real, pero
        // esporadico: si ocurre en cada sacadica el ritmo de parpadeo se
        // dispara y el personaje parece nervioso).
        if (s.idle && s.holdTime > 0.8 && this.rng.chance(0.18)) {
          this.pendingBlink = this.rng.range(0.08, 0.18);
        }
      }
    } else if (!track) {
      // Deriva lenta durante la fijacion: la mirada nunca esta totalmente quieta.
      const driftX = valueNoise1D(this.time * 0.38, this.driftSeed) * 0.022;
      const driftY = valueNoise1D(this.time * 0.31, this.driftSeed + 5.5) * 0.016;
      this.gazeOffsetX = damp(this.gazeOffsetX, targetX + driftX, 2.2, dt);
      this.gazeOffsetY = damp(this.gazeOffsetY, targetY + driftY, 2.2, dt);
    }

    // --- Seguimiento de cabeza ---
    // La mirada sola no cubre mas de ~20 grados, asi que la cabeza toma el
    // relevo a partir de una zona muerta, con velocidad maxima humana.
    const yaw = Math.atan2(this.gazeOffsetX, this.headDistance);
    const pitch = Math.atan2(this.gazeOffsetY, this.headDistance);

    const yawDead = 0.087; // ~5 grados
    const pitchDead = 0.07; // ~4 grados
    const maxYaw = 0.55; // ~31 grados
    const maxPitch = 0.28; // ~16 grados
    const maxSpeed = 3.49; // ~200 grados/s

    const yawExcess = Math.abs(yaw) > yawDead ? yaw - Math.sign(yaw) * yawDead : 0;
    const pitchExcess =
      Math.abs(pitch) > pitchDead ? pitch - Math.sign(pitch) * pitchDead : 0;

    this.headYawTarget = clamp(yawExcess, -maxYaw, maxYaw);
    this.headPitchTarget = clamp(pitchExcess, -maxPitch, maxPitch);

    this.headYaw = moveTowards(this.headYaw, this.headYawTarget, maxSpeed * dt);
    this.headPitch = moveTowards(this.headPitch, this.headPitchTarget, maxSpeed * dt);

    return {
      offsetX: this.gazeOffsetX,
      offsetY: this.gazeOffsetY,
      headYaw: this.headYaw,
      headPitch: this.headPitch,
    };
  }

  // ------------------------------------------------------------------
  // Parpadeo
  // ------------------------------------------------------------------

  _startBlink() {
    const r = this.rng.next();
    const type = r < 0.12 ? "micro" : r < 0.3 ? "double" : "normal";
    this.blinkPhase = { type, t: 0 };
  }

  _advanceBlink(dt) {
    const ph = this.blinkPhase;
    if (!ph) return 0;
    ph.t += dt;

    if (ph.type === "micro") {
      if (ph.t < MICRO_CLOSE) return easeOutCubic(ph.t / MICRO_CLOSE);
      if (ph.t < MICRO_CLOSE + MICRO_OPEN) {
        return 1 - easeInOutSine((ph.t - MICRO_CLOSE) / MICRO_OPEN);
      }
      this.blinkPhase = null;
      return 0;
    }

    if (ph.type === "double") {
      const gap = 0.1;
      const c2 = MICRO_CLOSE + 0.02;
      const o2 = MICRO_OPEN;
      const total = BLINK_CLOSE + BLINK_OPEN + gap + c2 + o2;
      if (ph.t < BLINK_CLOSE) return easeOutCubic(ph.t / BLINK_CLOSE);
      if (ph.t < BLINK_CLOSE + BLINK_OPEN) {
        return 1 - easeInOutSine((ph.t - BLINK_CLOSE) / BLINK_OPEN);
      }
      if (ph.t < BLINK_CLOSE + BLINK_OPEN + gap) return 0;
      if (ph.t < BLINK_CLOSE + BLINK_OPEN + gap + c2) {
        return easeOutCubic((ph.t - (BLINK_CLOSE + BLINK_OPEN + gap)) / c2);
      }
      if (ph.t < total) {
        return 1 - easeInOutSine((ph.t - (BLINK_CLOSE + BLINK_OPEN + gap + c2)) / o2);
      }
      this.blinkPhase = null;
      return 0;
    }

    if (ph.t < BLINK_CLOSE) return easeOutCubic(ph.t / BLINK_CLOSE);
    if (ph.t < BLINK_CLOSE + BLINK_OPEN) {
      return 1 - easeInOutSine((ph.t - BLINK_CLOSE) / BLINK_OPEN);
    }
    this.blinkPhase = null;
    return 0;
  }

  /**
   * Gestor de parpadeo biologico.
   */
  updateBlink(dt, { eyesClosed = false, allowBlink = true } = {}) {
    if (eyesClosed) {
      this.blinkPhase = null;
      this.blinkValue = 1;
      return 1;
    }

    if (!allowBlink) {
      this.blinkValue = damp(this.blinkValue, 0, 30, dt);
      return this.blinkValue;
    }

    // Micro-parpadeo programado tras una sacadica.
    if (this.pendingBlink >= 0) {
      this.pendingBlink -= dt;
      if (this.pendingBlink <= 0) {
        this.pendingBlink = -1;
        this._startBlink();
      }
    }

    if (!this.blinkPhase) {
      this.blinkTimer += dt;
      if (this.blinkTimer >= this.nextBlinkAt) {
        this.blinkTimer = 0;
        this.nextBlinkAt = this._scheduleNextBlink();
        this._startBlink();
      } else {
        this.blinkValue = damp(this.blinkValue, 0, 30, dt);
        return this.blinkValue;
      }
    }

    this.blinkValue = this._advanceBlink(dt);
    return this.blinkValue;
  }

  /**
   * Ojos: parpadeo + parpados parciales + guinos.
   */
  updateEyes(dt, { eyesClosed = false, allowBlink = true } = {}) {
    // Al sonreir el parpadeo se vuelve mas suave (nunca se anula: mirar
    // fijamente es exactamente el efecto "muneco" que queremos evitar).
    const squint = clamp(Math.max(this.emotion.happy * 0.5, this.emotion.relaxed * 0.18), 0, 0.7);
    const blinkAmplitude = clamp(1 - squint * 0.55, 0.25, 1);

    const blink = this.updateBlink(dt, { eyesClosed, allowBlink }) * blinkAmplitude;

    this.eyeLidLeft = damp(this.eyeLidLeft, clamp(this.intent.eyeLidLeft ?? 0, 0, 1), 16, dt);
    this.eyeLidRight = damp(this.eyeLidRight, clamp(this.intent.eyeLidRight ?? 0, 0, 1), 16, dt);

    let winkValue = 0;
    let winkSide = null;
    if (this.wink.timer > 0) {
      this.wink.timer -= dt;
      const p = 1 - clamp(this.wink.timer / Math.max(0.001, this.wink.duration), 0, 1);
      winkValue =
        p < 0.18 ? easeOutCubic(p / 0.18) : p > 0.82 ? 1 - easeInOutSine((p - 0.82) / 0.18) : 1;
      winkSide = this.wink.side;
      if (this.wink.timer <= 0) this.wink = { side: null, timer: 0, duration: 0 };
    }

    const out = this.output;
    out.squint = squint;
    out.blinkLeft = clamp(Math.max(this.eyeLidLeft, winkSide === "left" ? winkValue : 0), 0, 1);
    out.blinkRight = clamp(Math.max(this.eyeLidRight, winkSide === "right" ? winkValue : 0), 0, 1);
    // Durante un guino el parpadeo bilateral se desactiva para que solo se
    // cierre un ojo.
    out.blink = clamp(winkSide ? 0 : blink, 0, 1);

    return out;
  }

  // ------------------------------------------------------------------
  // Visemas
  // ------------------------------------------------------------------

  _advanceViseme(dt, audio) {
    const env = clamp(audio?.env ?? 0, 0, 1);
    const openAmount = smoothstep(clamp((env - 0.045) / 0.4, 0, 1));

    if (openAmount <= 0.001) {
      for (const key of MOUTH_KEYS) {
        this.viseme[key] = damp(this.viseme[key], 0, 22, dt);
      }
      return;
    }

    // Cada acento prosodico avanza un visema del ciclo. Si el backend no
    // manda onsets, el avance es por temporizador (ritmo silabico de reserva).
    this.visemeHold += dt;
    if (audio?.onset) {
      this.visemeIndex = (this.visemeIndex + 1) % VISEME_CYCLE.length;
      this.visemeHold = 0;
    } else if (this.visemeHold > 0.13) {
      this.visemeIndex = (this.visemeIndex + 1) % VISEME_CYCLE.length;
      this.visemeHold = 0;
    }

    const shape = VISEME_SHAPES[VISEME_CYCLE[this.visemeIndex]];
    const k = 1 - Math.exp(-22 * dt);
    for (const key of MOUTH_KEYS) {
      // La mezcla hacia la nueva forma produce coarticulacion natural: el
      // visema anterior se funde con el nuevo en lugar de conmutar en seco.
      this.viseme[key] += ((shape[key] ?? 0) - this.viseme[key]) * k;
    }

    for (const key of MOUTH_KEYS) {
      this.viseme[key] *= openAmount;
    }
  }

  // ------------------------------------------------------------------
  // Emociones y cejas
  // ------------------------------------------------------------------

  /**
   * @param {number} dt
   * @param {{emotions?:object, brow?:object, audio?:object}} ctx
   */
  updateExpression(dt, ctx = {}) {
    this.time += dt;
    const audio = ctx.audio;
    const emotions = ctx.emotions || {};

    for (const key of EMOTION_CHANNELS) {
      const target = clamp(emotions[key] ?? 0, 0, 1);
      const rate =
        target > this.emotion[key] ? EMOTION_RATES[key].attack : EMOTION_RATES[key].release;
      this.emotion[key] = damp(this.emotion[key], target, rate, dt);
    }

    const happy = this.emotion.happy;
    const sad = this.emotion.sad;
    const angry = this.emotion.angry;
    const surprised = this.emotion.surprised;

    // Micro-expresiones: variacion continua minima para que la cara no sea
    // una mascara estatica.
    const jitterHappy = valueNoise1D(this.time * 1.9, 3.1) * 0.035;
    const jitterSad = valueNoise1D(this.time * 1.3, 8.4) * 0.03;
    const jitterSurprised = valueNoise1D(this.time * 2.3, 12.7) * 0.03;

    // --- Cejas ---
    this.speakingAccent = damp(this.speakingAccent, 0, 6, dt);
    if (audio?.onset) this.speakingAccent = Math.min(1, this.speakingAccent + 0.6);

    const browIntent = ctx.brow || {};
    const innerUpTarget = clamp(
      surprised * 0.7 + happy * 0.24 + sad * 0.1 + (browIntent.innerUp ?? 0) + this.speakingAccent * 0.14,
      0,
      1
    );
    const downTarget = clamp(
      angry * 0.66 + (this.intent.concentration ?? 0) * 0.4 + (browIntent.down ?? 0),
      0,
      1
    );
    const outerTargetL = clamp(
      sad * 0.4 + (this.intent.confusion ?? 0) * 0.28 + (browIntent.outerUpL ?? 0),
      0,
      1
    );
    const outerTargetR = clamp(
      sad * 0.4 + (this.intent.confusion ?? 0) * 0.28 + (browIntent.outerUpR ?? 0),
      0,
      1
    );

    this.brow.innerUp = damp(
      this.brow.innerUp,
      innerUpTarget,
      innerUpTarget > this.brow.innerUp ? 20 : 7,
      dt
    );
    this.brow.down = damp(
      this.brow.down,
      downTarget,
      downTarget > this.brow.down ? 22 : 7,
      dt
    );
    this.brow.outerUpL = damp(
      this.brow.outerUpL,
      outerTargetL,
      outerTargetL > this.brow.outerUpL ? 16 : 6,
      dt
    );
    this.brow.outerUpR = damp(
      this.brow.outerUpR,
      outerTargetR,
      outerTargetR > this.brow.outerUpR ? 16 : 6,
      dt
    );

    // --- Visemas ---
    this._advanceViseme(dt, audio);

    // --- Salida ---
    const out = this.output;
    out.happy = clamp(happy * (1 + jitterHappy), 0, 1);
    out.sad = clamp(sad * (1 + jitterSad), 0, 1);
    out.angry = clamp(angry, 0, 1);
    out.relaxed = clamp(this.emotion.relaxed, 0, 1);
    out.surprised = clamp(surprised * (1 + jitterSurprised), 0, 1);
    out.blush = clamp(this.emotion.blush, 0, 1);

    out.browInnerUp = clamp(this.brow.innerUp, 0, 1);
    out.browDown = clamp(this.brow.down, 0, 1);
    out.browOuterUpL = clamp(this.brow.outerUpL, 0, 1);
    out.browOuterUpR = clamp(this.brow.outerUpR, 0, 1);

    // Acento prosodico + micro-vida de las cejas: se aplican al peso de la
    // receta de cejas que genera el motor por arquetipo.
    out.browAccent = clamp(this.speakingAccent, 0, 1);
    out.browWobble = valueNoise1D(this.time * 0.83, 21.4);

    out.aa = clamp(this.viseme.aa, 0, 1);
    out.ih = clamp(this.viseme.ih, 0, 1);
    out.ou = clamp(this.viseme.ou, 0, 1);
    out.ee = clamp(this.viseme.ee, 0, 1);
    out.oh = clamp(this.viseme.oh, 0, 1);
    out.speechTotal = out.aa + out.ih + out.ou + out.ee + out.oh;

    return out;
  }
}
