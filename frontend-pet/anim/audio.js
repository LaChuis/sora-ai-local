/**
 * Envolventes de audio y detección de onsets (acentos prosódicos).
 *
 * El backend ya emite el RMS real del PCM cada ~46 ms en el paquete
 * "hablando" (campo `nivel`). Aquí se convierte ese nivel en:
 *   - env    : envolvente con ataque/liberación (independiente del fps)
 *   - peak   : máximo reciente
 *   - onset  : flanco ascendente -> acento silábico
 *   - energy : energía acumulada para modular gestos
 */

import { clamp } from "./easing.js";

export class AudioEnvelope {
  constructor({ attack = 0.025, release = 0.12, onsetThreshold = 0.055, refractory = 0.12 } = {}) {
    this.attack = attack;
    this.release = release;
    this.onsetThreshold = onsetThreshold;
    this.refractory = refractory;

    this.env = 0;
    this.prevEnv = 0;
    this.peak = 0;
    this.onset = false;
    this.onsetCount = 0;
    this.sinceOnset = 999;
    this.speaking = false;
    this.silence = 0;
  }

  /**
   * @param {number} level nivel crudo 0..1 recibido del backend
   * @param {number} dt    delta time del frame
   * @param {boolean} externalOnset acento marcado por el backend
   */
  push(level, dt, externalOnset = false) {
    const target = clamp(level, 0, 1);
    const tau = target > this.env ? this.attack : this.release;
    const k = 1 - Math.exp(-dt / Math.max(1e-4, tau));
    this.env += (target - this.env) * k;

    this.onset = false;
    this.sinceOnset += dt;

    const rise = this.env - this.prevEnv;
    this.prevEnv = this.env;

    const detected =
      this.env > 0.06 &&
      rise > this.onsetThreshold &&
      this.sinceOnset > this.refractory;

    // El backend puede marcar el acento directamente: es mas fiable que
    // detectarlo solo por la pendiente de la envolvente.
    const external = externalOnset && this.env > 0.05 && this.sinceOnset > this.refractory;

    if (detected || external) {
      this.onset = true;
      this.onsetCount++;
      this.sinceOnset = 0;
    }

    this.peak = Math.max(this.env, this.peak * Math.exp(-dt / 0.45));

    if (this.env < 0.02) {
      this.silence += dt;
      if (this.silence > 0.25) this.speaking = false;
    } else {
      this.silence = 0;
      this.speaking = true;
    }

    return this.env;
  }

  reset() {
    this.env = 0;
    this.prevEnv = 0;
    this.peak = 0;
    this.onset = false;
    this.sinceOnset = 999;
    this.silence = 0;
    this.speaking = false;
  }
}
