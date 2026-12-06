/**
 * LifeDirector: el motor que hace que el personaje no se quede quieto.
 *
 * Antes de este modulo el reposo era practicamente una pose fija:
 *   - Los brazos colgaban en espejo (diferencia real: 2 grados).
 *   - Los cinco comportamientos de reposo (estirarse, mirar alrededor,
 *     revisar unas...) se desactivaban en cuanto el cursor estaba encima del
 *     avatar, es decir, justo cuando el usuario lo esta mirando.
 *   - La "transferencia de peso" movia la pelvis 0.028 rad sin compensacion
 *     en piernas, torso ni brazos: la pelvis se deslizaba en vez de cargar el
 *     peso.
 *   - Todos los bucles eran senos de frecuencia fija, asi que el patron se
 *     repetia identico y se leia como maquina.
 *
 * Aqui hay tres capas de movimiento (base / mid / micro) con semillas
 * distintas, una transferencia de peso anatomica, un fidget continuo de
 * brazos y un repertorio de gestos de reposo aperiodicos que funcionan
 * incluso con el puntero activo.
 */

import { clamp, lerp, smoothstep, easeInOutCubic } from "./easing.js";
import { valueNoise1D } from "./rng.js";

/**
 * Envoltura de gesto: pequena contra-movimiento (anticipacion) al arrancar
 * y curva principal con leve retencion en los extremos.
 */
export function gestureEnvelope(p) {
  const x = clamp(p, 0, 1);
  const anticipation = x < 0.18 ? -Math.sin((x / 0.18) * Math.PI) * 0.32 : 0;
  const main = Math.sin(Math.pow(x, 0.85) * Math.PI);
  return main + anticipation;
}

const ZERO = () => ({ x: 0, y: 0, z: 0 });

function delta(x = 0, y = 0, z = 0) {
  return { x, y, z };
}

function addDelta(target, key, d) {
  if (!d) return;
  const t = target[key];
  if (!t) return;
  t.x += d.x;
  t.y += d.y;
  t.z += d.z;
}

/**
 * Repertorio de gestos de reposo. Cada gesto devuelve deltas de huesos.
 * `p` es el progreso normalizado (0..1) ya envuelto por gestureEnvelope.
 */
const GESTURES = {
  /**
   * Buscar algo con la mirada: la vista recorre el entorno y el torso la
   * acompana parcialmente. La mirada la lidera (el motor facial ya retrasa la
   * cabeza respecto a los ojos).
   */
  buscar_algo: {
    duration: [3.4, 5.0],
    weight: 1.2,
    gaze: (p, variant) => {
      // Barrido: izq->der, der->izq o vertical
      const swing = Math.sin(p * Math.PI * 1.4 - Math.PI * 0.2);
      if (variant === 2) {
        return { x: swing * 0.10, y: 0.30 + Math.sin(p * Math.PI * 2) * 0.16 };
      }
      const dir = variant === 1 ? -1 : 1;
      return { x: swing * 0.34 * dir, y: 0.06 + Math.sin(p * Math.PI * 2.2) * 0.07 };
    },
    apply: (d, p, variant) => {
      const dir = variant === 1 ? -1 : 1;
      const scan = Math.sin(p * Math.PI * 1.4 - Math.PI * 0.2) * dir;
      addDelta(d, "spine", delta(scan * 0.10, scan * 0.14, 0));
      addDelta(d, "chest", delta(0, scan * 0.07, 0));
      addDelta(d, "neck", delta(0, scan * 0.10, 0));
      // La mano derecha se apoya en la cadera al buscar (postura de apoyo).
      addDelta(d, "rightUpperArm", delta(0, -0.10, 0.16));
      addDelta(d, "rightLowerArm", delta(0, -0.22, 0));
    },
  },

  /** Estirarse: brazos arriba y atras, torso extendido. */
  estirarse: {
    duration: [2.4, 3.4],
    weight: 1.0,
    apply: (d, p) => {
      addDelta(d, "spine", delta(-0.10, 0, 0));
      addDelta(d, "chest", delta(-0.11, 0, 0));
      addDelta(d, "neck", delta(-0.10, 0, 0));
      addDelta(d, "head", delta(-0.09, 0, 0));
      addDelta(d, "leftShoulder", delta(0, 0, -0.13));
      addDelta(d, "rightShoulder", delta(0, 0, 0.13));
      addDelta(d, "leftUpperArm", delta(-0.16, 0.08, -0.86));
      addDelta(d, "rightUpperArm", delta(-0.16, -0.08, 0.86));
      addDelta(d, "leftLowerArm", delta(0, 0, -0.22));
      addDelta(d, "rightLowerArm", delta(0, 0, 0.22));
    },
  },

  /** Bostezo: mano a la boca, cabeza atras. */
  bostezar: {
    duration: [2.4, 3.0],
    weight: 0.9,
    apply: (d, p) => {
      addDelta(d, "head", delta(-0.16, 0, 0.03));
      addDelta(d, "neck", delta(-0.09, 0, 0));
      addDelta(d, "spine", delta(-0.05, 0, 0));
      addDelta(d, "rightUpperArm", delta(-0.22, -0.16, -0.62));
      addDelta(d, "rightLowerArm", delta(0, -0.95, 0));
      addDelta(d, "rightHand", delta(0.1, -0.18, 0));
    },
  },

  /** Rascar el hombro con la mano contraria. */
  rascar_hombro: {
    duration: [2.2, 3.0],
    weight: 0.85,
    apply: (d, p) => {
      addDelta(d, "head", delta(0.05, -0.06, 0.07));
      addDelta(d, "neck", delta(0, -0.05, 0.05));
      addDelta(d, "leftUpperArm", delta(-0.10, 0.34, -0.52));
      addDelta(d, "leftLowerArm", delta(0, 1.15, 0));
      addDelta(d, "leftHand", delta(0.08, 0.22, 0));
      addDelta(d, "rightShoulder", delta(0, 0, 0.05));
    },
  },

  /** Acomodarse el pelo: mano a la sien, cabeza hacia la mano. */
  acomodar_pelo: {
    duration: [2.4, 3.2],
    weight: 0.9,
    apply: (d, p, variant) => {
      const dir = variant === 1 ? -1 : 1;
      addDelta(d, "head", delta(0.03, dir * 0.10, -dir * 0.12));
      addDelta(d, "neck", delta(0, dir * 0.06, -dir * 0.07));
      addDelta(d, "rightUpperArm", delta(-0.14, -0.26 * dir, -0.72 * dir));
      addDelta(d, "rightLowerArm", delta(0, -1.25 * dir, 0));
      addDelta(d, "rightHand", delta(0.12, -0.26 * dir, 0));
    },
  },

  /** Tocar el borde de la falda: la tela reacciona por fisica. */
  tocar_falda: {
    duration: [2.0, 2.8],
    weight: 0.7,
    apply: (d, p, variant) => {
      const dir = variant === 1 ? -1 : 1;
      addDelta(d, "spine", delta(0.05, dir * 0.04, 0));
      addDelta(d, "rightUpperArm", delta(0.04, -0.10 * dir, 0.30 * dir));
      addDelta(d, "rightLowerArm", delta(0, -0.62, 0));
      addDelta(d, "rightHand", delta(0.10, -0.14 * dir, 0));
      addDelta(d, "head", delta(0.07, dir * 0.05, 0));
    },
  },

  /** Rodar los hombros: circulate lento con inercia. */
  rodar_hombros: {
    duration: [2.0, 2.8],
    weight: 0.8,
    apply: (d, p) => {
      const c = Math.sin(p * Math.PI * 2) * 0.09;
      addDelta(d, "leftShoulder", delta(c * 0.6, 0, 0));
      addDelta(d, "rightShoulder", delta(-c * 0.6, 0, 0));
      addDelta(d, "leftUpperArm", delta(c, 0, 0.06));
      addDelta(d, "rightUpperArm", delta(-c, 0, -0.06));
      addDelta(d, "spine", delta(c * 0.25, 0, 0));
    },
  },

  /** Taparse la boca al pensar. */
  taparse_boca: {
    duration: [2.4, 3.2],
    weight: 0.75,
    apply: (d, p) => {
      addDelta(d, "head", delta(0.06, -0.06, 0));
      addDelta(d, "neck", delta(0.02, -0.04, 0));
      addDelta(d, "rightUpperArm", delta(-0.10, -0.22, -0.48));
      addDelta(d, "rightLowerArm", delta(0, -1.05, 0));
      addDelta(d, "rightHand", delta(0.08, -0.20, 0));
    },
  },

  /** Mirar el reloj. */
  mirar_reloj: {
    duration: [2.2, 2.9],
    weight: 0.7,
    apply: (d, p) => {
      addDelta(d, "head", delta(0.18, 0.05, -0.06));
      addDelta(d, "neck", delta(0.10, 0.03, -0.04));
      addDelta(d, "leftUpperArm", delta(0.02, 0.22, -0.62));
      addDelta(d, "leftLowerArm", delta(0, 0.85, 0));
      addDelta(d, "leftHand", delta(0.10, 0.18, 0));
      addDelta(d, "rightUpperArm", delta(-0.06, -0.16, -0.18));
      addDelta(d, "rightLowerArm", delta(0, -0.72, 0));
    },
  },

  /** Golpear el pie con el talon. */
  golpear_pie: {
    duration: [1.8, 2.6],
    weight: 0.6,
    apply: (d, p) => {
      const tap = Math.max(0, Math.sin(p * Math.PI * 4));
      addDelta(d, "rightLowerLeg", delta(-0.34 * tap, 0, 0));
      addDelta(d, "rightFoot", delta(0.26 * tap, 0, 0));
      addDelta(d, "hips", delta(0, 0, 0.012 * tap));
    },
  },

  /** Revisar las unas. */
  revisar_unas: {
    duration: [2.6, 3.6],
    weight: 0.8,
    apply: (d, p) => {
      addDelta(d, "head", delta(0.16, 0.10, 0.07));
      addDelta(d, "neck", delta(0.08, 0.05, 0.04));
      addDelta(d, "rightUpperArm", delta(-0.14, -0.30, -0.46));
      addDelta(d, "rightLowerArm", delta(0, -1.35, 0));
      addDelta(d, "rightHand", delta(0.14, -0.22, 0));
      addDelta(d, "leftUpperArm", delta(-0.04, 0.08, 0.12));
      addDelta(d, "leftLowerArm", delta(0, -0.28, 0));
    },
  },
};

const GESTURE_NAMES = Object.keys(GESTURES);

export class LifeDirector {
  constructor({ rng } = {}) {
    this.rng = rng;
    this.time = 0;

    // Capas de movimiento
    this.sway = { x: 0, y: 0, z: 0 };
    this.micro = { x: 0, y: 0, z: 0 };

    // Transferencia de peso
    this.weight = { amount: 0, side: 1, timer: 0, duration: 3.2, active: false };
    this.weightTimer = this._rand(1.5, 4.0);

    // Fidget de brazos: tonicidad propia por lado + micro-acciones
    this.armTone = {
      left: { z: 0, elbow: 0, y: 0 },
      right: { z: 0, elbow: 0, y: 0 },
    };
    this.armFidgetTimer = this._rand(4, 9);
    this.armFidget = { left: 0, right: 0 };
    this.armFidgetTarget = { left: 0, right: 0 };

    // Gesto de reposo en curso
    this.gesture = null;
    this.gestureTimer = this._rand(4.0, 8.0);
    this.lastGesture = -1;
    this.history = [];

    // Micro-gestos: mas frecuentes y mas sutiles que los gestos de reposo
    // (suspirar, inclinar la cabeza con curiosidad).
    this.microGesture = null;
    this.microTimer = this._rand(2.5, 6.0);

    // Salida
    this.output = this._emptyOutput();
  }

  _rand(min, max) {
    if (this.rng) return this.rng.range(min, max);
    return min + Math.random() * (max - min);
  }

  _emptyOutput() {
    return {
      sway: { x: 0, y: 0, z: 0 },
      micro: { x: 0, y: 0, z: 0 },
      weight: { amount: 0, side: 1 },
      arms: {
        left: { shoulderZ: 0, shoulderY: 0, elbow: 0, wrist: 0 },
        right: { shoulderZ: 0, shoulderY: 0, elbow: 0, wrist: 0 },
      },
      gesture: null,
      microGesture: null,
      gaze: null,
      bones: {},
    };
  }

  reset() {
    this.time = 0;
    this.weight = { amount: 0, side: 1, timer: 0, duration: 3.2, active: false };
    this.weightTimer = this._rand(1.5, 4.0);
    this.gesture = null;
    this.gestureTimer = this._rand(4.0, 8.0);
    this.lastGesture = -1;
    this.history.length = 0;
  }

  /**
   * @param {number} dt
   * @param {object} ctx
   * @param {boolean} ctx.isIdle
   * @param {boolean} ctx.pointerActive
   * @param {boolean} ctx.night
   * @param {boolean} ctx.busy  hay una accion fuerte en curso (hablando, etc.)
   */
  update(dt, ctx = {}) {
    this.time += dt;
    const out = this._emptyOutput();
    const isIdle = ctx.isIdle !== false;

    // ------------------------------------------------------------------
    // Capa base: deriva lenta NO periodica (ruido de valor, no seno)
    // Amplitud contenida: la pelvis NO debe "deslizar" lateralmente.
    // ------------------------------------------------------------------
    out.sway.x = valueNoise1D(this.time * 0.07, 11.7) * 0.007;
    out.sway.y = valueNoise1D(this.time * 0.05, 23.1) * 0.008;
    out.sway.z = valueNoise1D(this.time * 0.061, 37.9) * 0.011;

    // ------------------------------------------------------------------
    // Capa micro: vibracion sutil (1/5 de amplitud)
    // ------------------------------------------------------------------
    out.micro.x = valueNoise1D(this.time * 3.1, 5.2) * 0.0045;
    out.micro.y = valueNoise1D(this.time * 2.6, 19.4) * 0.004;
    out.micro.z = valueNoise1D(this.time * 2.9, 31.8) * 0.004;

    // ------------------------------------------------------------------
    // Transferencia de peso anatomica
    // ------------------------------------------------------------------
    this._updateWeight(dt, out, isIdle);

    // ------------------------------------------------------------------
    // Fidget continuo de brazos (siempre activo)
    // ------------------------------------------------------------------
    this._updateArms(dt, out);

    // ------------------------------------------------------------------
    // Gestos de reposo (aperiodicos, funcionan con el puntero activo)
    // ------------------------------------------------------------------
    if (isIdle) {
      this._updateMicroGesture(dt, out);
      this._updateGesture(dt, out, ctx);
    } else if (this.gesture) {
      // Se abandona el gesto con suavidad si el personaje recibe una orden.
      this.gesture.t = Math.min(this.gesture.duration, this.gesture.t + dt);
      if (this.gesture.t >= this.gesture.duration) this.gesture = null;
    }

    this.output = out;
    return out;
  }

  _updateWeight(dt, out, isIdle) {
    const w = this.weight;

    if (!w.active) {
      this.weightTimer -= dt;
      if (this.weightTimer <= 0 && isIdle) {
        w.active = true;
        w.timer = 0;
        w.duration = this._rand(2.5, 4.5);
        w.side = this.rng ? this.rng.sign() : Math.random() < 0.5 ? -1 : 1;
      }
    } else {
      w.timer += dt;
      const p = clamp(w.timer / w.duration, 0, 1);
      // Traslado principal + pequeño asentamiento al final.
      const main = smoothstep(clamp(p / 0.82, 0, 1));
      const settle = p > 0.82 ? Math.sin(((p - 0.82) / 0.18) * Math.PI) * 0.1 : 0;
      w.amount = w.side * (main + settle);
      if (p >= 1) {
        w.active = false;
        w.amount = 0;
        this.weightTimer = this._rand(2.2, 5.5);
      }
    }

    out.weight.amount = w.amount;
    out.weight.side = w.side;
  }

  /**
   * Micro-gestos: motions sutiles y frecuentes (suspirar, inclinar la
   * cabeza con curiosidad). Van a un ritmo distinto de los gestos grandes
   * para que no se confundan.
   */
  _updateMicroGesture(dt, out) {
    if (this.microGesture) {
      this.microGesture.t += dt;
      const p = clamp(this.microGesture.t / this.microGesture.duration, 0, 1);
      out.microGesture = {
        type: this.microGesture.type,
        p,
        envelope: Math.pow(Math.sin(p * Math.PI), 1.3),
      };
      if (p >= 1) {
        this.microGesture = null;
        this.microTimer = this._rand(5.0, 12.0);
      }
      return;
    }

    this.microTimer -= dt;
    if (this.microTimer > 0) return;

    const types = ["sigh", "curious_tilt"];
    const type = types[this.rng ? this.rng.int(0, types.length - 1) : 0];
    this.microGesture = {
      type,
      t: 0,
      duration: type === "sigh" ? 2.8 : 3.2,
    };
  }

  _updateArms(dt, out) {
    // Tonicidad muscular propia de cada lado: frecuencias y semillas
    // distintas para que los brazos nunca sean espejo.
    const t = this.time;
    this.armTone.left.z = valueNoise1D(t * 0.045, 11.2) * 0.055;
    this.armTone.right.z = valueNoise1D(t * 0.037, 27.9) * 0.055;
    this.armTone.left.elbow = valueNoise1D(t * 0.061, 43.1) * 0.10;
    this.armTone.right.elbow = valueNoise1D(t * 0.053, 59.4) * 0.10;
    this.armTone.left.y = valueNoise1D(t * 0.041, 71.7) * 0.035;
    this.armTone.right.y = valueNoise1D(t * 0.049, 83.2) * 0.035;

    // Micro-acciones discretas: subir el antebrazo un momento, girarse la
    // muñeca, tocarse el codo.
    this.armFidgetTimer -= dt;
    if (this.armFidgetTimer <= 0) {
      this.armFidgetTimer = this._rand(6.0, 16.0);
      const side = this.rng ? (this.rng.chance(0.5) ? "left" : "right") : "left";
      this.armFidgetTarget[side] = this._rand(0.5, 1.0) * (this.rng ? this.rng.sign() : 1);
    }
    this.armFidget.left = lerp(this.armFidget.left, this.armFidgetTarget.left, 1 - Math.exp(-6 * dt));
    this.armFidget.right = lerp(this.armFidget.right, this.armFidgetTarget.right, 1 - Math.exp(-6 * dt));

    const swingL = valueNoise1D(t * 0.12, 5.5) * 0.030;
    const swingR = valueNoise1D(t * 0.104, 15.8) * 0.030;

    out.arms.left = {
      shoulderZ: this.armTone.left.z,
      shoulderY: this.armTone.left.y,
      elbow: this.armTone.left.elbow + swingL,
      wrist: this.armFidget.left * 0.09,
    };
    out.arms.right = {
      shoulderZ: this.armTone.right.z,
      shoulderY: this.armTone.right.y,
      elbow: this.armTone.right.elbow + swingR,
      wrist: this.armFidget.right * 0.09,
    };
  }

  _updateGesture(dt, out, ctx) {
    if (this.gesture) {
      this.gesture.t += dt;
      const g = this.gesture;
      const p = clamp(g.t / g.duration, 0, 1);
      const env = gestureEnvelope(p);

      const bones = {};
      GESTURES[g.name].apply(bones, p, g.variant);
      // Se escala el delta por la envoltura (anticipacion + curva).
      for (const key of Object.keys(bones)) {
        const b = bones[key];
        bones[key] = delta(b.x * env, b.y * env, b.z * env);
      }
      out.bones = bones;
      out.gesture = { type: g.name, progress: p, variant: g.variant, envelope: env };

      if (g.gaze && GESTURES[g.name].gaze) {
        const gaze = GESTURES[g.name].gaze(p, g.variant);
        out.gaze = { x: gaze.x * env, y: gaze.y * env };
      }

      if (p >= 1) {
        this.gesture = null;
        this.gestureTimer = this._rand(6.0, 14.0);
      }
      return;
    }

    this.gestureTimer -= dt;
    if (this.gestureTimer > 0) return;

    // Elegir gesto sin repetir el anterior ni ninguno de los ultimos 3.
    let index = this.rng
      ? this.rng.pickAvoiding(GESTURE_NAMES, this.lastGesture, 3, this.history)
      : Math.floor(Math.random() * GESTURE_NAMES.length);
    const name = GESTURE_NAMES[index];
    const def = GESTURES[name];
    const variants = def.variants || 3;
    const variant = this.rng ? this.rng.int(0, variants - 1) : 0;

    this.gesture = {
      name,
      variant,
      t: 0,
      duration: this._rand(def.duration[0], def.duration[1]),
    };
    this.lastGesture = index;
    this.history.push(index);
    if (this.history.length > 4) this.history.shift();
    this.gestureTimer = this._rand(6.0, 14.0);
  }
}

export { GESTURES, GESTURE_NAMES, easeInOutCubic };
