/**
 * Utilidades de interpolación, curvas de easing y amortiguación.
 *
 * Este módulo concentra todas las curvas usadas por el motor de animación para
 * que el estilo de movimiento sea homogéneo en cuerpo, cara y mirada.
 */

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function inverseLerp(a, b, v) {
  if (a === b) return 0;
  return clamp((v - a) / (b - a), 0, 1);
}

export function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export function smootherstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export function easeOutCubic(t) {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInCubic(t) {
  const x = clamp(t, 0, 1);
  return x * x * x;
}

export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeInOutSine(t) {
  const x = clamp(t, 0, 1);
  return -(Math.cos(Math.PI * x) - 1) / 2;
}

export function easeOutQuad(t) {
  const x = clamp(t, 0, 1);
  return 1 - (1 - x) * (1 - x);
}

/**
 * Amortiguación exponencial independiente de la tasa de refresco.
 * speed = velocidad de convergencia (1/e cada ~1/speed segundos).
 */
export function damp(current, target, speed, dt) {
  if (dt <= 0) return current;
  return current + (target - current) * (1 - Math.exp(-speed * dt));
}

/**
 * Amortiguación con velocidad máxima (evita overshoot y saltos).
 */
export function dampLimited(current, target, speed, dt, maxSpeed = Infinity) {
  if (dt <= 0) return current;
  const desired = target - current;
  const maxStep = maxSpeed * dt;
  const step = clamp(desired, -maxStep, maxStep);
  return current + step * (1 - Math.exp(-speed * dt));
}

/**
 * Movimiento angular con velocidad máxima (rad/s).
 */
export function moveTowards(current, target, maxDelta) {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}
