import { clamp, damp } from "./easing.js";

const GROUPS = [
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
  "mouth",
  "blink",
  "happy",
  "angry",
  "sad",
  "surprised",
  "blush",
  "jitome",
  "shyEyes",
  "starEyes",
  "darkEyes",
  "smugMouth",
  "browAngry",
  "browSad",
];

/**
 * Controlador automático de BlendShapes / MorphTargets para modelos .fbx y .glb
 * (incluidos paquetes .unitypackage de VRChat/Booth como MesmerizerMiku y exportaciones Blender).
 * Explota al 100% expresiones nativas (ojos ><, StraightEye, Star, Dark, Chi, Suprise, cejas L/R)
 * junto con los 5 visemas y FaceController.
 */
export class MorphExpressionController {
  constructor() {
    this.bindings = {};
    this.current = {};
    for (const g of GROUPS) {
      this.bindings[g] = [];
      this.current[g] = 0;
    }
    this.elapsed = 0;
    this.vowelIdx = 0;
    this.vowelTimer = 0;
  }

  bind(root) {
    this.clear();
    if (!root) return 0;

    const visemeMatchers = {
      aa: [/vrc\.v_aa/i, /viseme_aa/i, /(^|[_\s.])(aa|ah|a)($|[_\s.])/i, /あ/],
      ih: [/vrc\.v_ih/i, /viseme_ih/i, /(^|[_\s.])(ih|i)($|[_\s.])/i, /い/],
      ou: [/vrc\.v_ou/i, /viseme_ou/i, /(^|[_\s.])(ou|oo|u)($|[_\s.])/i, /う/],
      ee: [/vrc\.v_ee?/i, /viseme_ee?/i, /(^|[_\s.])(ee|eh|e)($|[_\s.])/i, /え/],
      oh: [/vrc\.v_oh/i, /viseme_oh/i, /(^|[_\s.])(oh|o)($|[_\s.])/i, /お/],
    };

    const otherMatchers = {
      mouth: [/vrc\.v_ch/i, /jawopen/i, /mouth_?open/i],
      blink: [/vrc\.blink/i, /^blink(_?[lr])?$/i, /eye_?close/i, /eyes?_?closed/i, /まばたき/],
      happy: [/joy/i, /happy/i, /smile/i, /fun/i, /笑い|にっこり/],
      angry: [/^angry$/i, /angr/i, /anger/i, /怒り/],
      sad: [/^sad$/i, /sorrow/i, /哀|困り/],
      surprised: [/sur?pris/i, /shock/i, /びっくり/],
      blush: [/blush/i, /cheek/i, /tere/i, /shy/i, /照れ/],
      jitome: [/straighteye/i, /jitome/i, /disdain/i, /stare/i, /じと目/],
      shyEyes: [/^><$/i, /wince/i, /はぅ/],
      starEyes: [/^star$/i, /star_?eyes?/i, /星目/],
      darkEyes: [/^dark$/i, /yami/i, /gloom/i, /瞳小/],
      smugMouth: [/^chi$/i, /smug/i, /smirk/i, /にやり/],
      browAngry: [/^down[lr]$/i, /^front[lr]$/i],
      browSad: [/^up[lr]$/i],
    };

    let count = 0;
    root.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return;
      for (const [name, idx] of Object.entries(obj.morphTargetDictionary)) {
        let matchedViseme = false;
        for (const [vGroup, regexes] of Object.entries(visemeMatchers)) {
          if (regexes.some((rx) => rx.test(name))) {
            this.bindings[vGroup].push({ influences: obj.morphTargetInfluences, idx, name });
            matchedViseme = true;
            count++;
            break;
          }
        }
        for (const [group, regexes] of Object.entries(otherMatchers)) {
          if (group === "mouth" && matchedViseme) continue;
          // Mantener separados ojos/cejas de boca, sonrisa y rubor. Los
          // patrones amplios no deben activar varios canales faciales a la vez.
          if (
            ["happy", "blush", "smugMouth"].includes(group) &&
            /eye|blink|wink|brow|lid/i.test(name)
          ) continue;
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
    for (const k of GROUPS) {
      this.bindings[k] = [];
      this.current[k] = 0;
    }
    this.vowelIdx = 0;
    this.vowelTimer = 0;
  }

  get hasBindings() {
    return GROUPS.some((g) => this.bindings[g].length > 0);
  }

  _setGroup(group, value) {
    const v = clamp(value, 0, 1);
    for (const item of this.bindings[group]) {
      item.influences[item.idx] = v;
    }
  }

  update(dt, backendState, smoothLevel, audioFrame, isBlink, faceOutput = null) {
    if (!this.hasBindings) return;
    this.elapsed += dt;

    const rms = audioFrame?.rms || 0;
    const isTalking =
      backendState === "hablando" || backendState === "speaking" || rms > 0.035;
    const speechAmp = isTalking ? Math.min(1, Math.max(smoothLevel || 0, rms * 2.5)) : 0;

    let vAa = 0, vIh = 0, vOu = 0, vEe = 0, vOh = 0;
    const hasFaceSpeech = faceOutput && ((faceOutput.aa || 0) + (faceOutput.oh || 0) + (faceOutput.ih || 0) + (faceOutput.ee || 0) + (faceOutput.ou || 0) > 0.01);
    if (hasFaceSpeech) {
      vAa = faceOutput.aa || 0;
      vIh = faceOutput.ih || 0;
      vOu = faceOutput.ou || 0;
      vEe = faceOutput.ee || 0;
      vOh = faceOutput.oh || 0;
    } else if (speechAmp > 0.02) {
      this.vowelTimer += dt;
      if (audioFrame?.onset || this.vowelTimer > 0.14) {
        this.vowelIdx = (this.vowelIdx + 1) % 5;
        this.vowelTimer = 0;
      }
      const cycle = [
        [1.0, 0.06, 0.08, 0.0, 0.24],
        [0.12, 1.0, 0.04, 0.18, 0.0],
        [0.08, 0.0, 1.0, 0.0, 0.40],
        [0.05, 0.14, 0.0, 1.0, 0.0],
        [0.32, 0.0, 0.42, 0.0, 1.0],
      ][this.vowelIdx];
      vAa = speechAmp * cycle[0];
      vIh = speechAmp * cycle[1];
      vOu = speechAmp * cycle[2];
      vEe = speechAmp * cycle[3];
      vOh = speechAmp * cycle[4];
    }

    let targetHappy = 0;
    let targetAngry = 0;
    let targetSad = 0;
    let targetSurprised = 0;
    let targetBlush = 0;
    let targetJitome = 0;
    let targetShyEyes = 0;
    let targetStarEyes = 0;
    let targetDarkEyes = 0;
    let targetSmugMouth = 0;
    let targetBrowAngry = 0;
    let targetBrowSad = 0;
    let forceClose = false;

    const s = backendState || "idle";
    if (s === "celebrando" || s === "alegre" || s === "victoria" || s === "festejo_paz" || s === "happy") {
      targetHappy = s === "celebrando" || s === "victoria" ? 0.72 : 0.58;
      targetBlush = 0.45;
      targetStarEyes = s === "celebrando" || s === "festejo_paz" ? 0.55 : 0;
    } else if (s === "asentir") {
      targetHappy = 0.18;
    } else if (s === "deredere" || s === "enamorada" || s === "face_caress" || s === "hand_touch") {
      targetHappy = s === "face_caress" || s === "hand_touch" ? 0.42 : 0.70;
      targetBlush = 0.88;
      targetStarEyes = s === "deredere" || s === "enamorada" ? 0.75 : 0.0;
    } else if (s === "tehepero") {
      targetHappy = 0.72;
      targetBlush = 0.70;
      targetShyEyes = 0.35;
      targetSmugMouth = 0.55;
    } else if (s === "smug" || s === "niyari") {
      targetJitome = 0.62;
      targetSmugMouth = 0.68;
      targetHappy = 0.24;
      targetBlush = 0.42;
      targetBrowAngry = 0.30;
    } else if (s === "nya_cat" || s === "nya" || s === "skirt_full_allow") {
      targetHappy = 0.60;
      targetBlush = 0.65;
      targetStarEyes = 0;
    } else if (s === "timida" || s === "apenada" || s === "skirt_shy_allow") {
      targetSad = 0.35;
      targetSurprised = s === "skirt_shy_allow" ? 0.45 : 0.20;
      targetShyEyes = s === "skirt_shy_allow" ? 0.46 : 0.30;
      targetBrowSad = 0.78;
      targetBlush = 1.0;
    } else if (s === "tsundere" || s === "puchero" || s === "skirt_rejected_angry" || s === "belly_defend" || s === "angry") {
      targetAngry = 0.85;
      targetJitome = s === "tsundere" ? 0.62 : 0.38;
      targetBrowAngry = 0.90;
      targetBlush = s === "belly_defend" ? 0.45 : 0.90;
    } else if (s === "llorar" || s === "berrinche" || s === "sad" || s === "mareado") {
      targetSad = 0.90;
      targetShyEyes = 0.85;
      targetBrowSad = 0.90;
      targetBlush = 0.50;
    } else if (s === "shock_anime" || s === "nani" || s === "alerta_sistema" || s === "alert" || s === "caida_equilibrio" || s === "confundido") {
      targetSurprised = 0.88;
      targetDarkEyes = s === "shock_anime" || s === "nani" ? 0.85 : 0.0;
      targetBlush = s === "caida_equilibrio" ? 0.75 : 0.25;
    } else if (s === "dormida" || s === "modo_gaming_dormida") {
      forceClose = true;
    }

    if (faceOutput) {
      targetHappy = Math.max(targetHappy, faceOutput.happy || 0);
      targetAngry = Math.max(targetAngry, faceOutput.angry || 0);
      targetSad = Math.max(targetSad, faceOutput.sad || 0);
      targetSurprised = Math.max(targetSurprised, faceOutput.surprised || 0);
      targetBlush = Math.max(targetBlush, faceOutput.blush || 0);
    }

    const blinkVal = forceClose ? 1.0 : faceOutput ? Math.max(faceOutput.blink || 0, isBlink ? 1.0 : 0.0) : (isBlink ? 1.0 : 0.0);
    const maxViseme = Math.max(vAa, vIh, vOu, vEe, vOh);

    const targets = {
      aa: vAa,
      ih: vIh,
      ou: vOu,
      ee: vEe,
      oh: vOh,
      mouth: Math.max(speechAmp, maxViseme),
      blink: blinkVal,
      happy: targetHappy,
      angry: targetAngry,
      sad: targetSad,
      surprised: targetSurprised,
      blush: targetBlush,
      jitome: targetJitome,
      shyEyes: targetShyEyes,
      starEyes: targetStarEyes,
      darkEyes: targetDarkEyes,
      smugMouth: targetSmugMouth,
      browAngry: targetBrowAngry,
      browSad: targetBrowSad,
    };

    for (const [k, tgt] of Object.entries(targets)) {
      const speed = k === "blink" ? 32 : (k === "mouth" || k.length === 2) ? 26 : 12;
      this.current[k] = damp(this.current[k], tgt, speed, dt);
      this._setGroup(k, this.current[k]);
    }
  }
}
