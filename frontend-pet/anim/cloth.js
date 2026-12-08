/**
 * Fisica de pelo, ropa y contenido suelto (SpringBones de VRM).
 *
 * Por que el pelo y la ropa se veian "tiesos":
 *
 *  1. Los colisores se encogian al 50% de su radio. Con el radio a la mitad el
 *     pelo y la falda se hunden dentro del cuerpo en vez de descansar sobre
 *     los hombros y la cadera: la tela queda desinflada y sin volumen.
 *
 *  2. gravityPower se dejaba en el valor del modelo, que en la mayoria de los
 *     VRM es 0. Sin gravedad el SpringBone no tiene ninguna fuerza externa:
 *     el pelo se comporta como una extension rigida de la cabeza (carton).
 *
 *  3. stiffness / dampingRatio / dragForce se dejaban en los valores del
 *     modelo, normalmente rigidos, y sin caida por profundidad de cadena (la
 *     punta de una coleta se comportaba igual que su raiz).
 *
 *  4. La brisa se aplicaba todos los frames con un vector global, asi que el
 *     pelo nunca podia "posarse": estaba en movimiento permanente.
 *
 * Este modulo agrupa las articulaciones por tipo, aplica una caida de rigidez
 * por profundidad de cadena, activa y dosifica la gravedad, y genera rafagas
 * con direccion giratoria para que el pelo se mueva en ola y no al unisono.
 */

import * as THREE from "three";
import { clamp, damp, lerp, smoothstep } from "./easing.js";
import { valueNoise1D } from "./rng.js";

/**
 * Clasificacion de articulaciones por nombre de hueso.
 * Los grupos que no aparecen aqui (pecho, mallas, colas de rig) NO se tocan:
 * los modelos los traen calibrados y estropearlos se nota.
 */
const GROUP_PATTERNS = [
  ["hair", /hair|bang|twin|ponytail|ahoge|braid|side_lock|刘海|前髪|横髪|後髪|おさげ|アホ毛|髪/],
  ["skirt", /skirt|hem|dress|frill|apron|pleat|hakama|kilt|onepiece|スカート|裾|ひだ|连衣裙/],
  ["ear", /ear|kemono|neko|fox|耳|ねこ/],
  ["tail", /tail|shippo|しっぽ|尻尾|尾/],
  ["breast", /breast|boob|oppai|胸| breasts/],
];

/**
 * Parametros por grupo.
 *
 *  stiffnessFalloff : multiplicador de rigidez segun profundidad de cadena
 *  dampingRatio      : amortiguacion (0 = oscila mucho, 1 = critico)
 *  gravityPower      : gravedad externa en la direccion gravityDir
 *  dragForce         : resistencia del aire (amortigua el vaiven)
 */
const GROUP_PROFILES = {
  hair: {
    stiffnessFalloff: [1.0, 0.78, 0.60, 0.48, 0.42],
    dampingRatio: 0.50,
    gravityPower: 0.36,
    dragForce: 0.64,
    windGain: 0.85,
  },
  skirt: {
    stiffnessFalloff: [1.0, 0.98, 0.95, 0.92, 0.90],
    dampingRatio: 0.72,
    gravityPower: 0.12,
    dragForce: 0.58,
    windGain: 0.04,
  },
  ear: {
    stiffnessFalloff: [0.9, 0.85, 0.8, 0.8, 0.8],
    dampingRatio: 0.4,
    gravityPower: 0.5,
    dragForce: 0.45,
    windGain: 1.15,
  },
  tail: {
    stiffnessFalloff: [1.0, 0.85, 0.72, 0.66, 0.62],
    dampingRatio: 0.45,
    gravityPower: 0.45,
    dragForce: 0.5,
    windGain: 0.8,
  },
};

const _quat = new THREE.Quaternion();
const _quatPrev = new THREE.Quaternion();
const _euler = new THREE.Euler();

export class ClothTuner {
  constructor({ rng } = {}) {
    this.rng = rng;
    this.entries = [];
    this.analyzed = false;
    this.windAngle = 0;
    this.gust = 0;
    this.gustTarget = 0;
    this.gustTimer = 0;
    this.prevHeadYaw = 0;
    this.headYawVel = 0;
    this.swingImpulse = 0;
    this._started = false;
  }

  reset() {
    this.entries.length = 0;
    this.analyzed = false;
    this._started = false;
    this.gust = 0;
    this.gustTarget = 0;
  }

  _classify(boneName) {
    const lower = (boneName || "").toLowerCase();
    for (const [group, pattern] of GROUP_PATTERNS) {
      if (pattern.test(lower)) return group;
    }
    return null;
  }

  /**
   * Analiza el VRM: clasifica las articulaciones y calcula la profundidad de
   * cadena (0 = raiz) recorriendo los huesos padre.
   */
  analyze(vrm, capabilities = null) {
    this.reset();
    const manager = vrm?.springBoneManager;
    const joints = manager?.joints;
    const jointCount = Array.isArray(joints) ? joints.length : joints?.size || 0;
    if (!manager || !joints || jointCount === 0) return;

    // Mapa hueso -> articulacion para poder recorrer la cadena hacia arriba.
    const byBone = new Map();
    for (const joint of joints) {
      if (joint.bone) byBone.set(joint.bone, joint);
    }

    const preassigned = new Set();
    const preassign = (list, group) => {
      for (const joint of list || []) {
        const entry = this._makeEntry(joint, group);
        if (entry) {
          this.entries.push(entry);
          preassigned.add(joint);
        }
      }
    };

    // El inspector del sistema de fisica ya sabe que articulaciones son pelo
    // y cuales falda (usa posicion en el mundo, no solo el nombre).
    if (capabilities) {
      preassign(capabilities.hairJoints, "hair");
      preassign(capabilities.skirtJoints, "skirt");
    }

    for (const joint of joints) {
      if (preassigned.has(joint)) continue;
      const group = this._classify(joint.bone?.name);
      if (!group) continue;
      if (group === "breast") continue; // nunca se tocan
      const entry = this._makeEntry(joint, group);
      if (entry) this.entries.push(entry);
    }

    // Calcular profundidad de cadena.
    for (const entry of this.entries) {
      entry.depth = this._depthOf(entry.joint, byBone);
      entry.phase = entry.depth * 0.16;
      entry.gustDelay = entry.depth * 0.18;
    }

    this.analyzed = true;
    const summary = {};
    for (const e of this.entries) summary[e.group] = (summary[e.group] || 0) + 1;
    if (this.entries.length) {
      console.info(
        `[Ropa/Pelo] ${this.entries.length} articulaciones ajustadas:`,
        Object.entries(summary)
          .map(([g, n]) => `${g}=${n}`)
          .join(", ")
      );
    }
  }

  _makeEntry(joint, group) {
    const settings = joint.settings;
    if (!settings) return null;
    if (settings._clothOriginal === undefined) {
      settings._clothOriginal = {
        stiffness: settings.stiffness,
        dampingRatio: settings.dampingRatio,
        gravityPower: settings.gravityPower,
        dragForce: settings.dragForce,
      };
    }
    return { joint, group, settings, depth: 0, phase: 0, gustDelay: 0 };
  }

  _depthOf(joint, byBone) {
    let depth = 0;
    let bone = joint.bone?.parent;
    let guard = 0;
    while (bone && guard < 24) {
      const parentJoint = byBone.get(bone);
      if (parentJoint) depth++;
      bone = bone.parent;
      guard++;
    }
    return depth;
  }

  /**
   * Aplica los parametros por grupo y la brisa con rafagas.
   *
   * @param {object} vrm
   * @param {object} opts
   * @param {number} opts.elapsed
   * @param {number} opts.dt
   * @param {boolean} opts.dragging
   * @param {object} opts.dragVelocity
   */
  apply(vrm, { elapsed = 0, dt = 0.016, dragging = false, dragVelocity = null, skipJoints = null } = {}) {
    if (!this.analyzed || this.entries.length === 0) return;

    // --- Rafagas: el viento aparece y desaparece, de modo que el pelo puede
    //     "posarse" cuando el personaje esta en calma. ---
    this.gustTimer -= dt;
    if (this.gustTimer <= 0) {
      this.gustTimer = this.rng ? this.rng.range(2.5, 7.0) : 4.0;
      this.gustTarget = this.rng ? this.rng.range(0.15, 1.0) : 0.5;
    }
    const gustNoise = (valueNoise1D(elapsed * 0.21, 41.3) + 1) * 0.5;
    this.gust = damp(this.gust, this.gustTarget * (0.35 + 0.65 * gustNoise), 0.9, dt);

    // La direccion de la brisa gira lentamente: el pelo no se empuja siempre
    // hacia el mismo lado.
    this.windAngle += dt * 0.22;

    // --- Impulso por el barrido de la cabeza: el pelo "tarda" en seguir ---
    const headNode = vrm?.humanoid?.getNormalizedBoneNode("head");
    if (headNode) {
      headNode.getWorldQuaternion(_quat);
      if (this._started) {
        _euler.setFromQuaternion(_quat, "YXZ");
        let dy = _euler.y - this.prevHeadYaw;
        if (dy > Math.PI) dy -= Math.PI * 2;
        if (dy < -Math.PI) dy += Math.PI * 2;
        const vel = dy / Math.max(dt, 1e-3);
        this.headYawVel = damp(this.headYawVel, vel, 9, dt);
        this.swingImpulse = clamp(-this.headYawVel * 0.55, -0.7, 0.7);
      }
      this.prevHeadYaw = _euler.y;
      this._started = true;
    }

    const baseWind = 0.34 * this.gust;
    const windX = Math.cos(this.windAngle) * baseWind + this.swingImpulse * 0.25;
    const windZ = Math.sin(this.windAngle) * baseWind;

    for (const entry of this.entries) {
      if (skipJoints && skipJoints.has(entry.joint)) continue;
      const profile = GROUP_PROFILES[entry.group];
      if (!profile) continue;
      const s = entry.settings;
      const orig = s._clothOriginal;

      // Caida de rigidez por profundidad de cadena: la punta es mas blanda.
      const falloff = profile.stiffnessFalloff[
        Math.min(entry.depth, profile.stiffnessFalloff.length - 1)
      ];
      s.stiffness = orig.stiffness * falloff;
      s.dampingRatio = profile.dampingRatio;
      s.gravityPower = profile.gravityPower;
      s.dragForce = profile.dragForce;

      // Brisa por articulacion: en falda mantenemos gravedad casi vertical para
      // que los pliegues no giren hacia adentro atravesando los muslos.
      let jx = 0;
      let jz = 0;
      if (entry.group === "skirt") {
        jx = windX * profile.windGain;
        jz = windZ * profile.windGain;
      } else {
        const localGust = this.gust * (0.55 + 0.45 * Math.sin(elapsed * 1.7 - entry.gustDelay));
        const gx = windX * profile.windGain * (0.5 + localGust);
        const gz = windZ * profile.windGain * (0.5 + localGust);
        const ca = Math.cos(entry.phase);
        const sa = Math.sin(entry.phase);
        jx = gx * ca - gz * sa;
        jz = gz * ca + gx * sa;
      }

      if (dragging && dragVelocity) {
        // Inercia al arrastrar: el cuerpo se mueve de verdad y la fisica
        // arrastra el pelo. La fuerza extra acelera la inercia.
        s.gravityDir.set(
          clamp(-dragVelocity.x * 0.0016, -1.2, 1.2) + jx,
          -1.6,
          clamp(-dragVelocity.y * 0.0016, -1.0, 1.0) + jz
        );
      } else {
        s.gravityDir.set(jx, -1.0, jz);
      }
      s.gravityDir.normalize();
    }
  }

  /**
   * Restaura los valores originales de las articulaciones (util para depurar).
   */
  restore() {
    for (const entry of this.entries) {
      const orig = entry.settings._clothOriginal;
      if (!orig) continue;
      entry.settings.stiffness = orig.stiffness;
      entry.settings.dampingRatio = orig.dampingRatio;
      entry.settings.gravityPower = orig.gravityPower;
      entry.settings.dragForce = orig.dragForce;
    }
  }
}

export { lerp, smoothstep };
