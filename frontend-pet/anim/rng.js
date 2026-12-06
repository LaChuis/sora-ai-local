/**
 * Generación de aleatoriedad reproducible.
 *
 * El motor de animación histórico usaba osciladores deterministas (senos con
 * semilla fija), lo que provocaba que el personaje repitiera exactamente el
 * mismo patrón cada cierto tiempo. Aquí se centraliza una RNG con semilla de
 * sesión para que parpadeos, gestos y micro-ajustes sean irrepetibles.
 */

import { clamp } from "./easing.js";

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0) {
  const base = mulberry32(seed);
  let spare = null;

  const rng = {
    seed,

    next: () => base(),

    range: (min, max) => min + (max - min) * base(),

    int: (min, max) => Math.floor(min + (max - min + 1) * base()),

    chance: (p) => base() < p,

    pick: (arr) => arr[Math.floor(base() * arr.length)],

    sign: () => (base() < 0.5 ? -1 : 1),

    /** Muestra gaussiana (Box-Muller con reserva). */
    gauss: (mean = 0, sd = 1) => {
      if (spare !== null) {
        const v = spare;
        spare = null;
        return mean + sd * v;
      }
      let u = 0;
      let v = 0;
      let s = 0;
      do {
        u = base() * 2 - 1;
        v = base() * 2 - 1;
        s = u * u + v * v;
      } while (s === 0 || s >= 1);
      const mul = Math.sqrt((-2 * Math.log(s)) / s);
      spare = v * mul;
      return mean + sd * u * mul;
    },

    /** Distribución exponencial: útil para intervalos de parpadeo (Poisson). */
    exponential: (mean) => -Math.log(1 - base()) * mean,

    shuffle: (arr) => {
      const out = arr.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(base() * (i + 1));
        const tmp = out[i];
        out[i] = out[j];
        out[j] = tmp;
      }
      return out;
    },

    /**
     * Elige un índice evitando repetir el anterior (o los N últimos).
     */
    pickAvoiding(arr, lastIndex, historySize = 1, history = []) {
      if (arr.length <= 1) return 0;
      let idx = Math.floor(base() * arr.length);
      let guard = 0;
      while (
        guard < 12 &&
        (idx === lastIndex || history.slice(-historySize).includes(idx))
      ) {
        idx = Math.floor(base() * arr.length);
        guard++;
      }
      return idx;
    },
  };

  return rng;
}

/**
 * RNG de sesión: una semilla nueva por arranque de la aplicación.
 */
export const sessionRng = createRng();

/**
 * Ruido de valor 1D interpolado con smoothstep.
 * Sustituye a los senos de frecuencia fija: es continuo pero no periódico.
 */
export function valueNoise1D(t, seed = 0) {
  const i = Math.floor(t);
  const f = t - i;
  const hash = (n) => {
    const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453123;
    return x - Math.floor(x);
  };
  const u = f * f * (3 - 2 * f);
  const a = hash(i);
  const b = hash(i + 1);
  return (a + (b - a) * u) * 2 - 1;
}

/**
 * Ruido fractal (fBm) de 1D: varias octavas de value noise.
 */
export function fbm1D(t, seed = 0, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise1D(t * freq, seed + i * 17.13) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return norm > 0 ? clamp(sum / norm, -1, 1) : 0;
}
