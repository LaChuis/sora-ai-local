import { clamp, damp } from "./easing.js";

/**
 * Controlador automático de BlendShapes / MorphTargets para modelos .fbx y .glb
 * (incluidos paquetes .unitypackage de VRChat/Booth y exportaciones de Blender).
 * Soporta todos los estados en español, parpadeo biológico y lip-sync fluido.
 */
export class MorphExpressionController {
  constructor() {
    this.bindings = {
      mouth: [],
      blink: [],
      happy: [],
      angry: [],
      sad: [],
      surprised: [],
      blush: [],
    };
    this.current = {
      mouth: 0,
      blink: 0,
      happy: 0,
      angry: 0,
      sad: 0,
      surprised: 0,
      blush: 0,
    };
    this.elapsed = 0;
  }

  bind(root) {
    this.clear();
    if (!root) return 0;

    const matchers = {
      mouth: [/vrc\.v_(aa|oh|ou|ih|ch)/i, /(^|[_\s.])(aa|ah|jawopen|mouth_?open|a)($|[_\s.])/i, /あ/],
      blink: [/vrc\.blink/i, /blink(_?[lr])?/i, /eye_?close/i, /eyes?_?closed/i, /まばたき/],
      happy: [/joy/i, /happy/i, /smile/i, /fun/i, /笑い|にっこり/],
      angry: [/angr/i, /anger/i, /怒り/],
      sad: [/sorrow/i, /sad/i, /哀|困り/],
      surprised: [/surpris/i, /shock/i, /びっくり/],
      blush: [/blush/i, /cheek/i, /tere/i, /shy/i, /照れ/],
    };

    let count = 0;
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return;
      for (const [name, idx] of Object.entries(obj.morphTargetDictionary)) {
        for (const [group, regexes] of Object.entries(matchers)) {
          if (regexes.some((rx) => rx.test(name))) {
            this.bindings[group].push({ influences: obj.morphTargetInfluences, idx, name });
            count++;
          }
        }
      }
    });
    return count;
  }

  clear() {
    for (const k of Object.keys(this.bindings)) {
      this.bindings[k] = [];
      this.current[k] = 0;
    }
  }

  get hasBindings() {
    return Object.values(this.bindings).some((arr) => arr.length > 0);
  }

  _setGroup(group, value) {
    const v = clamp(value, 0, 1);
    for (const item of this.bindings[group]) {
      item.influences[item.idx] = v;
    }
  }

  update(dt, backendState, smoothLevel, audioFrame, isBlink) {
    if (!this.hasBindings) return;
    this.elapsed += dt;

    const rms = audioFrame?.rms || 0;
    const isTalking =
      backendState === "hablando" || backendState === "speaking" || rms > 0.035;
    const targetMouth = isTalking ? Math.min(1, Math.max(smoothLevel || 0, rms * 2.5)) : 0;

    let targetHappy = 0;
    let targetAngry = 0;
    let targetSad = 0;
    let targetSurprised = 0;
    let targetBlush = 0;
    let forceClose = false;

    const s = backendState || "idle";
    if (s === "celebrando" || s === "alegre" || s === "victoria" || s === "festejo_paz" || s === "happy" || s === "asentir") {
      targetHappy = 0.90;
      targetBlush = 0.45;
    } else if (s === "deredere" || s === "enamorada" || s === "face_caress" || s === "hand_touch") {
      targetHappy = 0.85;
      targetBlush = 0.85;
    } else if (s === "tehepero" || s === "smug" || s === "niyari" || s === "nya_cat" || s === "nya" || s === "skirt_full_allow") {
      targetHappy = 0.80;
      targetBlush = 0.55;
    } else if (s === "timida" || s === "apenada" || s === "skirt_shy_allow") {
      targetSad = 0.25;
      targetSurprised = 0.35;
      targetBlush = 0.95;
    } else if (s === "tsundere" || s === "puchero" || s === "skirt_rejected_angry" || s === "belly_defend" || s === "angry") {
      targetAngry = 0.85;
      targetBlush = 0.75;
    } else if (s === "llorar" || s === "berrinche" || s === "sad" || s === "mareado") {
      targetSad = 0.85;
      targetBlush = 0.45;
    } else if (s === "shock_anime" || s === "nani" || s === "alerta_sistema" || s === "alert" || s === "caida_equilibrio" || s === "confundido") {
      targetSurprised = 0.85;
      targetBlush = s === "caida_equilibrio" ? 0.65 : 0.20;
    } else if (s === "dormida" || s === "modo_gaming_dormida") {
      forceClose = true;
    } else if (isTalking) {
      targetHappy = 0.35;
    } else {
      targetHappy = 0.14;
    }

    const targets = {
      mouth: targetMouth,
      blink: forceClose || isBlink ? 1.0 : 0.0,
      happy: targetHappy,
      angry: targetAngry,
      sad: targetSad,
      surprised: targetSurprised,
      blush: targetBlush,
    };

    for (const [k, tgt] of Object.entries(targets)) {
      const speed = k === "blink" ? 30 : k === "mouth" ? 24 : 12;
      this.current[k] = damp(this.current[k], tgt, speed, dt);
      this._setGroup(k, this.current[k]);
    }
  }
}
