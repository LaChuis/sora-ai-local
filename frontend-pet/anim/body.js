/**
 * Motor de dinamica corporal: resortes de 2do orden con retardo, rebote y
 * asentamiento.
 *
 * El problema que resuelve este modulo:
 *
 * El motor anterior aplicaba a todos los huesos el mismo resorte casi
 * criticamente amortiguado (zeta = 0.66 ... 1.12). Con zeta >= 1 el hueso
 * "crepa" hacia su objetivo y se planta: no hay inercia, no hay rebote y no
 * hay asentamiento. Ademas todos los huesos recibian el objetivo en el mismo
 * instante, asi que el cuerpo entero se movia como un bloque rigido (no
 * habia solapamiento anatomico entre torso y extremidades).
 *
 * Aqui:
 *   - zeta por hueso: las extremidades rebotan y se asientan, el torso no.
 *   - retardo por hueso (cola de historial con marcas de tiempo): la cadena
 *     cervical -> hombro -> codo -> muñeca va con retardo real, como el
 *     cuerpo humano.
 *   - tope de rebote: un cambio grande de estado no produce latigazos.
 *   - damping derivado de zeta: escalar la rigidez conserva el caracter.
 */

import { clamp } from "./easing.js";

/**
 * Amortiguacion derivada del ratio de amortiguacion y la rigidez.
 */
export function dampingFor(stiffness, zeta) {
  return 2 * zeta * Math.sqrt(Math.max(1, stiffness));
}

/**
 * Perfiles por hueso.
 *
 *   stiffness : rigidez del resorte (rad/s^2 por rad)
 *   zeta      : ratio de amortiguacion (< 1 rebota, 1 critico, > 1 lento)
 *   delay     : retardo del objetivo en segundos (solapamiento anatomico)
 *   overshoot : tope maximo de rebote respecto al objetivo (rad)
 */
export const BONE_SPRING_PROFILES = {
  hips: { stiffness: 104, zeta: 0.78, delay: 0.0, overshoot: 0.14 },
  spine: { stiffness: 118, zeta: 0.76, delay: 0.025, overshoot: 0.14 },
  chest: { stiffness: 130, zeta: 0.74, delay: 0.048, overshoot: 0.15 },
  neck: { stiffness: 140, zeta: 0.68, delay: 0.060, overshoot: 0.15 },
  head: { stiffness: 150, zeta: 0.64, delay: 0.078, overshoot: 0.16 },
  leftShoulder: { stiffness: 124, zeta: 0.72, delay: 0.035, overshoot: 0.09 },
  rightShoulder: { stiffness: 124, zeta: 0.72, delay: 0.035, overshoot: 0.09 },
  leftUpperArm: { stiffness: 128, zeta: 0.68, delay: 0.052, overshoot: 0.12 },
  rightUpperArm: { stiffness: 128, zeta: 0.68, delay: 0.052, overshoot: 0.12 },
  leftLowerArm: { stiffness: 138, zeta: 0.64, delay: 0.076, overshoot: 0.14 },
  rightLowerArm: { stiffness: 138, zeta: 0.64, delay: 0.076, overshoot: 0.14 },
  leftHand: { stiffness: 150, zeta: 0.60, delay: 0.098, overshoot: 0.16 },
  rightHand: { stiffness: 150, zeta: 0.60, delay: 0.098, overshoot: 0.16 },
  leftUpperLeg: { stiffness: 116, zeta: 0.78, delay: 0.0, overshoot: 0.11 },
  rightUpperLeg: { stiffness: 116, zeta: 0.78, delay: 0.0, overshoot: 0.11 },
  leftLowerLeg: { stiffness: 130, zeta: 0.76, delay: 0.030, overshoot: 0.11 },
  rightLowerLeg: { stiffness: 130, zeta: 0.76, delay: 0.030, overshoot: 0.11 },
  leftFoot: { stiffness: 142, zeta: 0.74, delay: 0.052, overshoot: 0.10 },
  rightFoot: { stiffness: 142, zeta: 0.74, delay: 0.052, overshoot: 0.10 },
};

export const DEFAULT_BONE_PROFILE = { stiffness: 165, zeta: 0.72, delay: 0.035, overshoot: 0.14 };

/**
 * Resorte de rotacion Euler en 3 ejes con retardo de objetivo.
 */
export class SpringRot3 {
  constructor({
    stiffness = 120,
    zeta = 0.8,
    delay = 0,
    overshoot = 0.15,
    x = 0,
    y = 0,
    z = 0,
  } = {}) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;

    this.stiffness = stiffness;
    this.zeta = zeta;
    this.damping = dampingFor(stiffness, zeta);
    this.delay = delay;
    this.overshoot = overshoot;

    // Historial con marcas de tiempo del objetivo (permite retardar el
    // objetivo de forma independiente de la tasa de refresco).
    this.history = [];
    this.tx = x;
    this.ty = y;
    this.tz = z;
  }

  setProfile({ stiffness, zeta, delay, overshoot }) {
    if (stiffness !== undefined) this.stiffness = stiffness;
    if (zeta !== undefined) this.zeta = zeta;
    if (delay !== undefined) this.delay = delay;
    if (overshoot !== undefined) this.overshoot = overshoot;
    this.damping = dampingFor(this.stiffness, this.zeta);
  }

  _brakeAxis(positionKey, velocityKey, targetKey, cap) {
    const target = this[targetKey];
    let position = this[positionKey];
    let velocity = this[velocityKey];
    const delta = position - target;
    const distance = Math.abs(delta);

    if (distance > cap * 0.72 && velocity * delta > 0) {
      const u = Math.min(1, (distance - cap * 0.72) / Math.max(1e-6, cap * 0.28));
      velocity *= 1 - 0.72 * u * u;
    }
    if (distance > cap) {
      const sign = delta > 0 ? 1 : -1;
      position = target + sign * cap;
      if (velocity * sign > 0) velocity *= 0.35;
    }

    this[positionKey] = position;
    this[velocityKey] = velocity;
  }

  /**
   * Registra el objetivo actual en el historial retardado.
   */
  pushTarget(x, y, z, t) {
    const h = this.history;
    const last = h[h.length - 1];
    if (last && t - last.t < 1e-6) {
      last.x = x;
      last.y = y;
      last.z = z;
    } else {
      // Si es el primer registro, se siembra el historial con el objetivo
      // anterior en t - delay: de lo contrario el primer cambio de pose se
      // aplicaria sin retardo.
      if (h.length === 0 && this.delay > 0) {
        h.push({ t: t - this.delay, x: this.tx, y: this.ty, z: this.tz });
      }
      h.push({ t, x, y, z });
    }

    // Purga: solo hace falta historia suficiente para cubrir el retardo.
    const cutoff = t - (this.delay + 0.5);
    while (h.length > 2 && h[1].t < cutoff) h.shift();
  }

  /**
   * Muestrea el objetivo retardado con interpolacion lineal.
   */
  _sample(t) {
    const h = this.history;
    if (h.length === 0) return null;
    if (h.length === 1) return h[0];

    const want = t - this.delay;
    if (want <= h[0].t) return h[0];

    for (let i = h.length - 2; i >= 0; i--) {
      const a = h[i];
      const b = h[i + 1];
      if (a.t <= want && want <= b.t) {
        const span = b.t - a.t;
        const f = span > 1e-6 ? (want - a.t) / span : 0;
        return {
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          z: a.z + (b.z - a.z) * f,
        };
      }
    }
    return h[h.length - 1];
  }

  /**
   * Avanza el resorte.
   *
   * @param {number} dt        paso fijo de simulacion
   * @param {number} t         tiempo de simulacion acumulado
   * @param {number} stiffnessScale escala de rigidez (1 = sin cambio). Al
   *        escalarla se recalcula la amortiguacion para conservar el ratio
   *        de amortiguacion (y por tanto el "caracter" del movimiento).
   */
  update(dt, t, stiffnessScale = 1) {
    const k = this.stiffness * stiffnessScale;
    const d = dampingFor(k, this.zeta);

    const s = this._sample(t);
    if (s) {
      this.tx = s.x;
      this.ty = s.y;
      this.tz = s.z;
    }

    const subSteps = dt > 0.025 ? 3 : dt > 0.014 ? 2 : 1;
    const sdt = dt / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const ax = k * (this.tx - this.x) - d * this.vx;
      const ay = k * (this.ty - this.y) - d * this.vy;
      const az = k * (this.tz - this.z) - d * this.vz;

      this.vx += ax * sdt;
      this.vy += ay * sdt;
      this.vz += az * sdt;

      this.x += this.vx * sdt;
      this.y += this.vy * sdt;
      this.z += this.vz * sdt;
    }

    // El frenado progresivo conserva un poco de inercia antes del limite;
    // el recorte duro queda como proteccion contra latigazos extremos.
    if (this.overshoot > 0) {
      const cap = this.overshoot;
      this._brakeAxis("x", "vx", "tx", cap);
      this._brakeAxis("y", "vy", "ty", cap);
      this._brakeAxis("z", "vz", "tz", cap);
    }
  }

  reset(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.tx = x;
    this.ty = y;
    this.tz = z;
    this.history.length = 0;
  }
}

/**
 * Resorte escalar de 2do orden (traslaciones de pelvis).
 */
export class SpringVal {
  constructor(stiffness = 95, zeta = 0.85) {
    this.val = 0;
    this.vel = 0;
    this.stiffness = stiffness;
    this.zeta = zeta;
    this.damping = dampingFor(stiffness, zeta);
  }

  update(target, dt) {
    const subSteps = dt > 0.025 ? 3 : 2;
    const sdt = dt / subSteps;
    for (let i = 0; i < subSteps; i++) {
      const acc = this.stiffness * (target - this.val) - this.damping * this.vel;
      this.vel += acc * sdt;
      this.val += this.vel * sdt;
    }
    return this.val;
  }

  reset(val = 0) {
    this.val = val;
    this.vel = 0;
  }
}

/**
 * Acumulador de paso fijo: la fisica da el mismo resultado a 30, 60 o 144 fps.
 */
export class FixedStepAccumulator {
  constructor(step = 1 / 120, maxSteps = 8) {
    this.step = step;
    this.maxSteps = maxSteps;
    this.accum = 0;
    this.time = 0;
  }

  /**
   * Devuelve cuantos pasos fijos deben ejecutarse este frame.
   */
  steps(dt) {
    this.accum += dt;
    let n = 0;
    while (this.accum >= this.step && n < this.maxSteps) {
      this.accum -= this.step;
      n++;
    }
    // Si se ha acumulado demasiado (frame perdido), se descarta el sobrante
    // para no entrar en la espiral de la muerte.
    if (this.accum > this.step * this.maxSteps) this.accum = 0;
    return n;
  }

  advance() {
    this.time += this.step;
    return this.time;
  }

  reset() {
    this.accum = 0;
    this.time = 0;
  }
}

export { clamp };
