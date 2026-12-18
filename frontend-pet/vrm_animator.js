import * as THREE from "three";
import {
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeSphere,
} from "@pixiv/three-vrm";
import { FaceController } from "./anim/face.js";
import {
  SpringRot3,
  SpringVal,
  BONE_SPRING_PROFILES,
  DEFAULT_BONE_PROFILE,
  FixedStepAccumulator,
} from "./anim/body.js";
import {
  EXPRESSION_ALIASES,
  BROW_ALIASES,
  resolveExpressionNames,
  detectFaceCapabilities,
} from "./anim/expressions.js";
import { sessionRng } from "./anim/rng.js";
import { ClothTuner } from "./anim/cloth.js";
import { LifeDirector } from "./anim/life.js";
import { DollLimbController } from "./anim/doll_ik.js";
import { ArmIKSolver } from "./anim/arm_ik.js";

const ACTION_BEAT_BONES = new Set([
  "hips", "spine", "chest", "neck", "head",
  "leftShoulder", "rightShoulder",
  "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm",
  "leftHand", "rightHand",
]);

const MODEL_FACE_PRESET_STATE_ALIASES = {
  celebrando: ["star eyes", "smile2", "smile"],
  festejo_paz: ["star eyes", "smile2"],
  victoria: ["star eyes", "smile2"],
  alegre: ["smile", "calm"],
  asentir: ["smile"],
  saludo: ["smile"],
  timida: ["blush", "hau"],
  apenada: ["hau", "blush"],
  deredere: ["blush", "smile"],
  enamorada: ["blush", "smile2"],
  smug: ["smile2", "eye"],
  niyari: ["smile2", "eye"],
  tsundere: ["anger", "hau"],
  puchero: ["anger"],
  skirt_rejected_angry: ["anger"],
  llorar: ["cry"],
  berrinche: ["cry"],
  shock_anime: ["pale", "eye"],
  nani: ["pale", "eye"],
  confundido: ["eye", "pale"],
  nya_cat: ["hachume", "star eyes"],
  nya: ["hachume"],
  mareado: ["hachume", "eye"],
  pensando: ["eye"],
  pensando_arquitectura: ["eye"],
  escuchando: ["calm"],
};

/**
 * Utilidades matemáticas y de interpolación física
 */
function damp(current, target, speed, dt) {
  return current + (target - current) * (1 - Math.exp(-speed * dt));
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Generador de ruido orgánico multifrecuencia (aproximación fractal pseudo-Perlin).
 */
function organicNoise(t, seed = 0) {
  return (
    Math.sin(t * 1.05 + seed) * 0.52 +
    Math.sin(t * 2.21 + seed * 2.3) * 0.31 +
    Math.sin(t * 0.42 + seed * 3.7) * 0.17
  );
}

/**
 * Curva de ritmo expresivo "Slow-In / Slow-Out" con retención en los extremos.
 */
function expressiveWave(t, seed = 0) {
  const s = Math.sin(t + seed);
  const c = Math.sin(t * 0.5 + seed * 1.7) * 0.25;
  const shaped = Math.sign(s) * (1 - Math.pow(1 - Math.abs(s), 1.65));
  return clamp(shaped * 0.82 + c, -1, 1);
}

/**
 * Pulso asimétrico con anticipación.
 */
function asymmetricPulse(t, seed = 0) {
  const phase = (t + seed) % (Math.PI * 2);
  const raw = Math.sin(phase) + 0.35 * Math.sin(phase * 2.0 - 0.6);
  return clamp(raw * 0.78, -1, 1);
}

/**
 * Sistema de resortes físicos de 2do orden (Spring-Damper) para rotaciones Euler en 3 ejes.
 * La implementación vive en anim/body.js: incluye retardo de objetivo por
 * hueso (solapamiento anatomico), ratio de amortiguacion configurable y tope
 * de rebote.
 */

export function calibrateVrmSigns(vrm) {
  const signs = {
    armDownSign: -1,
    armForwardSign: 1,
    armRaiseXSign: -1,
    fingerCurlSign: 1,
    thumbPalmYSign: 1,
    thumbPalmZSign: 1,
    legForwardSign: -1,
    kneeBendSign: 1,
    ankleToeUpSign: -1,
    legOutSign: -1,
    spineForwardSign: 1,
    spineRollSign: 1,
  };
  const humanoid = vrm?.humanoid;
  if (!humanoid) return signs;

  const p0 = new THREE.Vector3();
  const pTest = new THREE.Vector3();

  // --- Calibración de brazos ---
  const lUpper = humanoid.getNormalizedBoneNode("leftUpperArm");
  const lLower = humanoid.getNormalizedBoneNode("leftLowerArm");
  const lHand = humanoid.getNormalizedBoneNode("leftHand");
  if (lUpper && lLower) {
    lUpper.rotation.set(0, 0, 0);
    lLower.rotation.set(0, 0, 0);
    vrm.scene.updateMatrixWorld(true);
    lLower.getWorldPosition(p0);

    lUpper.rotation.z = 0.8;
    vrm.scene.updateMatrixWorld(true);
    lLower.getWorldPosition(pTest);
    signs.armDownSign = pTest.y < p0.y ? 1 : -1;
    lUpper.rotation.z = 0;

    const targetForForward = lHand || lLower;
    vrm.scene.updateMatrixWorld(true);
    targetForForward.getWorldPosition(p0);

    if (lHand && lLower) {
      lLower.rotation.y = 0.8;
      vrm.scene.updateMatrixWorld(true);
      lHand.getWorldPosition(pTest);
      signs.armForwardSign = pTest.z > p0.z ? 1 : -1;
      lLower.rotation.y = 0;
    }

    lUpper.rotation.set(0, 0, 1.0 * signs.armDownSign);
    vrm.scene.updateMatrixWorld(true);
    lLower.getWorldPosition(p0);
    lUpper.rotation.x = 0.5;
    vrm.scene.updateMatrixWorld(true);
    lLower.getWorldPosition(pTest);
    signs.armRaiseXSign = pTest.z > p0.z ? 1 : -1;
    lUpper.rotation.set(0, 0, 0);
  }

  // --- Calibración de flexión de dedos (palma hacia abajo -Y en T-Pose) ---
  const lIdxProx = humanoid.getNormalizedBoneNode("leftIndexProximal");
  const lIdxMid = humanoid.getNormalizedBoneNode("leftIndexIntermediate") || humanoid.getNormalizedBoneNode("leftIndexDistal");
  if (lIdxProx && lIdxMid) {
    if (lUpper) lUpper.rotation.set(0, 0, 0);
    if (lLower) lLower.rotation.set(0, 0, 0);
    if (lHand) lHand.rotation.set(0, 0, 0);
    lIdxProx.rotation.set(0, 0, 0);
    vrm.scene.updateMatrixWorld(true);
    lIdxMid.getWorldPosition(p0);
    lIdxProx.rotation.z = 0.6;
    vrm.scene.updateMatrixWorld(true);
    lIdxMid.getWorldPosition(pTest);
    signs.fingerCurlSign = pTest.y < p0.y ? 1 : -1;
    lIdxProx.rotation.set(0, 0, 0);
  } else {
    signs.fingerCurlSign = signs.armDownSign;
  }

  const lThumbProx = humanoid.getNormalizedBoneNode("leftThumbProximal");
  const lThumbDist = humanoid.getNormalizedBoneNode("leftThumbDistal");
  const lPalmNode = humanoid.getNormalizedBoneNode("leftMiddleProximal") || lIdxProx || lHand;
  if (lThumbProx && lThumbDist && lPalmNode) {
    const palmUnder = new THREE.Vector3();
    lPalmNode.getWorldPosition(palmUnder);
    palmUnder.y -= 0.038;

    lThumbProx.rotation.set(0, 0, 0);
    lThumbProx.rotation.y = 0.65;
    vrm.scene.updateMatrixWorld(true);
    const dYPos = lThumbDist.getWorldPosition(pTest).distanceTo(palmUnder);
    lThumbProx.rotation.y = -0.65;
    vrm.scene.updateMatrixWorld(true);
    const dYNeg = lThumbDist.getWorldPosition(pTest).distanceTo(palmUnder);
    signs.thumbPalmYSign = dYPos <= dYNeg ? 1 : -1;

    lThumbProx.rotation.set(0, 0, 0);
    lThumbProx.rotation.z = 0.65;
    vrm.scene.updateMatrixWorld(true);
    const dZPos = lThumbDist.getWorldPosition(pTest).distanceTo(palmUnder);
    lThumbProx.rotation.z = -0.65;
    vrm.scene.updateMatrixWorld(true);
    const dZNeg = lThumbDist.getWorldPosition(pTest).distanceTo(palmUnder);
    signs.thumbPalmZSign = dZPos <= dZNeg ? 1 : -1;
    lThumbProx.rotation.set(0, 0, 0);
  } else {
    signs.thumbPalmYSign = -signs.armForwardSign;
    signs.thumbPalmZSign = signs.fingerCurlSign;
  }

  // --- Calibración de piernas, rodillas y tobillos (VRM 0.0 vs 1.0) ---
  const lUpLeg = humanoid.getNormalizedBoneNode("leftUpperLeg");
  const lLowLeg = humanoid.getNormalizedBoneNode("leftLowerLeg");
  const lFoot = humanoid.getNormalizedBoneNode("leftFoot");
  const lToes = humanoid.getNormalizedBoneNode("leftToes");

  if (lUpLeg && lLowLeg) {
    lUpLeg.rotation.set(0, 0, 0);
    lLowLeg.rotation.set(0, 0, 0);
    if (lFoot) lFoot.rotation.set(0, 0, 0);
    vrm.scene.updateMatrixWorld(true);
    lLowLeg.getWorldPosition(p0);

    lUpLeg.rotation.x = 0.6;
    vrm.scene.updateMatrixWorld(true);
    lLowLeg.getWorldPosition(pTest);
    signs.legForwardSign = pTest.z > p0.z ? 1 : -1;
    lUpLeg.rotation.set(0, 0, 0);

    // Calibrar eje Z lateral de apertura de pierna (afuera = +X para leftUpperLeg)
    vrm.scene.updateMatrixWorld(true);
    lLowLeg.getWorldPosition(p0);
    lUpLeg.rotation.z = 0.5;
    vrm.scene.updateMatrixWorld(true);
    lLowLeg.getWorldPosition(pTest);
    signs.legOutSign = pTest.x > p0.x ? 1 : -1;
    lUpLeg.rotation.set(0, 0, 0);

    if (lFoot) {
      vrm.scene.updateMatrixWorld(true);
      lFoot.getWorldPosition(p0);
      lLowLeg.rotation.x = 0.6;
      vrm.scene.updateMatrixWorld(true);
      lFoot.getWorldPosition(pTest);
      signs.kneeBendSign = pTest.z < p0.z ? 1 : -1;
      lLowLeg.rotation.set(0, 0, 0);

      if (lToes) {
        vrm.scene.updateMatrixWorld(true);
        lToes.getWorldPosition(p0);
        lFoot.rotation.x = 0.45;
        vrm.scene.updateMatrixWorld(true);
        lToes.getWorldPosition(pTest);
        signs.ankleToeUpSign = pTest.y > p0.y ? 1 : -1;
        lFoot.rotation.set(0, 0, 0);
      } else {
        signs.ankleToeUpSign = signs.legForwardSign;
      }
    }
  }

  // --- Calibración de inclinación frontal del torso ---
  const spine = humanoid.getNormalizedBoneNode("spine");
  const head = humanoid.getNormalizedBoneNode("head");
  if (spine && head) {
    spine.rotation.set(0, 0, 0);
    vrm.scene.updateMatrixWorld(true);
    head.getWorldPosition(p0);
    spine.rotation.x = 0.35;
    vrm.scene.updateMatrixWorld(true);
    head.getWorldPosition(pTest);
    signs.spineForwardSign = pTest.z > p0.z ? 1 : -1;
    spine.rotation.set(0, 0, 0);

    // Calibración de inclinación lateral (roll): +z inclina hacia hombro izquierdo (+X)
    spine.rotation.z = 0.35;
    vrm.scene.updateMatrixWorld(true);
    head.getWorldPosition(pTest);
    signs.spineRollSign = pTest.x > p0.x ? 1 : -1;
    spine.rotation.set(0, 0, 0);
  }

  vrm.scene.updateMatrixWorld(true);
  return signs;
}

/**
 * Configuraciones angulares para las 30 falanges manuales en VRMHumanoid
 */
export const HAND_POSE_PRESETS = {
  relaxed: {
    Thumb: [0.15, 0.10, 0.05],
    Index: [0.18, 0.22, 0.12],
    Middle: [0.26, 0.30, 0.18],
    Ring: [0.34, 0.38, 0.24],
    Little: [0.42, 0.45, 0.30],
  },
  peace: {
    Thumb: [0.80, 0.65, 0.40],
    Index: [0.0, 0.0, 0.0],
    Middle: [0.0, 0.0, 0.0],
    Ring: [1.35, 1.45, 1.10],
    Little: [1.40, 1.50, 1.10],
  },
  thumbs_up: {
    Thumb: [0.02, 0.02, 0.0],
    Index: [1.30, 1.42, 1.05],
    Middle: [1.34, 1.46, 1.08],
    Ring: [1.34, 1.46, 1.08],
    Little: [1.34, 1.46, 1.08],
  },
  point: {
    Thumb: [0.34, 0.24, 0.12],
    Index: [0.02, 0.02, 0.0],
    Middle: [1.12, 1.26, 0.90],
    Ring: [1.20, 1.32, 0.96],
    Little: [1.24, 1.36, 1.0],
  },
  rock_n_roll: {
    Thumb: [0.46, 0.42, 0.22],
    Index: [0.02, 0.02, 0.0],
    Middle: [1.34, 1.44, 1.06],
    Ring: [1.34, 1.44, 1.06],
    Little: [0.02, 0.02, 0.0],
  },
  hold_negi: {
    Thumb: [0.66, 0.72, 0.46],
    Index: [0.62, 0.82, 0.56],
    Middle: [0.74, 0.92, 0.64],
    Ring: [0.82, 0.98, 0.70],
    Little: [0.88, 1.02, 0.72],
  },
  fist: {
    Thumb: [0.82, 0.92, 0.68],
    Index: [1.38, 1.48, 1.12],
    Middle: [1.44, 1.52, 1.16],
    Ring: [1.46, 1.54, 1.16],
    Little: [1.48, 1.55, 1.18],
  },
  grab_cloth: {
    Thumb: [0.68, 0.76, 0.48],
    Index: [1.08, 1.28, 0.94],
    Middle: [1.16, 1.34, 1.00],
    Ring: [1.22, 1.38, 1.04],
    Little: [1.26, 1.42, 1.06],
  },
  cover_mouth: {
    Thumb: [0.22, 0.14, 0.08],
    Index: [0.12, 0.18, 0.12],
    Middle: [0.09, 0.15, 0.10],
    Ring: [0.18, 0.26, 0.16],
    Little: [0.28, 0.36, 0.22],
  },
  shy_point: {
    Thumb: [0.45, 0.40, 0.20],
    Index: [0.05, 0.05, 0.02],
    Middle: [1.05, 1.15, 0.80],
    Ring: [1.15, 1.20, 0.85],
    Little: [1.20, 1.25, 0.90],
  },
  hold_skirt: {
    Thumb: [0.30, 0.25, 0.15],
    Index: [0.45, 0.55, 0.35],
    Middle: [0.50, 0.60, 0.40],
    Ring: [0.55, 0.65, 0.45],
    Little: [0.60, 0.70, 0.45],
  },
  wave_open: {
    Thumb: [-0.10, 0.0, 0.0],
    Index: [0.04, 0.04, 0.02],
    Middle: [0.03, 0.03, 0.02],
    Ring: [0.05, 0.05, 0.02],
    Little: [0.08, 0.08, 0.04],
  },
  cat_paw: {
    Thumb: [0.45, 0.35, 0.20],
    Index: [0.85, 0.95, 0.70],
    Middle: [0.90, 1.00, 0.75],
    Ring: [0.85, 0.95, 0.70],
    Little: [0.75, 0.85, 0.65],
  },
};

/**
 * Diccionario maestro de morph targets anime (japonés, inglés y VRoid)
 */
export const ANIME_MORPH_GROUPS = {
  blush: ["照れ", "cheek", "blush", "tere", "Pink", "Red"],
  tehepero: ["てへぺろ", "てへぺろ２", "ぺろっ", "tongue", "f_tehepero", "Fcl_MTH_Fun"],
  winkRight: ["ウィンク右", "ウィンク２右", "wink_r", "Fcl_EYE_Joy_R", "Fcl_EYE_Close_R", "blinkRight"],
  winkLeft: ["ウィンク", "ウィンク２", "wink", "wink_l", "Fcl_EYE_Joy_L", "Fcl_EYE_Close_L", "blinkLeft"],
  jitome: ["じと目", "jitome", "stare", "disdain", "Fcl_EYE_Angry"],
  nikkori: ["にっこり", "にこり", "笑い", "smile_eyes", "Fcl_EYE_Joy"],
  smug: ["にやり", "にやり２", "smug", "smirk", "grin", "ｷﾘｯ"],
  catMouth: ["ω", "ω□", "cat_mouth", "nya"],
  fang: ["犬歯", "狼歯", "鯊魚齒", "fang", "Fcl_HA_Fung1", "Fcl_MTH_SkinFung"],
  heartEyes: ["はぁと", "heart", "heart_eyes", "Cute_Eyes_Toggle"],
  starEyes: ["星目", "star", "star_eyes"],
  shock: ["恐ろしい子！", "がーん", "瞳小", "びっくり", "shock", "scared", "Tiny_Eyes_Toggle", "Fcl_EYE_Highlight_Hide"],
  tears: ["涙", "tear", "tears", "cry"],
  pout: ["困る", "困る左", "pout", "f_pout", "Fcl_BRW_Sorrow"],
  anger: ["怒り", "怒り左", "anger", "angry_brow", "Fcl_BRW_Angry"],
};

/**
 * Articula las treinta articulaciones manuales de VRMHumanoid con respiración orgánica,
 * micro-desfase falángico independiente y acumulador persistente sin vibración ni reset.
 * @param {object|null} handSpring Resorte de muñeca usado para dar un pequeño
 *   seguimiento a los dedos al acelerar o frenar el brazo.
 */
export function applyHandPoseSmooth(humanoid, side, presetName, dt, state = null, breathWave = 0, speakingEnergy = 0, signs = null, handSpring = null) {
  if (!humanoid) return;
  const preset = HAND_POSE_PRESETS[presetName] || HAND_POSE_PRESETS.relaxed;
  const sideFlip = side === "left" ? 1 : -1;
  const zSign = sideFlip * (signs?.fingerCurlSign || 1);
  const thumbYSign = sideFlip * (signs?.thumbPalmYSign || 1);
  const thumbZSign = sideFlip * (signs?.thumbPalmZSign || 1);
  const wristSpeed = handSpring
    ? clamp(handSpring.vx * 0.42 + handSpring.vz * 0.24, -2.0, 2.0)
    : 0;

  const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"];

  fingers.forEach((finger, fIdx) => {
    const curls = preset[finger] || [0.2, 0.2, 0.1];
    const phalanges = finger === "Thumb"
      ? ["Metacarpal", "Proximal", "Distal"]
      : ["Proximal", "Intermediate", "Distal"];

    // Cascada orgánica por dedo (el meñique se retrasa respecto al índice) y respiración viva de la mano
    const fingerPhase = fIdx * 0.22;
    const isRelaxedType =
      presetName === "relaxed" ||
      presetName === "hold_skirt" ||
      presetName === "cover_mouth" ||
      presetName === "wave_open";
    const isGripType = ["grab_cloth", "fist", "hold_negi", "thumbs_up", "rock_n_roll"].includes(presetName);
    const breathCurlOffset = isRelaxedType
      ? (breathWave - 0.45) * (0.045 + fIdx * 0.014)
      : isGripType
      ? Math.max(0, breathWave - 0.3) * 0.035
      : 0;
    const speechJitter = (isRelaxedType && side === "right" && speakingEnergy > 0.06)
      ? Math.sin(fingerPhase * 2.4) * (speakingEnergy * 0.04)
      : 0;
    // Un pequeño follow-through de muñeca evita que la mano se lea como una
    // pieza rígida; se limita especialmente en poses de agarre.
    const whipKey = `${side}_finger_whip_${fIdx}`;
    const whipTarget = finger === "Thumb" ? 0 : wristSpeed * (isGripType ? 0.18 : 1);
    const whip = state
      ? damp(state[whipKey] ?? 0, whipTarget, 22 - fIdx * 2, dt)
      : whipTarget;
    if (state) state[whipKey] = whip;
    const whipCurl = finger === "Thumb" ? 0 : -whip * (0.018 + fIdx * 0.008);

    phalanges.forEach((phalanx, pIdx) => {
      let boneName = `${side}${finger}${phalanx}`;
      let node = humanoid.getNormalizedBoneNode(boneName);
      if (!node && finger === "Thumb" && phalanx === "Metacarpal") {
        node = humanoid.getNormalizedBoneNode(`${side}ThumbProximal`);
      }
      if (!node) return;

      const phalanxSpeed = pIdx === 0 ? 22 : pIdx === 1 ? 15.5 : 10.5;
      const targetCurl = Math.max(-0.08, curls[pIdx] + breathCurlOffset + speechJitter + whipCurl);

      if (state) {
        const curZ = state[`${boneName}_z`] ?? node.rotation.z;
        const curY = state[`${boneName}_y`] ?? node.rotation.y;
        const curX = state[`${boneName}_x`] ?? node.rotation.x;

        if (finger === "Thumb") {
          const thumbTight = presetName === "fist" ? 1.05 : presetName === "grab_cloth" ? 0.95 : 0.80;
          const nextY = damp(curY, targetCurl * thumbYSign * thumbTight, phalanxSpeed, dt);
          const nextZ = damp(curZ, targetCurl * thumbZSign * (presetName === "fist" ? 0.72 : 0.50), phalanxSpeed, dt);
          const nextX = damp(curX, 0, phalanxSpeed, dt);
          state[`${boneName}_y`] = nextY;
          state[`${boneName}_z`] = nextZ;
          state[`${boneName}_x`] = nextX;
          node.rotation.set(nextX, nextY, nextZ);
        } else {
          const targetZ = targetCurl * zSign;
          const spreadGain = presetName === "wave_open" || presetName === "cover_mouth" ? 1.8 : 1.0;
          const targetSpreadY =
            (finger === "Index" ? -0.06 : finger === "Middle" ? 0.02 : finger === "Ring" ? 0.04 : finger === "Little" ? 0.08 : 0) *
            spreadGain *
            sideFlip;
          const nextZ = damp(curZ, targetZ, phalanxSpeed, dt);
          const nextY = damp(curY, targetSpreadY, phalanxSpeed, dt);
          const nextX = damp(curX, 0, phalanxSpeed, dt);
          state[`${boneName}_z`] = nextZ;
          state[`${boneName}_y`] = nextY;
          state[`${boneName}_x`] = nextX;
          node.rotation.set(nextX, nextY, nextZ);
        }
      } else {
        const smoothing = 1 - Math.exp(-18 * dt);
        if (finger === "Thumb") {
          node.rotation.y += (targetCurl * thumbYSign * 0.80 - node.rotation.y) * smoothing;
          node.rotation.z += (targetCurl * thumbZSign * 0.50 - node.rotation.z) * smoothing;
          node.rotation.x += (0 - node.rotation.x) * smoothing;
        } else {
          node.rotation.z += (targetCurl * zSign - node.rotation.z) * smoothing;
          node.rotation.y += (0 - node.rotation.y) * smoothing;
          node.rotation.x += (0 - node.rotation.x) * smoothing;
        }
      }
    });
  });
}

/**
 * Inspector Dinámico de Modelos VRM, Calibración de Físicas y Colisiones Anatómicas Multi-Zona
 */
export class VrmInteractionAndPhysicsSystem {
  constructor(scene = null, camera = null) {
    this.scene = scene;
    this.camera = camera;
    this.vrm = null;

    this.capabilities = {
      hasSkirt: false,
      hasLongHair: false,
      hasAnimalEars: false,
      hasTail: false,
      hasCloth: false,
      skirtJoints: [],
      hairJoints: [],
      clothJoints: [],
      availableExpressions: new Set(),
      customBlushName: null,
    };

    this.anatomicalHitboxes = [];

    this.cursorColliderNode = new THREE.Object3D();
    this.cursorColliderNode.name = "InteractiveCursorCollider";
    if (this.scene) {
      this.scene.add(this.cursorColliderNode);
    }

    this.cursorColliderShape = new VRMSpringBoneColliderShapeSphere({
      radius: 0.0,
      offset: new THREE.Vector3(0, 0, 0),
    });
    this.cursorSpringCollider = new VRMSpringBoneCollider(this.cursorColliderShape);
    this.cursorColliderNode.add(this.cursorSpringCollider);
    this.cursorColliderGroup = { colliders: [this.cursorSpringCollider] };
    this.activeClothPull = null;
    this.runtimeScale = 1.0;
    this.modelHeightNorm = 1.0;
  }

  get worldScale() {
    return Math.max(0.25, (this.runtimeScale || 1.0) * (this.modelHeightNorm || 1.0));
  }

  setRuntimeScale(scale = 1.0) {
    this.runtimeScale = Math.max(0.25, Number(scale) || 1.0);
  }

  attachVrm(vrm, currentScale = 1.0) {
    this.cleanupHitboxes();
    this.vrm = vrm;
    this.setRuntimeScale(currentScale);
    if (!vrm) return;

    if (this.scene && !this.cursorColliderNode.parent) {
      this.scene.add(this.cursorColliderNode);
    }

    const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");
    if (hipsNode) {
      vrm.scene.updateMatrixWorld(true);
      const hp = new THREE.Vector3();
      hipsNode.getWorldPosition(hp);
      const localHipsY = hp.y / (vrm.scene.parent?.scale?.y || currentScale || 1.0);
      this.modelHeightNorm = clamp(localHipsY > 0.25 ? localHipsY / 0.90 : 1.0, 0.55, 2.2);
    } else {
      this.modelHeightNorm = 1.0;
    }

    this.inspectModelCapabilities(vrm);
    this.calibrateSpringBoneColliders(vrm);
    this.injectCursorColliderIntoSpringBones(vrm);
    this.buildAnatomicalHitboxes(vrm);
  }

  inspectModelCapabilities(vrm) {
    this.capabilities = {
      hasSkirt: false,
      hasLongHair: false,
      hasAnimalEars: false,
      hasTail: false,
      hasCloth: false,
      skirtJoints: [],
      hairJoints: [],
      clothJoints: [],
      availableExpressions: new Set(),
      customBlushName: null,
    };

    if (vrm.expressionManager) {
      const expressions = vrm.expressionManager.expressions || [];
      for (const expr of expressions) {
        const name = expr.expressionName;
        if (name) {
          this.capabilities.availableExpressions.add(name);
          if (/blush|cheek|tere|shy/i.test(name)) {
            this.capabilities.customBlushName = name;
          }
        }
      }
    }

    vrm.scene.updateMatrixWorld(true);
    const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");
    const headNode = vrm.humanoid?.getNormalizedBoneNode("head");
    const hipsPos = new THREE.Vector3();
    const headPos = new THREE.Vector3();
    if (hipsNode) hipsNode.getWorldPosition(hipsPos);
    if (headNode) headNode.getWorldPosition(headPos);

    const manager = vrm.springBoneManager;
    if (!manager || !manager.joints) return;

    const jointWorldPos = new THREE.Vector3();
    for (const joint of manager.joints) {
      const bone = joint.bone;
      if (!bone) continue;
      const name = (bone.name || "").toLowerCase();
      bone.getWorldPosition(jointWorldPos);

      const isSkirtLexical = /skirt|hem|dress|frill|apron|pleat|hakama|kilt|onepiece/i.test(name);
      const isPelvisRadial =
        hipsNode &&
        jointWorldPos.y <= hipsPos.y + 0.08 &&
        jointWorldPos.y >= hipsPos.y - 0.38 &&
        Math.hypot(jointWorldPos.x - hipsPos.x, jointWorldPos.z - hipsPos.z) > 0.05;

      if (isSkirtLexical || (isPelvisRadial && !/leg|thigh|knee|tail|hair/i.test(name))) {
        this.capabilities.hasSkirt = true;
        this.capabilities.skirtJoints.push(joint);
        continue;
      }

      if (/ear|kemono|neko|fox/i.test(name)) {
        this.capabilities.hasAnimalEars = true;
        this.capabilities.clothJoints.push(joint);
      } else if (/tail|shippo/i.test(name) && jointWorldPos.y < hipsPos.y + 0.15) {
        this.capabilities.hasTail = true;
        this.capabilities.clothJoints.push(joint);
      } else if (/hair|bang|twin|ponytail|side|ahoge|braid/i.test(name) || jointWorldPos.y > headPos.y - 0.25) {
        this.capabilities.hasLongHair = true;
        this.capabilities.hairJoints.push(joint);
      } else if (/ribbon|tie|bow|cape|cloak|sleeve|scarf|shawl|collar|cloth|wing|lace|jacket|coat/i.test(name)) {
        this.capabilities.hasCloth = true;
        this.capabilities.clothJoints.push(joint);
      }
    }
  }

  calibrateSpringBoneColliders(vrm) {
    const manager = vrm?.springBoneManager;
    if (!manager || !manager.colliders) return;

    // Los colisores dentro de vrm.scene ya heredan avatarRoot.scale automáticamente:
    // NO multiplicar por scaleFactor para evitar doble escalado.
    const LEG_BODY_FACTOR = 1.04;
    for (const collider of manager.colliders) {
      if (collider === this.cursorSpringCollider) continue;
      if (collider.shape && typeof collider.shape.radius === "number") {
        if (collider._originalRadius === undefined) {
          collider._originalRadius = collider.shape.radius;
        }
        const boneName = (collider.name || collider.parent?.name || "").toLowerCase();
        const factor = boneName.includes("head") || boneName.includes("face") ? 0.95 : LEG_BODY_FACTOR;
        collider.shape.radius = collider._originalRadius * factor;
      }
    }
  }

  injectCursorColliderIntoSpringBones(vrm) {
    const manager = vrm?.springBoneManager;
    if (!manager) return;

    this.cursorColliderGroup.name = "InteractiveCursorColliderGroup";
    this.cursorColliderGroup.colliders = [this.cursorSpringCollider];

    const interactiveJoints = [
      ...this.capabilities.skirtJoints,
      ...this.capabilities.hairJoints,
      ...(this.capabilities.clothJoints || []),
    ];

    // Recolectar los colliderGroups de cuerpo/piernas existentes en falda para heredarlos
    // a prendas que vengan con 0 colisores (ej. CoatSkirt en Miku) y sintetizar si faltan (ej. HatsuneMikuNT).
    const bodySkirtColliders = [];
    for (const j of this.capabilities.skirtJoints) {
      for (const cg of (j.colliderGroups || [])) {
        if (cg && cg !== this.cursorColliderGroup && !bodySkirtColliders.includes(cg)) {
          bodySkirtColliders.push(cg);
        }
      }
    }

    if (this.capabilities.skirtJoints.length > 0 && bodySkirtColliders.length < 2 && vrm?.humanoid) {
      const synthColliders = [];
      const addSynthSphere = (boneName, radius, offset) => {
        const b = vrm.humanoid.getNormalizedBoneNode(boneName) || vrm.humanoid.getRawBoneNode?.(boneName);
        if (!b) return;
        const c = new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeSphere({ radius, offset }));
        b.add(c);
        synthColliders.push(c);
      };
      const legR = 0.082 * (this.modelHeightNorm || 1.0);
      addSynthSphere("hips", legR * 1.35, new THREE.Vector3(0, -0.04, 0));
      addSynthSphere("leftUpperLeg", legR, new THREE.Vector3(0, -0.10, 0));
      addSynthSphere("leftUpperLeg", legR * 0.9, new THREE.Vector3(0, -0.24, 0));
      addSynthSphere("rightUpperLeg", legR, new THREE.Vector3(0, -0.10, 0));
      addSynthSphere("rightUpperLeg", legR * 0.9, new THREE.Vector3(0, -0.24, 0));
      if (synthColliders.length > 0) {
        bodySkirtColliders.push({ name: "AutoSynthSkirtBodyColliders", colliders: synthColliders });
      }
    }

    const allTargets = interactiveJoints.length > 0 ? interactiveJoints : Array.from(manager.joints || []);
    for (const joint of allTargets) {
      if (!Array.isArray(joint.colliderGroups)) {
        joint.colliderGroups = [];
      }
      if (
        (this.capabilities.skirtJoints.includes(joint) || (this.capabilities.clothJoints || []).includes(joint)) &&
        joint.colliderGroups.filter((g) => g !== this.cursorColliderGroup).length === 0 &&
        bodySkirtColliders.length > 0
      ) {
        joint.colliderGroups = [...joint.colliderGroups, ...bodySkirtColliders];
      }
      if (!joint.colliderGroups.includes(this.cursorColliderGroup)) {
        joint.colliderGroups = [...joint.colliderGroups, this.cursorColliderGroup];
      }
    }

    if ("_isSortedJointsDirty" in manager) {
      manager._isSortedJointsDirty = true;
    }
  }

  buildAnatomicalHitboxes(vrm) {
    const h = vrm?.humanoid;
    if (!h) return;

    const mat = new THREE.MeshBasicMaterial({ visible: false });
    const addZone = (boneOrName, geometry, offset, zoneType) => {
      const bone =
        typeof boneOrName === "string"
          ? (h.getNormalizedBoneNode(boneOrName) || h.getRawBoneNode?.(boneOrName))
          : boneOrName;
      if (!bone) return null;
      const mesh = new THREE.Mesh(geometry, mat);
      if (offset) mesh.position.copy(offset);
      mesh.userData = { type: zoneType, boneName: typeof boneOrName === "string" ? boneOrName : bone.name };
      bone.add(mesh);
      this.anatomicalHitboxes.push(mesh);
      return bone;
    };

    const addLimbSegment = (fromBoneName, toBoneName, radius, zoneType, skipRoot = false) => {
      const bFrom = h.getNormalizedBoneNode(fromBoneName) || h.getRawBoneNode?.(fromBoneName);
      const bTo = h.getNormalizedBoneNode(toBoneName) || h.getRawBoneNode?.(toBoneName);
      if (!bFrom) return;
      if (!skipRoot) {
        addZone(bFrom, new THREE.SphereGeometry(radius, 8, 8), new THREE.Vector3(0, 0, 0), zoneType);
      }
      if (bTo) {
        const pTo = new THREE.Vector3();
        bTo.getWorldPosition(pTo);
        bFrom.worldToLocal(pTo);
        addZone(bFrom, new THREE.SphereGeometry(radius, 8, 8), pTo.multiplyScalar(skipRoot ? 0.64 : 0.55), zoneType);
      }
    };

    // Cabeza, rostro, pecho, cintura y cadera/falda
    addZone("head", new THREE.SphereGeometry(0.13, 12, 12), new THREE.Vector3(0, 0.12, 0.0), "head");
    addZone("head", new THREE.SphereGeometry(0.10, 12, 12), new THREE.Vector3(0, 0.02, 0.06), "face");
    addZone("chest", new THREE.CapsuleGeometry(0.11, 0.10, 4, 8), new THREE.Vector3(0, 0.04, 0.03), "chest");
    addZone("spine", new THREE.SphereGeometry(0.115, 12, 12), new THREE.Vector3(0, 0.03, 0.04), "belly");

    // Hitbox de falda adaptativa según envolvente real de skirtJoints si existen
    let skirtTopR = 0.14;
    let skirtBotR = 0.22;
    let skirtH = 0.24;
    let skirtOffsetY = -0.06;
    const hipsBone = h.getNormalizedBoneNode("hips") || h.getRawBoneNode?.("hips");
    if (hipsBone && this.capabilities.skirtJoints.length > 0) {
      vrm.scene.updateMatrixWorld(true);
      let minY = Infinity, maxY = -Infinity, maxR = 0.14;
      const lp = new THREE.Vector3();
      for (const sj of this.capabilities.skirtJoints) {
        if (!sj?.bone) continue;
        sj.bone.getWorldPosition(lp);
        hipsBone.worldToLocal(lp);
        minY = Math.min(minY, lp.y);
        maxY = Math.max(maxY, lp.y);
        maxR = Math.max(maxR, Math.hypot(lp.x, lp.z));
      }
      if (Number.isFinite(minY) && Number.isFinite(maxY)) {
        skirtH = clamp((maxY - minY) + 0.12, 0.20, 0.42);
        skirtOffsetY = clamp((minY + maxY) * 0.5, -0.22, -0.02);
        skirtTopR = clamp(maxR * 0.78, 0.13, 0.22);
        skirtBotR = clamp(maxR * 1.15, 0.18, 0.30);
      }
    }
    addZone("hips", new THREE.CylinderGeometry(skirtTopR, skirtBotR, skirtH, 16), new THREE.Vector3(0, skirtOffsetY, 0.0), "skirt");

    // Extremidades completas para agarre e interacción tipo Doll 3D (muslo superior excluye raíz para no tapar la falda)
    addLimbSegment("leftUpperArm", "leftLowerArm", 0.060, "arm_left", false);
    addLimbSegment("leftLowerArm", "leftHand", 0.055, "arm_left", false);
    addZone("leftHand", new THREE.SphereGeometry(0.068, 10, 10), new THREE.Vector3(0, 0, 0), "hand_left");

    addLimbSegment("rightUpperArm", "rightLowerArm", 0.060, "arm_right", false);
    addLimbSegment("rightLowerArm", "rightHand", 0.055, "arm_right", false);
    addZone("rightHand", new THREE.SphereGeometry(0.068, 10, 10), new THREE.Vector3(0, 0, 0), "hand_right");

    addLimbSegment("leftUpperLeg", "leftLowerLeg", 0.072, "leg_left", true);
    addLimbSegment("leftLowerLeg", "leftFoot", 0.064, "leg_left", false);
    addZone("leftFoot", new THREE.SphereGeometry(0.072, 10, 10), new THREE.Vector3(0, -0.02, 0.04), "foot_left");

    addLimbSegment("rightUpperLeg", "rightLowerLeg", 0.072, "leg_right", true);
    addLimbSegment("rightLowerLeg", "rightFoot", 0.064, "leg_right", false);
    addZone("rightFoot", new THREE.SphereGeometry(0.072, 10, 10), new THREE.Vector3(0, -0.02, 0.04), "foot_right");

    // Ropa dinámica (falda/cintas/capas) y coletas/cabello largo usando joints reales SpringBone
    const addJointCluster = (joints, zoneType, radius, maxNodes = 14) => {
      if (!joints || joints.length === 0) return;
      const step = Math.max(1, Math.floor(joints.length / maxNodes));
      for (let i = 0; i < joints.length; i += step) {
        const bone = joints[i]?.bone;
        if (bone) {
          addZone(bone, new THREE.SphereGeometry(radius, 8, 8), new THREE.Vector3(0, 0, 0), zoneType);
        }
      }
    };
    addJointCluster(this.capabilities.skirtJoints, "skirt", 0.075, 16);
    addJointCluster(this.capabilities.hairJoints, "hair", 0.068, 16);
    addJointCluster(this.capabilities.clothJoints, "cloth", 0.065, 12);
  }

  updateCursorPhysics(worldPoint, activeZone, trustLevel = 50, isDraggingUp = false, isClothDrag = false) {
    if (!worldPoint || !activeZone) {
      this.cursorColliderShape.radius = 0.0;
      this.cursorColliderNode.updateMatrixWorld(true);
      this.cursorSpringCollider.updateWorldMatrix(true, false);
      return { reaction: "none" };
    }

    const ws = this.worldScale;
    this.cursorColliderNode.position.copy(worldPoint);
    this.cursorColliderNode.updateMatrixWorld(true);
    this.cursorSpringCollider.updateWorldMatrix(true, false);

    if (activeZone === "head") {
      this.cursorColliderShape.radius = (isClothDrag ? 0.10 : 0.075) * ws;
      return { reaction: "head_physics" };
    }

    if (activeZone === "hair") {
      this.cursorColliderShape.radius = (isClothDrag ? 0.11 : 0.075) * ws;
      return { reaction: isClothDrag ? "hair_pull" : "hair_brush" };
    }

    if (activeZone === "cloth") {
      this.cursorColliderShape.radius = (isClothDrag ? 0.105 : 0.070) * ws;
      return { reaction: isClothDrag ? "cloth_pull" : "cloth_brush" };
    }

    if (activeZone === "face") {
      this.cursorColliderShape.radius = 0.045 * ws;
      return { reaction: "face_caress" };
    }

    if (activeZone === "belly") {
      this.cursorColliderShape.radius = 0.055 * ws;
      return { reaction: trustLevel < 30 ? "belly_defend" : "belly_tickles" };
    }

    if (activeZone === "skirt" && (this.capabilities.hasSkirt || this.capabilities.skirtJoints.length > 0)) {
      if (isClothDrag || isDraggingUp) {
        if (isDraggingUp && trustLevel < 40) {
          this.cursorColliderShape.radius = 0.0;
          return { reaction: "skirt_rejected_angry" };
        } else if (isDraggingUp && trustLevel < 75) {
          this.cursorColliderShape.radius = 0.056 * ws;
          return { reaction: "skirt_shy_allow" };
        } else {
          this.cursorColliderShape.radius = 0.082 * ws;
          return { reaction: isDraggingUp ? "skirt_full_allow" : "skirt_brush" };
        }
      }
      this.cursorColliderShape.radius = 0.052 * ws;
      return { reaction: "skirt_brush" };
    }

    if (activeZone === "hand_left" || activeZone === "hand_right") {
      this.cursorColliderShape.radius = 0.045 * ws;
      return { reaction: "hand_touch" };
    }

    this.cursorColliderShape.radius = 0.0;
    return { reaction: "none" };
  }

  startClothPull(zone, hitWorldPoint, vrm) {
    this.endClothPull();
    const manager = vrm?.springBoneManager;
    if (!manager || !hitWorldPoint) return false;

    let pool = [];
    if (zone === "skirt" && this.capabilities.skirtJoints.length > 0) {
      pool = this.capabilities.skirtJoints;
    } else if (zone === "hair" && this.capabilities.hairJoints.length > 0) {
      pool = this.capabilities.hairJoints;
    } else if (zone === "cloth" && this.capabilities.clothJoints.length > 0) {
      pool = this.capabilities.clothJoints;
    } else {
      pool = Array.from(manager.joints || []);
    }
    if (pool.length === 0) return false;

    const ws = this.worldScale;
    const p = new THREE.Vector3();
    const ranked = pool
      .filter((j) => j && j.bone && j.settings)
      .map((joint) => {
        joint.bone.getWorldPosition(p);
        return { joint, dist: p.distanceTo(hitWorldPoint) / ws };
      })
      .sort((a, b) => a.dist - b.dist);

    if (ranked.length === 0) return false;
    const maxCluster = zone === "skirt" ? 3 : 4;
    const grabbed = ranked.slice(0, maxCluster).map(({ joint }) => ({
      joint,
      origGravityDir: joint.settings.gravityDir ? joint.settings.gravityDir.clone() : new THREE.Vector3(0, -1, 0),
      origGravityPower: typeof joint.settings.gravityPower === "number" ? joint.settings.gravityPower : 0.2,
      origStiffness: typeof joint.settings.stiffness === "number" ? joint.settings.stiffness : 0.6,
    }));

    this.activeClothPull = {
      zone,
      startPoint: hitWorldPoint.clone(),
      currentPoint: hitWorldPoint.clone(),
      grabbed,
    };
    return true;
  }

  updateClothPull(worldPoint, options = {}) {
    if (!this.activeClothPull || !worldPoint) return;
    this.activeClothPull.currentPoint.copy(worldPoint);
    const delta = new THREE.Vector3().subVectors(worldPoint, this.activeClothPull.startPoint);
    const len = delta.length() / this.worldScale;
    if (len < 0.004) return;

    const dir = delta.clone().normalize();
    const isSkirt = this.activeClothPull.zone === "skirt";
    const resistUp = Boolean(options.resistUp);
    if (isSkirt) {
      const maxUp = resistUp ? 0.14 : 0.72;
      dir.y = clamp(dir.y, -0.75, maxUp);
      if (!resistUp) dir.normalize();
    }
    const strength = isSkirt
      ? (resistUp ? Math.min(0.45, 0.18 + len * 1.6) : Math.min(1.15, 0.35 + len * 4.0))
      : Math.min(1.85, 0.55 + len * 6.5);
    for (const item of this.activeClothPull.grabbed) {
      const s = item.joint.settings;
      if (!s) continue;
      if (!s.gravityDir) s.gravityDir = new THREE.Vector3();
      s.gravityDir.copy(dir);
      s.gravityPower = strength;
      s.stiffness = isSkirt
        ? (resistUp ? Math.max(0.55, item.origStiffness * 0.88) : Math.max(0.28, item.origStiffness * 0.55))
        : Math.max(0.14, item.origStiffness * 0.38);
    }
  }

  endClothPull() {
    if (!this.activeClothPull) return;
    for (const item of this.activeClothPull.grabbed) {
      const s = item.joint.settings;
      if (!s) continue;
      if (s.gravityDir) s.gravityDir.copy(item.origGravityDir);
      s.gravityPower = item.origGravityPower;
      s.stiffness = item.origStiffness;
    }
    this.activeClothPull = null;
  }

  applySelfClothClutch(vrm, handLWorld, handRWorld, strength = 1.0) {
    const skirtPool = this.capabilities.skirtJoints;
    if (!skirtPool || skirtPool.length === 0 || strength <= 0.02) {
      this.endSelfClothClutch();
      return;
    }
    if (!this._selfClutchMap) this._selfClutchMap = new Map();

    const userGrabbed = new Set((this.activeClothPull?.grabbed || []).map((g) => g.joint));
    const p = new THREE.Vector3();
    const wantJoints = new Set();

    for (const handPos of [handLWorld, handRWorld]) {
      if (!handPos) continue;
      const sorted = skirtPool
        .filter((j) => j && j.bone && j.settings && !userGrabbed.has(j))
        .map((joint) => {
          joint.bone.getWorldPosition(p);
          return { joint, dist: p.distanceToSquared(handPos) };
        })
        .sort((a, b) => a.dist - b.dist);
      for (const item of sorted.slice(0, 2)) {
        wantJoints.add(item.joint);
      }
    }

    // Restaurar los nodos que ya no sujeta
    for (const [joint, orig] of this._selfClutchMap.entries()) {
      if (!wantJoints.has(joint)) {
        const s = joint.settings;
        if (s) {
          if (s.gravityDir) s.gravityDir.copy(orig.gravityDir);
          s.gravityPower = orig.gravityPower;
          s.stiffness = orig.stiffness;
        }
        this._selfClutchMap.delete(joint);
      }
    }

    // Aplicar sujeción/fruncido real hacia abajo y ligeramente adentro sobre la falda agarrada
    const downIn = new THREE.Vector3(0, -0.92, -0.35).normalize();
    for (const joint of wantJoints) {
      const s = joint.settings;
      if (!s) continue;
      if (!this._selfClutchMap.has(joint)) {
        this._selfClutchMap.set(joint, {
          gravityDir: s.gravityDir ? s.gravityDir.clone() : new THREE.Vector3(0, -1, 0),
          gravityPower: typeof s.gravityPower === "number" ? s.gravityPower : 0.2,
          stiffness: typeof s.stiffness === "number" ? s.stiffness : 0.6,
        });
      }
      if (!s.gravityDir) s.gravityDir = new THREE.Vector3();
      s.gravityDir.copy(downIn);
      s.gravityPower = Math.max(0.28, 0.72 * strength);
      s.stiffness = Math.min(0.95, (this._selfClutchMap.get(joint).stiffness || 0.6) * 1.15);
    }
  }

  endSelfClothClutch() {
    if (!this._selfClutchMap || this._selfClutchMap.size === 0) return;
    for (const [joint, orig] of this._selfClutchMap.entries()) {
      const s = joint.settings;
      if (!s) continue;
      if (s.gravityDir) s.gravityDir.copy(orig.gravityDir);
      s.gravityPower = orig.gravityPower;
      s.stiffness = orig.stiffness;
    }
    this._selfClutchMap.clear();
  }

  cleanupHitboxes() {
    this.endClothPull();
    this.endSelfClothClutch();
    for (const mesh of this.anatomicalHitboxes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry?.dispose();
    }
    this.anatomicalHitboxes = [];
  }
}

/**
 * Motor Cronológico Horario y Calendario Festivo (ChronoFestiveManager)
 */
export class ChronoFestiveManager {
  constructor() {
    this.isNight = false;
    this.isChristmas = false;
    this.isHalloween = false;
    this.isValentine = false;
    this.check(new Date());
  }

  check(date = new Date()) {
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const timeDecimal = hours + minutes / 60;
    this.isNight = timeDecimal >= 0.5 && timeDecimal < 6.0;

    const month = date.getMonth();
    const day = date.getDate();

    this.isChristmas = month === 11 && day >= 15;
    this.isHalloween = (month === 9 && day >= 28) || (month === 10 && day <= 2);
    this.isValentine = month === 1 && day === 14;
  }

  getLightingModifiers() {
    return {
      keyLightIntensity: this.isNight ? 0.85 : 1.1,
      speedFactor: this.isNight ? 0.75 : 1.0,
      rimLightColor: this.isChristmas
        ? 0xff4455
        : this.isHalloween
        ? 0xa855f7
        : this.isValentine
        ? 0xf43f5e
        : 0x38bdf8,
    };
  }
}

/**
 * Planificador Autónomo de Comportamientos en Reposo (IdleBehaviorScheduler)
 */
export class IdleBehaviorScheduler {
  constructor() {
    this.timer = 0;
    this.nextEventAt = 18.0 + Math.random() * 14.0;
    this.activeEvent = null;
    this.behaviors = [
      "idle_stretch",
      "idle_look_around",
      "idle_check_nails",
      "idle_hum_dance",
      "idle_sleepy_nod",
    ];
  }

  update(dt, isIdle, isPointerActive, isNight = false) {
    if (!isIdle || isPointerActive) {
      if (this.activeEvent) {
        this.activeEvent = null;
      }
      this.timer = 0;
      return null;
    }

    if (this.activeEvent) {
      this.activeEvent.elapsed += dt;
      if (this.activeEvent.elapsed >= this.activeEvent.duration) {
        this.activeEvent = null;
        this.timer = 0;
        this.nextEventAt = 18.0 + Math.random() * 14.0;
        return null;
      }
      return this.activeEvent;
    }

    this.timer += dt;
    if (this.timer >= this.nextEventAt) {
      this.timer = 0;
      this.nextEventAt = 20.0 + Math.random() * 15.0;

      let picked = null;
      if (isNight && Math.random() < 0.65) {
        picked = Math.random() < 0.6 ? "idle_sleepy_nod" : "idle_stretch";
      } else {
        picked = this.behaviors[Math.floor(Math.random() * this.behaviors.length)];
      }

      this.activeEvent = {
        name: picked,
        duration: 4.5,
        elapsed: 0,
      };
      return this.activeEvent;
    }

    return null;
  }
}

export class VrmPoseAnimator {
  constructor() {
    this.signs = {
      armDownSign: 1,
      armForwardSign: -1,
      armRaiseXSign: 1,
      legForwardSign: -1,
      kneeBendSign: 1,
      ankleToeUpSign: -1,
      legOutSign: -1,
      spineForwardSign: 1,
      spineRollSign: 1,
    };
    this.springs = {};
    this.actionTransitionTimer = 0;

    this.hipsXSpring = new SpringVal(96, 0.78);
    this.hipsYSpring = new SpringVal(108, 0.78);
    this.hipsZSpring = new SpringVal(96, 0.78);
    // Paso fijo de simulación (120 Hz): inercia y rebote idénticos a
    // cualquier tasa de refresco.
    this.physAccumulator = new FixedStepAccumulator(1 / 120, 8);
    // Cabeceo de escucha: resorte que se "empuja" con cada pico de la voz
    // del usuario y se asienta solo.
    this.nodSpring = new SpringVal(150, 0.32);
    this.listenNod = 0;
    this.baseHipsPos = { x: 0, y: 0, z: 0 };

    this.expr = {};
    this.cachedExpressionNames = {};
    this.faceCaps = {};
    this.modelFacePresets = new Map();
    this.face = new FaceController({ capabilities: {}, rng: sessionRng });
    this.cloth = new ClothTuner({ rng: sessionRng });
    this.life = new LifeDirector({ rng: sessionRng });
    this.audioFrame = { env: 0, peak: 0, onset: false };
    this.activeWinkRequest = null;

    this.doll = new DollLimbController();
    this.armIK = new ArmIKSolver();
    this.physicsSystem = new VrmInteractionAndPhysicsSystem();
    this.idleScheduler = new IdleBehaviorScheduler();
    this.chronoManager = new ChronoFestiveManager();

    this.isDragging = false;
    this.dragVel = { x: 0, y: 0 };

    // Rotación 3D del usuario (Girar 360° con clic derecho)
    this.userRotationY = 0;

    // Física de caída y amortiguación de aterrizaje al soltar
    this.landingFlexTimer = 0;
    this.landingFlexAmount = 0;

    // Micro-movilidad autónoma en el espacio (Deambulación y pasos en reposo)
    this.roamMaxX = 0.14;
    this.roamTargetX = 0;
    this.roamStartX = 0;
    this.roamCurrentX = 0;
    this.roamTimer = 0;
    this.nextRoamAt = 16.0 + Math.random() * 14.0;
    this.isRoamMoving = false;
    this.roamProgress = 0;
    this.roamDuration = 2.8;
    this.roamTotalSteps = 2;
    this.roamFacingAngle = 0;
    this.headpatTimer = 0;
    this.dizzyTimer = 0;
    this.fallTimer = 0;
    this.fallDuration = 2.45;
    this.fallSide = 1;
    this.zoneReaction = null;
    this.zoneReactionTimer = 0;
    this.specialAnimTimer = 0;
    this.isAnimationClipPlaying = false;
    this.currentSpecialAnim = null;
    this.hitboxes = [];

    this.currentVrm = null;
    this.blushMeshes = [];
    this.blushMat = null;
    this.fingerState = {};

    const allBones = [
      "hips", "spine", "chest", "neck", "head",
      "leftShoulder", "rightShoulder",
      "leftUpperArm", "leftLowerArm", "leftHand",
      "rightUpperArm", "rightLowerArm", "rightHand",
      "leftUpperLeg", "rightUpperLeg", "leftLowerLeg", "rightLowerLeg",
      "leftFoot", "rightFoot",
    ];
    this.boneTargetsCache = {};
    for (const b of allBones) {
      this.boneTargetsCache[b] = { x: 0, y: 0, z: 0 };
    }
    this._boneTargets = this.boneTargetsCache;

    this._exprTargets = {
      happy: 0,
      sad: 0,
      angry: 0,
      relaxed: 0,
      surprised: 0,
      blush: 0,
    };
    this.stanceTransitionTimer = 0;

    this.appearTimer = 0;
    this.disappearTimer = 0;
    this.tapTimer = 0;

    this.blinkClock = 0;
    this.nextBlinkAt = 2.8;
    this.isDoubleBlink = false;

    this.idleCycleTimer = 0;
    this.currentIdleStance = 0;
    this.nextIdleStanceAt = 8.5;

    this.microGestureTimer = 0;
    this.nextMicroGestureAt = 9.0 + Math.random() * 6.0;
    this.activeMicroGesture = null;
    this.currentBlinkVal = 0;
    this.breathWave = 0;
    this.headVelocity = { x: 0, y: 0, z: 0 };
    this.prevHeadRot = { x: 0, y: 0, z: 0 };
    this.gazeFixation = { targetX: 0, targetY: 0, curX: 0, curY: 0, timer: 0, nextFixationAt: 2.2 };
    this.saccadeTimer = 0;
    this.nextSaccadeAt = 1.2;
    this.saccadeOffset = { x: 0, y: 0 };
    this.eyeLeadOffset = { x: 0, y: 0 };
    this.curiousGlanceTimer = 0;
    this.nextCuriousGlanceAt = 8.0 + Math.random() * 6.0;
    this.curiousGlanceActive = false;
    this.curiousGlanceProgress = 0;

    this.lookAtTarget = new THREE.Object3D();
    this.lookAtTarget.position.set(0, 1.35, 2.0);
    this.headWorldY = 1.35;
    this.pointerLook = { x: 0, y: 0, active: false };

    this.lastState = "idle";
    this.stateElapsed = 0;
    this._actEntryTargets = null;
    this.proportions = {
      hipsY: 0.90,
      armLen: 0.43,
      legLen: 0.86,
      hipsScale: 1.0,
      armReachScale: 1.0,
      armClearance: 0.0,
    };
  }

  setDragInertia(active, vx = 0, vy = 0) {
    this.isDragging = Boolean(active);
    this.dragVel.x = vx;
    this.dragVel.y = vy;
  }

  triggerHeadpat() {
    this.headpatTimer = 1.65;
  }

  triggerDizzy(duration = 3.5) {
    this.dizzyTimer = duration;
  }

  triggerDropLanding(impact = 1.0) {
    const k = THREE.MathUtils.clamp(impact || 1.0, 0.4, 2.0);
    this.landingFlexTimer = 0.45 * k;
    this.landingFlexAmount = 0.052 * k;
  }

  setRoamBounds(maxX) {
    const clamped = Math.max(0, Math.min(0.22, Number(maxX) || 0));
    this.roamMaxX = clamped;
    this.roamTargetX = THREE.MathUtils.clamp(this.roamTargetX, -clamped, clamped);
    if (clamped <= 0.01) {
      this.isRoamMoving = false;
      this.roamTargetX = 0;
      this.roamStartX = 0;
      this.roamCurrentX = 0;
      this.roamFacingAngle = 0;
    }
  }

  triggerManualWalk() {
    if (this.roamMaxX <= 0.01) return;
    this.isRoamMoving = true;
    this.roamProgress = 0;
    this.roamStartX = this.roamCurrentX;
    const minMove = Math.min(0.11, this.roamMaxX * 0.85);
    let targetX = (Math.random() * 2 - 1) * this.roamMaxX;
    if (Math.abs(targetX - this.roamStartX) < minMove) {
      const dir = this.roamStartX >= 0 ? -1 : 1;
      targetX = this.roamStartX + dir * (minMove + Math.random() * 0.05);
    }
    this.roamTargetX = THREE.MathUtils.clamp(targetX, -this.roamMaxX, this.roamMaxX);
    const dist = Math.abs(this.roamTargetX - this.roamStartX);
    const stepDist = 0.075;
    const steps = Math.max(2, Math.round(dist / stepDist));
    this.roamTotalSteps = steps;
    this.roamDuration = steps * 0.48;
  }

  triggerSpecialAnim(name, duration = 3.5) {
    this.currentSpecialAnim = name;
    this.specialAnimTimer = duration;
    this.actionTransitionTimer = 0.42;
  }

  syncSpringsFromPose(vrm) {
    if (!vrm?.humanoid) return;
    for (const [boneName, spring] of Object.entries(this.springs)) {
      const node = vrm.humanoid.getNormalizedBoneNode(boneName);
      if (node && spring) {
        spring.reset(node.rotation.x, node.rotation.y, node.rotation.z);
      }
    }
    this.actionTransitionTimer = 0.42;
  }

  setRuntimeScale(scale = 1.0) {
    this.physicsSystem?.setRuntimeScale(scale);
  }

  calibrateSpringBoneColliders(scaleFactor = 1.0) {
    this.setRuntimeScale(scaleFactor);
    if (this.currentVrm) {
      this.physicsSystem.calibrateSpringBoneColliders(this.currentVrm);
    }
  }

  updateCursorPhysics(worldPoint, activeZone, trustLevel = 50, isDraggingUp = false, isClothDrag = false) {
    const res = this.physicsSystem.updateCursorPhysics(worldPoint, activeZone, trustLevel, isDraggingUp, isClothDrag);
    if (isClothDrag && worldPoint) {
      const resistUp = res?.reaction === "skirt_shy_allow" || res?.reaction === "skirt_rejected_angry";
      this.physicsSystem.updateClothPull(worldPoint, { resistUp });
    }
    if (res && res.reaction && res.reaction !== "none") {
      // Solo activar postura/expresión 3D cuando hay arrastre real o estímulo claro (evita parpadeos/sobreposiciones por simple hover)
      if (isClothDrag || isDraggingUp) {
        if (res.reaction === "skirt_rejected_angry" || res.reaction === "skirt_shy_allow" || res.reaction === "skirt_full_allow") {
          this.triggerZoneReaction(res.reaction, 2.0);
        } else if (res.reaction === "hair_pull" || res.reaction === "cloth_pull" || res.reaction === "skirt_brush") {
          this.triggerZoneReaction(res.reaction, 1.1);
        }
      } else if (res.reaction === "belly_defend" || res.reaction === "belly_tickles") {
        this.triggerZoneReaction(res.reaction, 1.3);
      } else if (res.reaction === "face_caress" || res.reaction === "hand_touch") {
        this.triggerZoneReaction(res.reaction, 0.75);
      }
    }
    return res;
  }

  startClothDrag(zone, hitWorldPoint) {
    if (!this.currentVrm) return false;
    return this.physicsSystem.startClothPull(zone, hitWorldPoint, this.currentVrm);
  }

  endClothDrag() {
    this.physicsSystem.endClothPull();
  }

  triggerZoneReaction(reaction, duration = 1.4) {
    this.zoneReaction = reaction;
    this.zoneReactionTimer = Math.max(this.zoneReactionTimer, duration);
  }

  triggerBothLegsFall() {
    if (this.fallTimer > 0) return;
    if (this.doll) this.doll.clearLegs();
    this.isRoamMoving = false;
    this.roamFacingAngle = 0;
    this.fallDuration = 2.45;
    this.fallTimer = this.fallDuration;
    this.fallSide = Math.random() < 0.5 ? 1 : -1;
  }

  startLimbDrag(zone, hitWorldPoint, camera) {
    if (!this.currentVrm) return false;
    if (this.fallTimer > 0 && (zone.startsWith("leg") || zone.startsWith("foot"))) {
      return false;
    }
    return this.doll.startDrag(zone, hitWorldPoint, this.currentVrm, camera);
  }

  updateLimbDrag(ndcX, ndcY, camera) {
    if (!this.currentVrm) return;
    const ws = this.worldScale || 1.0;
    this.doll.updateDrag(ndcX, ndcY, camera, this.currentVrm, this.signs, {
      armLenWorld: (this.proportions?.armLen || 0.43) * ws,
      legLenWorld: (this.proportions?.legLen || 0.86) * ws,
    });
  }

  endLimbDrag() {
    this.doll.endDrag();
  }

  setKeepDollPose(keep) {
    this.doll.setKeepPose(keep);
  }

  clearDollPose() {
    this.doll.clearAll();
    this.actionTransitionTimer = 0.42;
  }

  get capabilities() {
    return this.physicsSystem.capabilities;
  }

  createBlushPlanes(headNode) {
    this.cleanupBlushPlanes();
    if (!headNode || typeof document === "undefined") return;

    try {
      const cvs = document.createElement("canvas");
      cvs.width = 64;
      cvs.height = 64;
      const ctx = cvs.getContext("2d");
      const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
      grad.addColorStop(0, "rgba(255, 105, 180, 0.90)");
      grad.addColorStop(0.5, "rgba(255, 140, 190, 0.42)");
      grad.addColorStop(1, "rgba(255, 160, 200, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);

      const texture = new THREE.CanvasTexture(cvs);
      const blushMat = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      // Calibración dinámica respecto al hueso del ojo (incluyendo sentido +Z/-Z en VRM 0.0 vs 1.0)
      let cheekY = 0.025;
      let cheekX = 0.062;
      let cheekZ = (this.signs?.spineForwardSign ?? 1) < 0 ? -0.088 : 0.088;
      let faceForwardZ = cheekZ >= 0 ? 1 : -1;
      const lEye = this.currentVrm?.humanoid?.getNormalizedBoneNode("leftEye");
      if (lEye) {
        headNode.updateMatrixWorld(true);
        const hPos = new THREE.Vector3();
        const ePos = new THREE.Vector3();
        headNode.getWorldPosition(hPos);
        lEye.getWorldPosition(ePos);
        const eLocal = ePos.clone();
        headNode.worldToLocal(eLocal);
        const dy = ePos.y - hPos.y;
        const dx = Math.abs(ePos.x - hPos.x);
        if (dy > 0.02 && dy < 0.16) {
          cheekY = dy - 0.028;
        }
        if (dx > 0.015 && dx < 0.09) {
          cheekX = Math.max(0.052, dx * 1.35);
        }
        if (Math.abs(eLocal.z) > 0.015) {
          faceForwardZ = eLocal.z >= 0 ? 1 : -1;
          cheekZ = faceForwardZ * Math.max(0.072, Math.abs(eLocal.z) * 1.05);
        }
      }

      const geo = new THREE.PlaneGeometry(0.052, 0.034);
      const baseRotY = faceForwardZ >= 0 ? 0 : Math.PI;
      const leftBlush = new THREE.Mesh(geo, blushMat);
      leftBlush.position.set(-cheekX * faceForwardZ, cheekY, cheekZ);
      leftBlush.rotation.set(-0.05, baseRotY + 0.25 * faceForwardZ, 0.08);

      const rightBlush = new THREE.Mesh(geo, blushMat);
      rightBlush.position.set(cheekX * faceForwardZ, cheekY, cheekZ);
      rightBlush.rotation.set(-0.05, baseRotY - 0.25 * faceForwardZ, -0.08);

      headNode.add(leftBlush);
      headNode.add(rightBlush);
      this.blushMeshes = [leftBlush, rightBlush];
      this.blushMat = blushMat;
    } catch {}
  }

  cleanupBlushPlanes() {
    for (const mesh of this.blushMeshes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry?.dispose();
    }
    this.blushMeshes = [];
    if (this.blushMat) {
      this.blushMat.map?.dispose();
      this.blushMat.dispose();
      this.blushMat = null;
    }
  }

  setMeshMorphGroup(names, value) {
    if (!this.faceMorphMeshes || this.faceMorphMeshes.length === 0) return;
    const v = clamp(value, 0, 1);
    for (const mesh of (this.faceMorphMeshes || [])) {
      if (!mesh.morphTargetDictionary || !mesh.morphTargetInfluences) continue;
      let applied = false;
      for (const name of names) {
        const idx = mesh.morphTargetDictionary[name];
        if (idx !== undefined) {
          if (v > 0.001 && !applied) {
            mesh.morphTargetInfluences[idx] = v;
            applied = true; // Solo el primer alias coincidente de mayor prioridad
          } else if (v <= 0.001 || applied) {
            mesh.morphTargetInfluences[idx] = 0; // Anula alias secundarios para evitar sobrecierre
          }
        }
      }
    }
  }

  /**
   * Restaura los nombres de blendshapes cuando un exportador UniVRM 0.x guarda targetNames
   * en primitives[0].extras.targetNames y Three.js genera claves numéricas ("0", "1", ...).
   */
  _restoreMeshTargetNames(vrm) {
    const gltfMeshes = vrm?.scene?.userData?.gltfMeshes;
    if (!Array.isArray(gltfMeshes) || gltfMeshes.length === 0) return;

    const normName = (s) => String(s || "").replace(/[^a-zA-Z0-9\u3000-\u9fff]/g, "").toLowerCase();

    for (const mesh of (this.faceMorphMeshes || [])) {
      const dict = mesh.morphTargetDictionary;
      const influences = mesh.morphTargetInfluences;
      if (!dict || !influences || influences.length === 0) continue;

      const keys = Object.keys(dict);
      const hasNamedKeys = keys.some((k) => !/^\d+$/.test(k));
      if (hasNamedKeys) continue;

      const mNorm = normName(mesh.name);
      let matchedNames = null;

      for (const mDef of gltfMeshes) {
        const tNames = mDef.extras?.targetNames || mDef.primitives?.[0]?.extras?.targetNames;
        if (!Array.isArray(tNames) || tNames.length !== influences.length) continue;
        if (normName(mDef.name) === mNorm || mNorm.startsWith(normName(mDef.name))) {
          matchedNames = tNames;
          break;
        }
        if (!matchedNames) {
          matchedNames = tNames;
        }
      }

      if (Array.isArray(matchedNames)) {
        matchedNames.forEach((name, idx) => {
          if (name && dict[name] === undefined) {
            dict[name] = idx;
          }
        });
      }
    }
  }

  /**
   * Introspección automática de capacidades y arquitectura del rig facial del VRM cargado.
   * Clasifica el modelo en uno de los 5 perfiles universales para evitar colisiones de vértices.
   */
  _analyzeFacialRig(vrm) {
    const allMorphs = new Set();
    for (const mesh of (this.faceMorphMeshes || [])) {
      if (!mesh.morphTargetDictionary) continue;
      for (const k of Object.keys(mesh.morphTargetDictionary)) {
        if (!/^\d+$/.test(k)) allMorphs.add(k);
      }
    }

    const isVRoidAtomic =
      allMorphs.has("Fcl_BRW_Angry") &&
      allMorphs.has("Fcl_EYE_Joy") &&
      allMorphs.has("Fcl_MTH_Fun");

    const isMMDJapanese =
      allMorphs.has("まばたき") ||
      allMorphs.has("じと目") ||
      allMorphs.has("てへぺろ") ||
      allMorphs.has("にやり");

    const isCustomRomaji =
      allMorphs.has("Jito_L") ||
      allMorphs.has("Nico_L") ||
      allMorphs.has("KutiWara") ||
      allMorphs.has("KuchiTogari");

    const isARKit =
      allMorphs.has("Cute_Eyes") ||
      allMorphs.has("Tiny_Eyes") ||
      allMorphs.has("eyeWideLeft") ||
      allMorphs.has("jawOpen");

    const hasNativeBlushMorph =
      allMorphs.has("照れ") ||
      allMorphs.has("blush") ||
      allMorphs.has("cheek") ||
      allMorphs.has("tere") ||
      Boolean(this.physicsSystem?.capabilities?.customBlushName);

    let archetype = "STANDARD_VRM";
    if (isVRoidAtomic) archetype = "VROID_ATOMIC";
    else if (isMMDJapanese) archetype = "MMD_JAPANESE";
    else if (isCustomRomaji) archetype = "CUSTOM_ROMAJI";
    else if (isARKit) archetype = "ARKIT_CUSTOM";

    return {
      archetype,
      allMorphs,
      isVRoidAtomic,
      isMMDJapanese,
      isCustomRomaji,
      isARKit,
      hasNativeBlushMorph,
    };
  }

  setModelFacePresets(presets = []) {
    this.modelFacePresets = new Map();
    for (const preset of Array.isArray(presets) ? presets : []) {
      const name = String(preset?.name || "").trim().toLowerCase();
      const parameters = preset?.parameters;
      if (!name || !parameters || typeof parameters !== "object") continue;
      const normalized = {};
      for (const [shape, value] of Object.entries(parameters)) {
        if (typeof shape !== "string" || !Number.isFinite(Number(value))) continue;
        const weight = clamp(Number(value), 0, 1);
        if (weight > 0.001) normalized[shape] = weight;
      }
      if (Object.keys(normalized).length > 0) this.modelFacePresets.set(name, normalized);
    }
  }

  _modelFacePresetForState(state) {
    const candidates = MODEL_FACE_PRESET_STATE_ALIASES[state] || [];
    for (const candidate of candidates) {
      const preset = this.modelFacePresets.get(candidate);
      if (preset) return preset;
    }
    return null;
  }

  attachVrm(vrm, scene = null, camera = null, scale = 1.0) {
    this.currentVrm = vrm;
    this._actEntryTargets = null;
    this.fingerState = {};
    this.modelFacePresets = new Map();
    this.signs = calibrateVrmSigns(vrm);
    this.springs = {};
    this.expr = {};
    this.cachedExpressionNames = {};
    this.hitboxes = [];
    this.faceMorphMeshes = [];
    this.animeMorphValues = {};
    this.directMorphState = {};
    this.fingerState = {};

    if (vrm?.scene) {
      vrm.scene.traverse((obj) => {
        if (obj.isMesh && obj.morphTargetDictionary) {
          this.faceMorphMeshes.push(obj);
        }
      });
    }

    this._restoreMeshTargetNames(vrm);

    if (scene) {
      this.physicsSystem.scene = scene;
    }
    if (camera) {
      this.physicsSystem.camera = camera;
    }
    this.physicsSystem.attachVrm(vrm, scale);
    this.proportions = this._measureProportions(vrm);
    this.armIK.calibrate(vrm);

    // Ajuste de la fisica de pelo/ropa: gravedad, caida de rigidez por cadena
    // y rafagas. Necesita las capacidades ya inspeccionadas.
    this.cloth.analyze(vrm, this.physicsSystem.capabilities);

    if (vrm?.expressionManager?.expressions) {
      // Resolucion unica de nombres reales (incluye cejas VRM 1.0 / VRoid)
      this.cachedExpressionNames = resolveExpressionNames(vrm);
      this.faceCaps = detectFaceCapabilities(vrm);
      this.face = new FaceController({ capabilities: this.faceCaps, rng: sessionRng });
      console.info(
        `[Cara] Expresiones resueltas: ${Object.keys(this.cachedExpressionNames).length} | cejas: ${
          this.faceCaps.hasBrow ? "si" : "no (fallback)"
        } | boca: ${this.faceCaps.hasMouth ? "si" : "no"}`
      );
    }

    this.facialRigProfile = this._analyzeFacialRig(vrm);

    const hips = vrm?.humanoid?.getNormalizedBoneNode("hips");
    if (hips) {
      this.baseHipsPos.x = hips.position.x;
      this.baseHipsPos.y = hips.position.y;
      this.baseHipsPos.z = hips.position.z;
    } else {
      this.baseHipsPos = { x: 0, y: 0, z: 0 };
    }
    this.hipsXSpring.reset(0);
    this.hipsYSpring.reset(0);
    this.hipsZSpring.reset(0);

    const head = vrm?.humanoid?.getNormalizedBoneNode("head");
    if (head) {
      const p = new THREE.Vector3();
      head.getWorldPosition(p);
      this.headWorldY = p.y;
      this.lookAtTarget.position.set(0, p.y, 2.0);
      this.createBlushPlanes(head);
    }

    this.hitboxes = this.physicsSystem.anatomicalHitboxes;

    if (scene && !this.lookAtTarget.parent) {
      scene.add(this.lookAtTarget);
    }
    if (vrm?.lookAt) {
      vrm.lookAt.target = this.lookAtTarget;
    }
  }

  setPointerLook(nx, ny, active) {
    this.pointerLook.x = clamp(nx, -1, 1);
    this.pointerLook.y = clamp(ny, -1, 1);
    this.pointerLook.active = Boolean(active);
  }

  triggerAppear() {
    this.disappearTimer = 0;
    this.appearTimer = 1.45;
  }

  triggerDisappear() {
    this.appearTimer = 0;
    this.disappearTimer = 0.72;
  }

  triggerTapReaction() {
    this.tapTimer = 1.15;
  }

  _setBoneTarget(targets, bone, x = 0, y = 0, z = 0) {
    let t = targets[bone];
    if (!t) {
      targets[bone] = { x, y, z };
    } else {
      t.x = x;
      t.y = y;
      t.z = z;
    }
  }

  _addBoneTarget(targets, bone, dx = 0, dy = 0, dz = 0) {
    let t = targets[bone];
    if (!t) {
      targets[bone] = { x: dx, y: dy, z: dz };
    } else {
      t.x += dx;
      t.y += dy;
      t.z += dz;
    }
  }

  _snapshotBoneTargets() {
    const snapshot = {};
    for (const [bone, target] of Object.entries(this._boneTargets)) {
      snapshot[bone] = { x: target.x, y: target.y, z: target.z };
    }
    return snapshot;
  }

  _applyActionBeat(targets, stateElapsed) {
    const entry = this._actEntryTargets;
    if (!entry) return;
    if (stateElapsed >= 0.72) {
      this._actEntryTargets = null;
      return;
    }

    const anticipation = stateElapsed < 0.10
      ? -0.07 * Math.sin((stateElapsed / 0.10) * Math.PI)
      : 0;
    const overshoot = stateElapsed >= 0.10
      ? 0.10 * Math.sin(clamp(((stateElapsed - 0.10) / 0.62) * Math.PI, 0, Math.PI))
      : 0;
    const gain = 1 + anticipation + overshoot;

    for (const bone of ACTION_BEAT_BONES) {
      const start = entry[bone];
      const target = targets[bone];
      if (!start || !target) continue;
      target.x = start.x + (target.x - start.x) * gain;
      target.y = start.y + (target.y - start.y) * gain;
      target.z = start.z + (target.z - start.z) * gain;
    }
  }

  _applyExpression(expManager, key, targetVal, speed, dt) {
    if (!expManager) return false;
    const prev = this.expr[key] ?? 0;
    const next = damp(prev, targetVal, speed, dt);
    this.expr[key] = next;
    return this._setExpressionValue(expManager, key, next);
  }

  /**
   * Escribe el valor de un canal de expresion en el modelo, resolviendo el
   * nombre real una sola vez (incluidos los grupos de cejas).
   */
  _setExpressionValue(expManager, key, value) {
    if (!expManager) return false;
    const v = clamp(value, 0, 1);

    const vrmName = this.cachedExpressionNames?.[key];
    if (vrmName) {
      expManager.setValue(vrmName, v);
      return true;
    }

    const aliases = EXPRESSION_ALIASES[key] || BROW_ALIASES[key] || [key];
    for (const name of aliases) {
      // setValue lanza excepcion si la expresion no existe: hay que validar.
      if (typeof expManager.getExpression === "function" && expManager.getExpression(name)) {
        expManager.setValue(name, v);
        return true;
      }
    }
    return false;
  }

  _measureProportions(vrm) {
    const fallback = {
      hipsY: 0.90,
      armLen: 0.43,
      upperArmLen: 0.22,
      lowerArmLen: 0.21,
      shoulderWidth: 0.24,
      headRadius: 0.11,
      shoulderToHeadY: 0.24,
      legLen: 0.86,
      hipsScale: 1.0,
      armReachScale: 1.0,
      armClearance: 0.0,
    };
    const h = vrm?.humanoid;
    if (!h) return fallback;
    vrm.scene.updateMatrixWorld(true);
    const scaleY = vrm.scene.parent?.scale?.y || 1.0;
    const hips = h.getNormalizedBoneNode("hips");
    const lArm = h.getNormalizedBoneNode("leftUpperArm");
    const rArm = h.getNormalizedBoneNode("rightUpperArm");
    const lElbow = h.getNormalizedBoneNode("leftLowerArm");
    const lHand = h.getNormalizedBoneNode("leftHand");
    const lIdxTip = h.getNormalizedBoneNode("leftIndexDistal") || h.getNormalizedBoneNode("leftMiddleDistal");
    const lLeg = h.getNormalizedBoneNode("leftUpperLeg");
    const rLeg = h.getNormalizedBoneNode("rightUpperLeg");
    const lFoot = h.getNormalizedBoneNode("leftFoot");
    const head = h.getNormalizedBoneNode("head");
    const lEye = h.getNormalizedBoneNode("leftEye");
    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();

    let hipsY = 0.90;
    if (hips) {
      hips.getWorldPosition(pA);
      hipsY = Math.max(0.35, pA.y / scaleY);
    }
    let upperArmLen = 0.22;
    let lowerArmLen = 0.21;
    let armLen = 0.43;
    if (lArm && lElbow && lHand) {
      lArm.getWorldPosition(pA);
      lElbow.getWorldPosition(pB);
      upperArmLen = Math.max(0.11, pA.distanceTo(pB) / scaleY);
      lHand.getWorldPosition(pA);
      lowerArmLen = Math.max(0.11, pB.distanceTo(pA) / scaleY);
      armLen = upperArmLen + lowerArmLen;
    } else if (lArm && lHand) {
      lArm.getWorldPosition(pA);
      lHand.getWorldPosition(pB);
      armLen = Math.max(0.24, pA.distanceTo(pB) / scaleY);
      upperArmLen = armLen * 0.51;
      lowerArmLen = armLen * 0.49;
    }
    let shoulderWidth = 0.24;
    let shoulderToHeadY = 0.24;
    if (lArm && rArm) {
      lArm.getWorldPosition(pA);
      rArm.getWorldPosition(pB);
      shoulderWidth = Math.max(0.12, pA.distanceTo(pB) / scaleY);
      if (head) {
        head.getWorldPosition(pB);
        shoulderToHeadY = Math.max(0.10, (pB.y - pA.y) / scaleY);
      }
    }
    let headRadius = 0.11;
    if (head && lEye) {
      head.getWorldPosition(pA);
      lEye.getWorldPosition(pB);
      headRadius = clamp((pA.distanceTo(pB) / scaleY) * 1.45, 0.08, 0.22);
    }
    let legLen = hipsY * 0.92;
    if (lLeg && lFoot) {
      lLeg.getWorldPosition(pA);
      lFoot.getWorldPosition(pB);
      legLen = Math.max(0.28, pA.distanceTo(pB) / scaleY);
    }
    let hipHalfW = 0.08;
    if (lLeg && rLeg) {
      lLeg.getWorldPosition(pA);
      rLeg.getWorldPosition(pB);
      hipHalfW = Math.max(0.05, (pA.distanceTo(pB) * 0.5) / scaleY);
    }
    let indexLen = 0.105;
    if (lHand && lIdxTip) {
      lHand.getWorldPosition(pA);
      lIdxTip.getWorldPosition(pB);
      indexLen = clamp(pA.distanceTo(pB) / scaleY, 0.075, 0.165);
    }
    const hasSkirt = (this.physicsSystem?.capabilities?.skirtJoints?.length || 0) > 0;
    const armClearance = clamp((hipHalfW - 0.08) * 1.2 + (hasSkirt ? 0.06 : 0.0), 0.0, 0.14);
    return {
      hipsY,
      armLen,
      upperArmLen,
      lowerArmLen,
      shoulderWidth,
      hipHalfW,
      headRadius,
      indexLen,
      shoulderToHeadY,
      legLen,
      hipsScale: clamp(hipsY / 0.90, 0.58, 1.45),
      armReachScale: clamp(0.43 / armLen, 0.65, 1.22),
      armClearance,
    };
  }

  /**
   * IK analítico 2-huesos (hombro -> codo -> mano) usando ley de cosenos
   * sobre las longitudes medidas reales del rig para ubicar la mano junto al rostro.
   */
  _solveArmFaceIK(inwardOffsetRatio = 0.45, heightOffsetRatio = -0.35, forwardOffsetRatio = 0.85) {
    const prop = this.proportions || {};
    const L1 = prop.upperArmLen || 0.22;
    const L2 = prop.lowerArmLen || 0.21;
    const halfShoulder = (prop.shoulderWidth || 0.24) * 0.5;
    const headR = prop.headRadius || 0.11;
    const shToHeadY = prop.shoulderToHeadY || 0.24;

    const dx = Math.max(0.02, halfShoulder - headR * inwardOffsetRatio);
    const dy = shToHeadY + headR * heightOffsetRatio;
    const dz = Math.max(0.04, headR * forwardOffsetRatio);

    const dTarget = clamp(Math.hypot(dx, dy, dz), Math.abs(L1 - L2) + 0.03, (L1 + L2) * 0.94);
    const cosElbow = clamp((L1 * L1 + L2 * L2 - dTarget * dTarget) / (2 * L1 * L2), -0.92, 0.92);
    const elbowBend = clamp(Math.PI - Math.acos(cosElbow), 0.65, 2.25);

    const cosLift = clamp((L1 * L1 + dTarget * dTarget - L2 * L2) / (2 * L1 * dTarget), -0.94, 0.94);
    const aimElev = Math.atan2(dy, Math.hypot(dx, dz));
    const shoulderLift = clamp(aimElev + Math.acos(cosLift) * 0.58, 0.35, 1.18);

    return {
      shoulderPitchRX: clamp(0.22 + shoulderLift * 0.16, 0.22, 0.42),
      shoulderFwdF: clamp(Math.atan2(dz, dx) * 0.48, 0.28, 0.62),
      shoulderSideD: clamp(1.22 - shoulderLift * 0.68, 0.34, 0.88),
      elbowBendF: elbowBend,
    };
  }

  _computeTargets(state, elapsed, smoothLevel, life = null) {
    const prop = this.proportions || { hipsScale: 1.0, armReachScale: 1.0, armClearance: 0.0 };
    const hipsScale = prop.hipsScale || 1.0;
    const reachScale = prop.armReachScale || 1.0;
    const armClr = prop.armClearance || 0.0;
    const se = this.stateElapsed || 0;
    const anticipationDip = se < 0.14 ? Math.sin((se / 0.14) * Math.PI) : 0;
    const accentPeak = se < 0.45 ? Math.sin(clamp((se - 0.06) / 0.39, 0, 1) * Math.PI) * 0.14 : 0;
    const {
      armDownSign: D,
      armForwardSign: F,
      armRaiseXSign: RX,
      legForwardSign: LF = -1,
      kneeBendSign: KB = 1,
      ankleToeUpSign: FT = -1,
      legOutSign: LO = -1,
      spineForwardSign: SF = 1,
      spineRollSign: SR = 1,
    } = this.signs;
    const b = this._boneTargets;

    const tCore = elapsed;
    const tTorso = elapsed - 0.06;
    const tChest = elapsed - 0.11;
    const tHead = elapsed - 0.16;
    const tHands = elapsed - 0.22;

    // Respiración biomórfica asimétrica (1.55s inhalación activa, 2.35s exhalación relajante = 3.9s ciclo)
    const breathPeriod = 3.9;
    const bPhase = (((tTorso % breathPeriod) + breathPeriod) % breathPeriod) / breathPeriod;
    let breathWave = 0;
    if (bPhase < 0.395) {
      const u = bPhase / 0.395;
      const s = Math.sin(u * Math.PI * 0.5);
      breathWave = s * s;
    } else {
      const u = (bPhase - 0.395) / 0.605;
      breathWave = 0.5 + 0.5 * Math.cos(u * Math.PI);
    }
    this.breathWave = breathWave;

    const chestRise = breathWave * 0.044;
    const shoulderBreath = Math.max(0, breathWave - 0.12) * 0.045;
    const spineInhalePitch = (breathWave - 0.35) * -0.028; // Expansión torácica al inhalar

    // Micro-cabeceo biológico acoplado al parpadeo
    const blinkDip = Math.sin(clamp(this.currentBlinkVal || 0, 0, 1) * Math.PI) * 0.020;

    const coreSwayX = organicNoise(tCore * 0.62, 1.2);
    const coreSwayZ = organicNoise(tCore * 0.48, 4.5);
    const torsoSway = organicNoise(tTorso * 0.62, 2.4);
    const headDriftX = organicNoise(tHead * 0.58, 3.8) * 0.062;
    const headDriftY = organicNoise(tHead * 0.44, 5.1) * 0.095;
    const headDriftZ = organicNoise(tHead * 0.50, 7.2) * 0.055;

    let hipsX = coreSwayX * 0.014;
    let hipsY = breathWave * 0.011 - Math.abs(hipsX) * 0.14;
    let hipsZ = coreSwayZ * 0.013;

    let leftHandPreset = "relaxed";
    let rightHandPreset = "relaxed";
    // Mirada -> giro de cabeza: en VRM, +gazeOffsetY mira hacia arriba (-SF pitch),
    // mientras +gazeOffsetX mira hacia la izquierda anatómica (+Y yaw).
    const eyeLeadX = this.face.headPitch;
    const eyeLeadY = this.face.headYaw;

    const exprTargets = { ...this._exprTargets };
    // Reposo neutral: la expresion feliz solo debe venir de un estado/gesto
    // que la solicite explicitamente, no de un sesgo permanente.
    exprTargets.happy = 0;
    exprTargets.sad = 0;
    exprTargets.angry = 0;
    exprTargets.relaxed = 0.06;
    exprTargets.surprised = 0;
    exprTargets.blush = 0;

    let microSpinePitch = 0;
    let microShoulderLift = 0;
    let microHeadTiltZ = 0;
    let microHeadTurnY = 0;
    let microArmLift = 0;

    if (life?.microGesture) {
      const p = life.microGesture.p;
      const envelope = life.microGesture.envelope;

      if (life.microGesture.type === "sigh") {
        const sighCurve = Math.sin(p * Math.PI * 1.4);
        microSpinePitch = sighCurve * -0.058;
        microShoulderLift = Math.max(0, sighCurve) * 0.072;
        hipsY += sighCurve * 0.015;
        exprTargets.relaxed += envelope * 0.42;
      } else if (life.microGesture.type === "curious_tilt") {
        microHeadTiltZ = envelope * -0.18;
        microHeadTurnY = envelope * 0.11;
        hipsZ += envelope * 0.018;
        exprTargets.happy += envelope * 0.30;
        exprTargets.surprised += envelope * 0.14;
      }
    }

    const headYaw = this.face.headYaw;
    const headPitch = this.face.headPitch;

    const hipRollZ = SR * (-hipsX * 1.45);
    this._setBoneTarget(b, "hips", SF * (hipsZ * 0.8), coreSwayX * 0.075, hipRollZ);
    this._setBoneTarget(
      b,
      "spine",
      SF * (chestRise + spineInhalePitch + microSpinePitch - hipsZ * 0.5),
      -torsoSway * 0.065,
      -hipRollZ * 0.65 - SR * torsoSway * 0.038
    );
    this._setBoneTarget(
      b,
      "chest",
      SF * (-chestRise * 0.85),
      -torsoSway * 0.045,
      -hipRollZ * 0.45
    );
    this._setBoneTarget(
      b,
      "neck",
      SF * (-headPitch * 0.35 - chestRise * 0.25 + blinkDip * 0.4 + this.listenNod * 0.14),
      microHeadTurnY * 0.45 + headYaw * 0.45,
      -hipRollZ * 0.15 + SR * (microHeadTiltZ * 0.35)
    );
    this._setBoneTarget(
      b,
      "head",
      SF * (headDriftX - headPitch * 0.65 + blinkDip + this.listenNod * 0.26),
      headDriftY + microHeadTurnY + headYaw * 0.55,
      SR * (headDriftZ + microHeadTiltZ)
    );

    const baseShLift = shoulderBreath + microShoulderLift;
    this._setBoneTarget(b, "leftShoulder", 0, F * 0.04, D * (-0.05 - baseShLift));
    this._setBoneTarget(b, "rightShoulder", 0, -F * 0.04, -D * (-0.05 - baseShLift));

    const armSwingL = organicNoise(tHands * 0.72, 6.1) * 0.045;
    const armSwingR = organicNoise(tHands * 0.68, 8.4) * 0.045;
    this._setBoneTarget(
      b,
      "leftUpperArm",
      RX * (0.10 + armSwingL),
      F * 0.10,
      D * (1.24 - armClr - microArmLift + shoulderBreath * 0.35)
    );
    this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * (0.38 + Math.max(0, armSwingL * 1.4)), 0);
    this._setBoneTarget(b, "leftHand", -0.04, F * 0.08, D * 0.08);

    this._setBoneTarget(
      b,
      "rightUpperArm",
      RX * (0.10 + armSwingR),
      -F * 0.10,
      -D * (1.24 - armClr - microArmLift + shoulderBreath * 0.35)
    );
    this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.38 + Math.max(0, armSwingR * 1.4)), 0);
    this._setBoneTarget(b, "rightHand", -0.04, -F * 0.08, -D * 0.08);

    const legCompZ = LO * hipsX * 0.45;
    const kneeFlex = Math.max(0, -hipsY * 3.5);

    this._setBoneTarget(b, "leftUpperLeg", LF * (0.02 + kneeFlex * 0.5), 0.0, LO * 0.025 + legCompZ);
    this._setBoneTarget(b, "rightUpperLeg", LF * (-0.01 + kneeFlex * 0.5), 0.0, -LO * 0.025 - legCompZ);
    this._setBoneTarget(b, "leftLowerLeg", KB * (0.05 + kneeFlex), 0, 0);
    this._setBoneTarget(b, "rightLowerLeg", KB * (0.04 + kneeFlex), 0, 0);
    this._setBoneTarget(b, "leftFoot", FT * 0.02, 0, -legCompZ * 0.35);
    this._setBoneTarget(b, "rightFoot", FT * 0.02, 0, legCompZ * 0.35);

    const isIdle =
      state === "idle" ||
      state === "reposo" ||
      !state ||
      state === "esperando";

    if (this.isDragging) {
      const swayZ = clamp(-this.dragVel.x * 0.00045, -0.48, 0.48);
      const swayX = clamp(-this.dragVel.y * 0.00035, -0.32, 0.32);
      const legFlutter = expressiveWave(tHands * 9.0, 1.0) * 0.18;

      hipsX = clamp(-this.dragVel.x * 0.00004, -0.04, 0.04);
      hipsY += 0.04;
      this._setBoneTarget(b, "hips", swayX * 0.5, swayZ * 0.3, swayZ);
      this._setBoneTarget(b, "spine", swayX * 0.8, 0, swayZ * 0.75);
      this._setBoneTarget(b, "chest", swayX * 0.4, 0, swayZ * 0.4);
      this._setBoneTarget(b, "neck", -swayX * 0.35, 0, -swayZ * 0.45);
      this._setBoneTarget(b, "head", -swayX * 0.5, 0, -swayZ * 0.55);

      this._setBoneTarget(b, "leftShoulder", 0, 0, -D * 0.14);
      this._setBoneTarget(b, "rightShoulder", 0, 0, D * 0.14);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.18, D * 0.72);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.15, F * 0.58, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.18, -D * 0.72);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * 0.58, 0);

      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.22 - legFlutter), 0, swayZ * 0.85);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.22 + legFlutter), 0, swayZ * 0.85);
      this._setBoneTarget(b, "leftLowerLeg", KB * (0.35 + Math.max(0, legFlutter) * 0.4), 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * (0.35 + Math.max(0, -legFlutter) * 0.4), 0, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 0.75;
      exprTargets.happy = 0.18;
      exprTargets.relaxed = 0.0;
    } else if (state === "caida_equilibrio") {
      const dur = Math.max(0.1, this.fallDuration || 2.45);
      const p = clamp(1 - (this.fallTimer || 0) / dur, 0, 1);
      const side = this.fallSide || 1;
      const smooth = (t) => {
        const c = clamp(t, 0, 1);
        return c * c * (3 - 2 * c);
      };

      if (p < 0.24) {
        // Fase 1: Pierde el equilibrio, agita brazos y cae al suelo
        const tDrop = smooth(p / 0.24);
        const wobble = Math.sin(p * 38) * 0.08 * (1 - tDrop * 0.5);
        hipsX = side * 0.04 * tDrop + wobble * 0.2;
        hipsY = -0.32 * hipsScale * tDrop;
        hipsZ = -0.04 * hipsScale * tDrop;
        this._setBoneTarget(b, "hips", -SF * 0.16 * tDrop, side * 0.14 * tDrop, wobble);
        this._setBoneTarget(b, "spine", -SF * 0.14 * tDrop, side * 0.08 * tDrop, -wobble * 0.6);
        this._setBoneTarget(b, "chest", -SF * 0.08 * tDrop, 0, 0);
        this._setBoneTarget(b, "head", SF * 0.18 * (1 - tDrop) - SF * 0.10 * tDrop, -side * 0.15, wobble * 0.8);

        this._setBoneTarget(b, "leftUpperArm", RX * 0.35, F * 0.25, D * (0.28 + Math.sin(p * 30) * 0.18));
        this._setBoneTarget(b, "leftLowerArm", RX * 0.15, F * 0.55, 0);
        this._setBoneTarget(b, "rightUpperArm", RX * 0.35, -F * 0.25, -D * (0.28 - Math.sin(p * 30) * 0.18));
        this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * 0.55, 0);

        this._setBoneTarget(b, "leftUpperLeg", LF * (0.95 * tDrop + 0.15), 0, LO * 0.16 * tDrop);
        this._setBoneTarget(b, "rightUpperLeg", LF * (0.95 * tDrop + 0.15), 0, -LO * 0.16 * tDrop);
        this._setBoneTarget(b, "leftLowerLeg", KB * (0.65 * tDrop + 0.2), 0, 0);
        this._setBoneTarget(b, "rightLowerLeg", KB * (0.65 * tDrop + 0.2), 0, 0);

        leftHandPreset = "wave_open";
        rightHandPreset = "wave_open";
        exprTargets.surprised = 0.92;
        exprTargets.aa = 0.65;
        exprTargets.blush = 0.45;
      } else if (p < 0.64) {
        // Fase 2: Sentada tras la caída con pequeño rebote y cara aturdida/avergonzada
        const tSit = (p - 0.24) / 0.40;
        const bounce = Math.abs(Math.sin(tSit * Math.PI * 2.5)) * 0.032 * Math.exp(-tSit * 5.0);
        const headShake = Math.sin(tSit * Math.PI * 4.0) * 0.14 * (1 - tSit * 0.4);
        hipsX = side * 0.035 * (1 - tSit * 0.3);
        hipsY = (-0.32 + bounce) * hipsScale;
        hipsZ = -0.05 * hipsScale;
        this._setBoneTarget(b, "hips", -SF * 0.14, side * 0.10, side * 0.05);
        this._setBoneTarget(b, "spine", -SF * 0.10, side * 0.05, -side * 0.04);
        this._setBoneTarget(b, "chest", SF * 0.06, 0, 0);
        this._setBoneTarget(b, "head", SF * 0.14, headShake, side * 0.12);

        this._setBoneTarget(b, "leftUpperArm", RX * -0.22, -F * 0.22, D * 0.72);
        this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.38, 0);
        this._setBoneTarget(b, "rightUpperArm", RX * -0.22, F * 0.22, -D * 0.72);
        this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * 0.38, 0);

        this._setBoneTarget(b, "leftUpperLeg", LF * 1.12, 0, LO * 0.15);
        this._setBoneTarget(b, "rightUpperLeg", LF * 1.12, 0, -LO * 0.15);
        this._setBoneTarget(b, "leftLowerLeg", KB * 0.52, 0, 0);
        this._setBoneTarget(b, "rightLowerLeg", KB * 0.52, 0, 0);
        this._setBoneTarget(b, "leftFoot", FT * 0.18, 0, 0);
        this._setBoneTarget(b, "rightFoot", FT * 0.18, 0, 0);

        leftHandPreset = "wave_open";
        rightHandPreset = "wave_open";
        exprTargets.surprised = 0.45 * (1 - tSit);
        exprTargets.sad = 0.58;
        exprTargets.blush = 0.78;
      } else {
        // Fase 3: Se impulsa y se levanta suavemente recuperando la postura
        const tUp = (p - 0.64) / 0.36;
        const s = smooth(tUp);
        const leanFwd = Math.sin(tUp * Math.PI);
        hipsX = side * 0.025 * (1 - s);
        hipsY = -0.32 * hipsScale * (1 - s);
        hipsZ = -0.05 * hipsScale * (1 - s);
        this._setBoneTarget(b, "hips", SF * 0.18 * leanFwd, side * 0.08 * (1 - s), 0);
        this._setBoneTarget(b, "spine", SF * 0.20 * leanFwd, 0, 0);
        this._setBoneTarget(b, "chest", SF * 0.08 * leanFwd, 0, 0);
        this._setBoneTarget(b, "head", -SF * 0.14 * leanFwd, 0, side * 0.06 * (1 - s));

        this._setBoneTarget(b, "leftUpperArm", RX * (0.28 * leanFwd), F * 0.12 * leanFwd, D * (0.72 + 0.48 * s));
        this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * (0.55 - 0.25 * s), 0);
        this._setBoneTarget(b, "rightUpperArm", RX * (0.28 * leanFwd), -F * 0.12 * leanFwd, -D * (0.72 + 0.48 * s));
        this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * (0.55 - 0.25 * s), 0);

        this._setBoneTarget(b, "leftUpperLeg", LF * (1.12 * (1 - s)), 0, LO * (0.15 * (1 - s) + 0.025 * s));
        this._setBoneTarget(b, "rightUpperLeg", LF * (1.12 * (1 - s)), 0, -LO * (0.15 * (1 - s) + 0.025 * s));
        this._setBoneTarget(b, "leftLowerLeg", KB * (0.65 * Math.sin(tUp * Math.PI) + 0.52 * (1 - s)), 0, 0);
        this._setBoneTarget(b, "rightLowerLeg", KB * (0.65 * Math.sin(tUp * Math.PI) + 0.52 * (1 - s)), 0, 0);

        leftHandPreset = "relaxed";
        rightHandPreset = "relaxed";
        exprTargets.happy = 0.48 * s;
        exprTargets.blush = 0.65 * (1 - 0.45 * s);
      }
    } else if (state === "mareado") {
      const dizzyRoll = elapsed * 2.8;
      hipsX = Math.sin(dizzyRoll) * 0.026;
      hipsY = -0.015 + Math.cos(dizzyRoll) * 0.010;
      this._setBoneTarget(b, "hips", SF * 0.02, Math.sin(dizzyRoll) * 0.08, SR * Math.cos(dizzyRoll) * 0.07);
      this._setBoneTarget(b, "spine", SF * 0.06, Math.sin(dizzyRoll) * 0.12, SR * Math.cos(dizzyRoll) * 0.11);
      this._setBoneTarget(b, "chest", SF * 0.04, Math.sin(dizzyRoll) * 0.08, 0);
      this._setBoneTarget(b, "head", SF * 0.12, Math.sin(dizzyRoll) * 0.16, SR * 0.18);

      const dizzyIK = this._solveArmFaceIK(0.55, 0.18, 0.72);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * dizzyIK.shoulderPitchRX, -F * dizzyIK.shoulderFwdF, -D * clamp(dizzyIK.shoulderSideD * 0.92, 0.34, 0.78));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * clamp(dizzyIK.elbowBendF, 1.35, 2.22), 0);
      this._setBoneTarget(b, "rightHand", 0.16, -F * 0.18, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.12, F * 0.12, D * Math.max(0.86, 1.12 - armClr));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.40, 0);

      // Postura tambaleante de piernas para equilibrar el mareo
      const wobbleLeg = Math.sin(dizzyRoll) * 0.05;
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.06 + wobbleLeg), -0.04, LO * 0.05);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.04 - wobbleLeg), 0.05, LO * -0.05);
      this._setBoneTarget(b, "leftLowerLeg", KB * (0.14 + Math.max(0, -wobbleLeg)), 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * (0.12 + Math.max(0, wobbleLeg)), 0, 0);

      rightHandPreset = "fist";
      leftHandPreset = "relaxed";
      exprTargets.sad = 0.75;
      exprTargets.surprised = 0.45;
      exprTargets.blush = 0.55;
    } else if (state === "cosquillas" || state === "belly_tickles") {
      const tickleWave = expressiveWave(tCore * 5.2, 0.4) * 0.045;
      const tickleJitter = Math.sin(tTorso * 8.5) * 0.025;
      hipsY = -0.014 + Math.abs(tickleWave) * 0.16;
      this._setBoneTarget(b, "hips", SF * 0.03, tickleWave * 0.8, SR * tickleJitter * 0.5);
      this._setBoneTarget(b, "spine", SF * (0.12 + Math.abs(tickleWave) * 0.6), -tickleWave * 0.4, SR * tickleJitter);
      this._setBoneTarget(b, "chest", SF * (0.08 + Math.abs(tickleJitter) * 0.4), 0, 0);
      this._setBoneTarget(b, "head", SF * (-0.04 + tickleWave * 0.4), tickleJitter * 1.2, SR * -0.09);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.30, D * (0.98 - Math.abs(tickleWave) * 0.8));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.42 + tickleJitter * 2.0), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.30, -D * (0.98 - Math.abs(tickleWave) * 0.8));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.42 - tickleJitter * 2.0), 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.happy = 0.66;
      exprTargets.blush = 0.72;
    } else if (state === "face_caress") {
      const purr = expressiveWave(tHead * 2.0, 0.3) * 0.045;
      this._setBoneTarget(b, "spine", SF * (0.02 + chestRise), 0, SR * 0.03);
      this._setBoneTarget(b, "neck", SF * 0.02, this.pointerLook.x * 0.08, SR * (-0.04 + purr));
      this._setBoneTarget(b, "head", SF * 0.04, this.pointerLook.x * 0.14, SR * (-0.11 + purr * 1.4));
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.42;
      exprTargets.relaxed = 0.35;
      exprTargets.blush = 0.88;
    } else if (state === "hair_pull" || state === "hair_brush") {
      const isPull = state === "hair_pull";
      const tiltDir = this.pointerLook.x >= 0 ? -1 : 1;
      const flutter = expressiveWave(tTorso * 4.0, 0.6) * (isPull ? 0.03 : 0.015);
      this._setBoneTarget(b, "spine", SF * (isPull ? 0.04 : 0.015), tiltDir * 0.06, SR * (-tiltDir * (isPull ? 0.06 : 0.03) + flutter));
      this._setBoneTarget(b, "neck", SF * (isPull ? 0.04 : 0.01), tiltDir * 0.08, SR * (tiltDir * (isPull ? 0.08 : 0.04)));
      this._setBoneTarget(b, "head", SF * (isPull ? 0.07 : 0.02), tiltDir * 0.12, SR * (tiltDir * (isPull ? 0.14 : 0.07) + flutter));
      if (isPull) {
        this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.08);
        this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.26, -D * 0.72);
        this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.55, 0);
      }
      leftHandPreset = "relaxed";
      rightHandPreset = isPull ? "shy_point" : "relaxed";
      exprTargets.surprised = isPull ? 0.45 : 0.0;
      exprTargets.happy = isPull ? 0.25 : 0.72;
      exprTargets.blush = isPull ? 0.78 : 0.60;
    } else if (state === "cloth_pull" || state === "cloth_brush" || state === "skirt_brush") {
      const swayC = expressiveWave(tTorso * 2.8, 0.2) * 0.025;
      this._setBoneTarget(b, "spine", SF * (0.03 + chestRise), -0.03, SR * (0.02 + swayC));
      this._setBoneTarget(b, "head", SF * 0.08, this.pointerLook.x * 0.12, SR * (-0.07 - swayC));
      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.55, 0);
      leftHandPreset = "hold_skirt";
      rightHandPreset = "relaxed";
      exprTargets.surprised = state === "cloth_pull" ? 0.48 : 0.22;
      exprTargets.blush = 0.65;
    } else if (state === "hand_touch") {
      const wave = Math.sin(tHands * 4.5) * 0.08;
      this._setBoneTarget(b, "spine", SF * chestRise, 0.02, SR * -0.025);
      this._setBoneTarget(b, "head", SF * -0.02, 0.04, SR * (0.07 + wave * 0.3));
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.24, -D * 0.92);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.16, -F * (0.96 + wave), 0);
      leftHandPreset = "relaxed";
      rightHandPreset = "wave_open";
      exprTargets.happy = 0.78;
      exprTargets.blush = 0.35;
    } else if (state === "belly_defend") {
      const tRecoil = Math.sin(tCore * 5.0) * 0.02;
      hipsZ = -0.035;
      this._setBoneTarget(b, "hips", SF * -0.02, 0, SR * tRecoil);
      this._setBoneTarget(b, "spine", SF * 0.08, 0, SR * -tRecoil);
      this._setBoneTarget(b, "chest", SF * 0.05, 0, 0);
      this._setBoneTarget(b, "head", SF * 0.04, 0, SR * 0.04);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.42, D * 0.85);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.65 + tRecoil * 2), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.42, -D * 0.85);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.65 - tRecoil * 2), 0);

      // Retroceso defensivo con rodillas flexionadas
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.07), 0.04, LO * 0.03);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.07), -0.04, LO * -0.03);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.16, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.16, 0, 0);

      leftHandPreset = "fist";
      rightHandPreset = "fist";
      exprTargets.angry = 0.85;
      exprTargets.surprised = 0.40;
    } else if (state === "skirt_rejected_angry") {
      const hmphBounce = Math.sin(tCore * 4.5) * 0.018;
      hipsZ = -0.042;
      hipsY = Math.abs(hmphBounce) * 0.4;
      this._setBoneTarget(b, "hips", SF * 0.02, 0, SR * hmphBounce);
      this._setBoneTarget(b, "spine", SF * 0.08, 0, SR * -hmphBounce * 0.6);
      this._setBoneTarget(b, "chest", SF * 0.04, 0, 0);
      this._setBoneTarget(b, "head", SF * 0.08, -0.10, SR * -0.06);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * 0.06);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.06);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.15, F * 0.15, D * 1.25);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.65, 0);
      this._setBoneTarget(b, "leftHand", 0.12, F * 0.15, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.15, -F * 0.15, -D * 1.25);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * 0.65, 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.15, 0);

      leftHandPreset = "hold_skirt";
      rightHandPreset = "hold_skirt";
      exprTargets.angry = 1.0;
      exprTargets.blush = 0.90;
    } else if (state === "skirt_shy_allow") {
      // Intenta frenar el levantamiento de falda con las manos, rodillas juntas y vergüenza
      const shyBob = expressiveWave(tCore * 2.4, 0.5) * 0.024;
      const handTremor = Math.sin(tHands * 11.0) * 0.022;
      const trackCursor = clamp(this.pointerLook?.x || 0, -0.5, 0.5) * 0.14;
      hipsX = -0.015 + trackCursor * 0.08;
      hipsY = -0.016;
      hipsZ = -0.028;
      this._setBoneTarget(b, "hips", SF * 0.04, -0.06 + trackCursor * 0.3, SR * (0.04 + shyBob * 0.5));
      this._setBoneTarget(b, "spine", SF * 0.10, -0.04, SR * (0.04 + shyBob));
      this._setBoneTarget(b, "chest", SF * 0.05, 0, 0);
      this._setBoneTarget(b, "neck", SF * 0.06, 0.06, SR * -0.05);
      this._setBoneTarget(b, "head", SF * 0.14, 0.14 - trackCursor * 0.25, SR * (-0.14 + shyBob * 0.8));

      // Rodillas juntándose hacia adentro con timidez
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.08), 0.16, LO * -0.055);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.08), -0.16, LO * 0.055);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.18, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.18, 0, 0);

      // Ambas manos bajan al frente de la falda agarrando la tela con fuerza y vergüenza
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.12, -D * 0.06);
      this._setBoneTarget(b, "leftUpperArm", RX * (0.36 + handTremor), F * (0.30 - trackCursor * 0.4), D * Math.max(0.88, 1.18 - armClr * 0.5));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * clamp(0.96 * reachScale + handTremor, 0.68, 1.24), 0);
      this._setBoneTarget(b, "leftHand", 0.24, F * 0.18, -D * 0.12);

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.12, D * 0.06);
      this._setBoneTarget(b, "rightUpperArm", RX * (0.38 - handTremor), -F * (0.32 + trackCursor * 0.4), -D * Math.max(0.88, 1.16 - armClr * 0.5));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * clamp(1.02 * reachScale - handTremor, 0.72, 1.28), 0);
      this._setBoneTarget(b, "rightHand", 0.26, -F * 0.18, D * 0.12);

      leftHandPreset = "grab_cloth";
      rightHandPreset = "grab_cloth";
      exprTargets.surprised = 0.62;
      exprTargets.sad = 0.22;
      exprTargets.blush = 1.0;
    } else if (state === "skirt_full_allow") {
      const playfulSway = expressiveWave(tCore * 2.5, 0.1) * 0.03;
      hipsX = 0.026 + playfulSway * 0.4;
      this._setBoneTarget(b, "hips", SF * 0.02, 0.06, SR * (-0.04 + playfulSway * 0.5));
      this._setBoneTarget(b, "spine", SF * -0.02, -0.03, SR * 0.03);
      this._setBoneTarget(b, "head", SF * -0.04, 0.06, SR * (0.09 + playfulSway));

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.06);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.22, -F * 0.25, -D * 0.85);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * (1.35 + playfulSway * 1.5), 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.35, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "peace";
      exprTargets.happy = 0.58;
      exprTargets.blush = 0.85;
    } else if (state === "idle_stretch" || state === "estirarse") {
      const stPulse = expressiveWave(tCore * 1.6, 0.2) * 0.04;
      hipsY = 0.018 + Math.max(0, stPulse) * 0.3;
      this._setBoneTarget(b, "spine", SF * (-0.12 - Math.max(0, stPulse)), 0, SR * (stPulse * 0.35));
      this._setBoneTarget(b, "chest", SF * (-0.14 - Math.max(0, stPulse)), 0, 0);
      this._setBoneTarget(b, "head", SF * -0.18, stPulse * 0.6, SR * -stPulse * 0.4);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.10, -D * 0.22);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.10, D * 0.22);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.26, F * 0.14, D * (0.24 - stPulse * 0.8));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * 0.34, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.26, -F * 0.14, -D * (0.24 - stPulse * 0.8));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.12, -F * 0.34, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.relaxed = 0.38;
      exprTargets.happy = 0.08;
    } else if (state === "idle_look_around") {
      hipsZ = 0.032;
      const lookScan = Math.sin(elapsed * 1.6) * 0.28;
      this._setBoneTarget(b, "spine", SF * 0.09, lookScan * 0.24, SR * -lookScan * 0.08);
      this._setBoneTarget(b, "head", SF * 0.04, lookScan, SR * lookScan * 0.18);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.52, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.14, -F * 0.14, -D * 1.10);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * 0.52, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.surprised = 0.32;
      exprTargets.happy = 0.08;
    } else if (state === "idle_check_nails") {
      const inspectSway = expressiveWave(tHead * 1.8, 0.3) * 0.05;
      this._setBoneTarget(b, "head", SF * (0.14 + inspectSway * 0.3), 0.14 + inspectSway, SR * 0.10);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.32, -D * 0.88);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * (1.62 + inspectSway * 1.4), 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * (0.24 + inspectSway * 1.2), 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.18);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.30, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = 0.22;
    } else if (state === "idle_hum_dance") {
      const humSway = Math.sin(elapsed * 2.8) * 0.044;
      const bounceH = Math.abs(Math.cos(elapsed * 2.8)) * 0.016;
      hipsX = humSway;
      hipsY = bounceH - 0.008;
      this._setBoneTarget(b, "hips", SF * 0.02, humSway * 1.4, SR * -humSway);
      this._setBoneTarget(b, "spine", SF * -0.02, -humSway * 0.6, SR * humSway * 0.45);
      this._setBoneTarget(b, "head", SF * -0.04, humSway * 0.8, SR * humSway * 0.75);

      this._setBoneTarget(b, "leftUpperArm", RX * (0.10 + humSway * 1.8), F * 0.12, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * (0.55 + Math.max(0, humSway * 3)), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * (0.10 - humSway * 1.8), -F * 0.12, -D * 1.10);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * (0.55 + Math.max(0, -humSway * 3)), 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.28;
      exprTargets.relaxed = 0.20;
    } else if (state === "idle_sleepy_nod" || state === "bostezo") {
      const nodT = Math.sin(elapsed * 1.2);
      const isStartle = nodT > 0.85;
      if (isStartle) {
        this._setBoneTarget(b, "head", SF * -0.10, 0, SR * 0.03);
        exprTargets.surprised = 0.55;
      } else {
        const droop = Math.max(0, -nodT) * 0.26;
        this._setBoneTarget(b, "head", SF * (droop + 0.08), 0, SR * 0.05);
        exprTargets.relaxed = 0.75;
      }
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
    } else if (state === "festejo_paz") {
      const hop = Math.pow(Math.max(0, Math.sin(tCore * 5.0)), 1.6) * 0.048;
      const swayF = expressiveWave(tCore * 2.5, 0.1) * 0.06;
      hipsY = hop;
      this._setBoneTarget(b, "spine", SF * -0.03, swayF * 0.5, SR * swayF * 0.4);
      this._setBoneTarget(b, "head", SF * (-0.04 + hop * 0.6), swayF, SR * (-0.08 + swayF));
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.12);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.28, D * (0.52 - hop * 1.5));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * 1.68, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.28, -D * (0.52 - hop * 1.5));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.68, 0);

      const hasNegiProps =
        this.facialRigProfile?.allMorphs?.has("ネギ左") &&
        this.facialRigProfile?.allMorphs?.has("ネギ右");
      leftHandPreset = hasNegiProps ? "hold_negi" : "peace";
      rightHandPreset = hasNegiProps ? "hold_negi" : "peace";
      exprTargets.happy = 0.72;
      exprTargets.blush = 0.60;
    } else if (isIdle) {
      const idleFloat = organicNoise(tCore * 0.9, 1.8) * 0.018;
      if (this.stanceTransitionTimer > 0) {
        const transNorm = this.stanceTransitionTimer / 0.55;
        const dip = Math.sin(transNorm * Math.PI);
        hipsY -= dip * 0.024;
        this._addBoneTarget(b, "leftLowerLeg", KB * dip * 0.14, 0, 0);
        this._addBoneTarget(b, "rightLowerLeg", KB * dip * 0.14, 0, 0);
      }
      switch (this.currentIdleStance) {
        case 1: {
          // Postura 1: Curiosa/atenta con mano derecha suavemente elevada y cabeza ladeada
          const sway1 = expressiveWave(tTorso * 1.15, 0.7) * 0.035;
          hipsX = -0.015 + coreSwayX * 0.015;
          hipsZ = 0.022 + coreSwayZ * 0.01;
          this._setBoneTarget(b, "hips", SF * 0.035, -0.04 + coreSwayX * 0.08, SR * (0.038 + sway1 * 0.25));
          this._setBoneTarget(b, "spine", SF * (0.045 + chestRise + microSpinePitch), 0.03 + torsoSway * 0.05, SR * (-0.028 - sway1 * 0.15));
          this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), 0.02, SR * (-0.018));
          this._setBoneTarget(b, "neck", SF * (-0.02 - eyeLeadX * 0.3), 0.05 + microHeadTurnY + eyeLeadY * 0.4, SR * (-0.045));
          this._setBoneTarget(
            b,
            "head",
            SF * (-0.02 + headDriftX - eyeLeadX * 0.6 + blinkDip),
            0.10 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            SR * (-0.11 + microHeadTiltZ + sway1 * 0.45)
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * (0.14 + sway1 * 0.4), F * 0.14, D * (1.10 - armClr));
            this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * (0.58 + Math.max(0, sway1)), 0);
            this._setBoneTarget(b, "leftHand", -0.04, F * 0.10, D * 0.08);
            this._setBoneTarget(b, "rightUpperArm", RX * (0.20 + breathWave * 0.04), -F * 0.24, -D * (1.02 - armClr * 0.6 - breathWave * 0.05));
            this._setBoneTarget(b, "rightLowerArm", RX * 0.16, -F * (0.94 + sway1 * 0.8), 0);
            this._setBoneTarget(b, "rightHand", 0.08, -F * 0.16, -D * 0.06);
            this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.02, LO * 0.025);
            this._setBoneTarget(b, "leftUpperLeg", LF * (-0.045), -0.04, LO * 0.035);
            this._setBoneTarget(b, "leftLowerLeg", KB * 0.10, 0, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "shy_point";
          exprTargets.happy = 0.04;
          break;
        }

        case 2: {
          // Postura 2: Contrapposto izquierdo con mano izquierda relajada atrás/cintura y peso suave
          const breatheArc = breathWave * 0.025;
          hipsX = 0.014 + coreSwayX * 0.012;
          hipsY -= 0.008;
          this._setBoneTarget(b, "hips", SF * (-0.01), 0.06, SR * (-0.052));
          this._setBoneTarget(b, "spine", SF * (chestRise * 0.7 + microSpinePitch), -0.04, SR * 0.036);
          this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), -0.02, SR * 0.026);
          this._setBoneTarget(b, "neck", SF * (-eyeLeadX * 0.3), microHeadTurnY + eyeLeadY * 0.4, SR * 0.02);
          this._setBoneTarget(
            b,
            "head",
            SF * (-0.02 + headDriftX - eyeLeadX * 0.6 + blinkDip),
            -0.06 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            SR * (0.065 + microHeadTiltZ)
          );
          this._setBoneTarget(b, "leftShoulder", 0, F * 0.03, D * (-0.06 - breatheArc));
          this._setBoneTarget(b, "rightShoulder", 0, -F * 0.04, -D * (-0.04 - breatheArc));
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * -0.05, F * -0.14, D * (1.06 - armClr * 0.7 + armSwingL * 0.4));
            this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * (0.76 + breatheArc), 0);
            this._setBoneTarget(b, "leftHand", 0.05, F * 0.12, D * 0.06);
            this._setBoneTarget(b, "rightUpperArm", RX * (0.12 + armSwingR), -F * 0.12, -D * (1.15 - armClr));
            this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.42 + breatheArc), 0);
            this._setBoneTarget(b, "leftUpperLeg", LF * (-0.055), -0.05, LO * 0.038);
            this._setBoneTarget(b, "leftLowerLeg", KB * 0.14, 0, 0);
            this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.03, LO * 0.025);
            this._setBoneTarget(b, "rightLowerLeg", KB * 0.04, 0, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.04;
          exprTargets.relaxed = 0.10;
          break;
        }

        case 3: {
          // Postura 3: Contrapposto derecho alegre con balanceo suave de cintura
          const bouncySway = expressiveWave(tCore * 1.35, 2.1) * 0.026;
          hipsX = -0.016 + coreSwayX * 0.012 + bouncySway * 0.35;
          hipsY -= 0.006 - Math.abs(bouncySway) * 0.15;
          this._setBoneTarget(b, "hips", SF * (-0.01), -0.06, SR * (0.050 - bouncySway * 0.3));
          this._setBoneTarget(b, "spine", SF * (chestRise * 0.7 + microSpinePitch), 0.04, SR * (-0.036));
          this._setBoneTarget(b, "chest", SF * (-chestRise * 0.85), 0.02, SR * (-0.026));
          this._setBoneTarget(b, "neck", SF * (-eyeLeadX * 0.3), microHeadTurnY + eyeLeadY * 0.4, SR * (-0.02));
          this._setBoneTarget(
            b,
            "head",
            SF * (-0.02 + headDriftX - eyeLeadX * 0.6 + blinkDip),
            0.06 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            SR * (-0.065 + microHeadTiltZ + bouncySway * 0.5)
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "rightUpperArm", RX * (0.20 + bouncySway * 0.3), -F * 0.24, -D * (1.00 - armClr * 0.6));
            this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (0.98 + bouncySway * 1.2), 0);
            this._setBoneTarget(b, "rightHand", 0.06, -F * 0.14, -D * 0.08);
            this._setBoneTarget(b, "leftUpperArm", RX * (0.10 + armSwingL), F * 0.10, D * (1.23 - armClr));
            this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * 0.38, 0);
            this._setBoneTarget(b, "rightUpperLeg", LF * (-0.055), 0.05, -LO * 0.038);
            this._setBoneTarget(b, "rightLowerLeg", KB * 0.14, 0, 0);
            this._setBoneTarget(b, "leftUpperLeg", LF * 0.02, -0.03, -LO * 0.025);
            this._setBoneTarget(b, "leftLowerLeg", KB * 0.04, 0, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.04;
          break;
        }

        default: {
          // Postura 0: Contrapposto anime clásico con silueta en S, antebrazo izquierdo abierto y balanceo suave
          hipsX = 0.015 + coreSwayX * 0.013;
          hipsZ = 0.014 + coreSwayZ * 0.008;
          this._setBoneTarget(b, "hips", SF * 0.015, 0.06, SR * (-0.050 + idleFloat * 0.3));
          this._setBoneTarget(b, "spine", SF * (chestRise * 0.7 + spineInhalePitch + microSpinePitch), -0.035, SR * 0.038);
          this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), -0.02, SR * 0.028);
          this._setBoneTarget(b, "neck", SF * (-eyeLeadX * 0.25), microHeadTurnY + eyeLeadY * 0.4, SR * 0.03);
          this._setBoneTarget(
            b,
            "head",
            SF * (-0.02 + headDriftX - eyeLeadX * 0.6 + blinkDip),
            -0.04 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            SR * (0.070 + microHeadTiltZ + idleFloat * 0.4)
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * (0.16 + idleFloat * 0.4), F * 0.18, D * (1.18 - armClr * 0.6 - breathWave * 0.04));
            this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * (0.64 + breathWave * 0.08), 0);
            this._setBoneTarget(b, "leftHand", 0.02, F * 0.10, D * 0.09);
            this._setBoneTarget(b, "rightUpperArm", RX * (0.10 + armSwingR), -F * 0.10, -D * (1.23 - armClr));
            this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.40 + Math.max(0, armSwingR)), 0);
            this._setBoneTarget(b, "rightHand", -0.04, -F * 0.08, -D * 0.08);

            if (this.landingFlexAmount > 0.005) {
              const flex = this.landingFlexAmount * 2.2;
              this._setBoneTarget(b, "rightUpperLeg", LF * (0.02 + flex * 0.4), 0.02, LO * 0.03);
              this._setBoneTarget(b, "rightLowerLeg", KB * (0.05 + flex), 0, 0);
              this._setBoneTarget(b, "leftUpperLeg", LF * (-0.055 + flex * 0.4), -0.04, LO * 0.035);
              this._setBoneTarget(b, "leftLowerLeg", KB * (0.13 + flex), 0, 0);
            } else {
              this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.02, LO * 0.03);
              this._setBoneTarget(b, "rightLowerLeg", KB * 0.05, 0, 0);
              this._setBoneTarget(b, "leftUpperLeg", LF * (-0.055), -0.04, LO * 0.035);
              this._setBoneTarget(b, "leftLowerLeg", KB * 0.13, 0, 0);
            }
          }

          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.04;
          exprTargets.relaxed = 0.10;
          break;
        }
      }

      if (this.isRoamMoving) {
        // --- CICLO DE MARCHA BIOMECÁNICA ORGÁNICA CON ANTICIPACIÓN Y FRENADO ---
        const t = THREE.MathUtils.clamp(this.roamProgress, 0, 1);
        const smooth = (edge0, edge1, x) => {
          const u = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
          return u * u * (3 - 2 * u);
        };
        const walkEnvelope = smooth(0.04, 0.22, t) * (1.0 - smooth(0.76, 0.96, t));
        const lookAnticipation = smooth(0.0, 0.20, t) * (1.0 - smooth(0.80, 1.0, t));
        const settleSquash = Math.sin(smooth(0.84, 1.0, t) * Math.PI) * 0.022;

        const totalStrides = Math.max(1.0, (this.roamTotalSteps || 2) / 2);
        const walkPhase = smooth(0.05, 0.92, t) * Math.PI * 2 * totalStrides;

        const phiL = walkPhase;
        const phiR = walkPhase + Math.PI;

        const doubleSupportDrop = Math.abs(Math.sin(walkPhase)) * 0.014;
        const bounceY = (-Math.cos(2 * walkPhase) * 0.022 - doubleSupportDrop) * walkEnvelope - settleSquash;
        hipsY += bounceY;

        const lateralShift = -Math.sin(walkPhase) * 0.020 * walkEnvelope;
        hipsX += lateralShift;

        const pelvisRoll = SR * (Math.sin(walkPhase) * 0.082 * walkEnvelope);
        const pelvisYaw = -Math.cos(walkPhase) * 0.11 * walkEnvelope;
        const pelvisPitch = SF * (-Math.sin(2 * walkPhase) * 0.022 * walkEnvelope);

        this._addBoneTarget(b, "hips", pelvisPitch, pelvisYaw, pelvisRoll);
        this._addBoneTarget(b, "spine", SF * 0.048 * walkEnvelope, -pelvisYaw * 0.72, -pelvisRoll * 0.65);
        this._addBoneTarget(b, "chest", SF * 0.028 * walkEnvelope, -pelvisYaw * 0.48, -pelvisRoll * 0.42);

        const headBob = -bounceY * 1.9;
        const moveDir = Math.sign(this.roamTargetX - this.roamStartX) || 1;
        const headLeadTurn = moveDir * 0.16 * lookAnticipation + moveDir * 0.24 * walkEnvelope;
        this._addBoneTarget(b, "neck", SF * (headBob * 0.35), headLeadTurn * 0.42, -pelvisRoll * 0.28);
        this._addBoneTarget(b, "head", SF * (headBob * 0.62), headLeadTurn * 0.58, -pelvisRoll * 0.18);

        const stepCurve = (phi) => {
          const swingSin = Math.sin(phi);
          const forwardSwing = Math.max(0, swingSin);
          const backStance = Math.max(0, -swingSin);
          const thigh = LF * ((forwardSwing * 0.50 - backStance * 0.32) * walkEnvelope);
          const kneeSwing = Math.max(0, Math.sin(phi - 0.50)) * 0.94 * walkEnvelope;
          const kneeStance = (0.06 + backStance * 0.10) * walkEnvelope + settleSquash * 5.5;
          const knee = KB * (kneeSwing + kneeStance);
          const ankle = FT * ((-Math.sin(phi) * 0.22 + Math.cos(phi) * 0.18) * walkEnvelope);
          return { thigh, knee, ankle };
        };

        const legL = stepCurve(phiL);
        const legR = stepCurve(phiR);

        this._setBoneTarget(b, "leftUpperLeg", legL.thigh, -0.03, -pelvisRoll * 0.30 + LO * 0.015);
        this._setBoneTarget(b, "leftLowerLeg", legL.knee, 0, 0);
        this._setBoneTarget(b, "leftFoot", legL.ankle, 0, -pelvisRoll * 0.52);

        this._setBoneTarget(b, "rightUpperLeg", legR.thigh, 0.03, pelvisRoll * 0.30 - LO * 0.015);
        this._setBoneTarget(b, "rightLowerLeg", legR.knee, 0, 0);
        this._setBoneTarget(b, "rightFoot", legR.ankle, 0, pelvisRoll * 0.52);

        const armSwingL = Math.sin(phiR) * 0.36 * walkEnvelope;
        const armSwingR = Math.sin(phiL) * 0.36 * walkEnvelope;
        const elbowLagL = Math.max(0, Math.sin(phiR - 0.50)) * 0.42 * walkEnvelope;
        const elbowLagR = Math.max(0, Math.sin(phiL - 0.50)) * 0.42 * walkEnvelope;
        const wristFlopL = -Math.cos(phiR) * 0.18 * walkEnvelope;
        const wristFlopR = -Math.cos(phiL) * 0.18 * walkEnvelope;

        this._setBoneTarget(b, "leftUpperArm", RX * (0.10 + armSwingL), F * 0.08, D * (1.16 + armSwingL * 0.14));
        this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * (0.36 + elbowLagL), 0);
        this._setBoneTarget(b, "leftHand", wristFlopL, F * 0.06, D * 0.08);

        this._setBoneTarget(b, "rightUpperArm", RX * (0.10 + armSwingR), -F * 0.08, -D * (1.16 + armSwingR * 0.14));
        this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.36 + elbowLagR), 0);
        this._setBoneTarget(b, "rightHand", wristFlopR, -F * 0.06, -D * 0.08);

        exprTargets.happy = Math.max(exprTargets.happy, 0.10 * walkEnvelope);
        exprTargets.relaxed = Math.max(exprTargets.relaxed, 0.24 * walkEnvelope);
      }
    } else if (state === "escuchando") {
      const nod = asymmetricPulse(tHead * 2.8, 0.4) * 0.072;
      const swayL = expressiveWave(tCore * 1.2, 0.6) * 0.015;
      hipsX = -0.016 + coreSwayX * 0.012 + swayL;
      hipsY = 0.010 + Math.sin(tCore * 2.1) * 0.008;
      hipsZ = 0.024;

      this._setBoneTarget(b, "hips", SF * 0.035, -0.06, SR * 0.03);
      this._setBoneTarget(b, "spine", SF * (0.06 + chestRise), -0.03, SR * -0.022);
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.7), -0.02, SR * -0.012);
      this._setBoneTarget(b, "neck", SF * (0.02 + nod * 0.38), -0.04, SR * -0.02);
      this._setBoneTarget(b, "head", SF * (0.025 + nod * 0.74), -0.05 + headDriftY * 0.5, SR * (-0.085 + swayL));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.05, -D * 0.06);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.05, D * 0.06);
      this._setBoneTarget(b, "rightUpperArm", RX * (0.18 + swayL), -F * 0.18, -D * 1.05);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.14, -F * (0.72 + Math.abs(nod) * 1.2), 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.50, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.06;
      exprTargets.relaxed = 0.18;
    } else if (state === "pensando" || state === "pensando_arquitectura") {
      const thinkTap = expressiveWave(tHands * 2.8, 1.1) * 0.06;
      const torsoRock = expressiveWave(tTorso * 0.9, 3.3) * 0.035;
      hipsX = 0.028 + torsoRock * 0.35;
      hipsY = -0.012 + Math.abs(torsoRock) * 0.2;

      this._setBoneTarget(b, "hips", SF * -0.02, 0.11, SR * (-0.055 - torsoRock * 0.3));
      this._setBoneTarget(b, "spine", SF * (-0.03 + chestRise), 0.05, SR * 0.04);
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), 0.03, SR * 0.025);
      this._setBoneTarget(b, "neck", SF * -0.04, 0.05, SR * 0.05);
      this._setBoneTarget(b, "head", SF * (-0.09 + torsoRock * 0.6), 0.14 + torsoRock, SR * (0.16 + torsoRock * 0.6));

      const chinIK = this._solveArmFaceIK(0.28, -0.52, 0.92);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.10, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * chinIK.shoulderPitchRX, -F * chinIK.shoulderFwdF, -D * chinIK.shoulderSideD);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * clamp(chinIK.elbowBendF + thinkTap * 0.5, 1.20, 2.25), 0);
      this._setBoneTarget(b, "rightHand", 0.18 + thinkTap, F * 0.18, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.16, F * 0.34, D * 1.04);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.15, F * 1.05, 0);

      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.05), -0.05, LO * 0.035);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.12, 0, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "shy_point";
      exprTargets.relaxed = 0.18;
      exprTargets.surprised = 0.12;
      exprTargets.happy = 0.0;
    } else if (state === "confundido" || state === "confundida") {
      const shrugWave = expressiveWave(tTorso * 2.2, 0.5) * 0.055;
      hipsX = -0.020 + shrugWave * 0.25;
      hipsY = -0.010;

      this._setBoneTarget(b, "hips", 0, -0.08, SR * 0.035);
      this._setBoneTarget(b, "spine", SF * 0.02, -0.04, SR * (-0.025 + shrugWave * 0.35));
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), 0, SR * -0.02);
      this._setBoneTarget(b, "neck", SF * 0.02, -0.04, SR * -0.08);
      this._setBoneTarget(b, "head", SF * 0.04, -0.08, SR * (-0.24 + shrugWave * 1.2));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * (0.14 + Math.max(0, shrugWave)));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * (0.14 + Math.max(0, shrugWave)));

      this._setBoneTarget(b, "leftUpperArm", RX * 0.20, F * 0.24, D * 0.88);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.25, F * (1.28 + shrugWave * 1.4), 0);
      this._setBoneTarget(b, "leftHand", 0.24, F * 0.35, -D * 0.12);

      this._setBoneTarget(b, "rightUpperArm", RX * 0.20, -F * 0.24, -D * 0.88);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.25, -F * (1.28 + shrugWave * 1.4), 0);
      this._setBoneTarget(b, "rightHand", 0.24, -F * 0.35, D * 0.12);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 0.65;
      exprTargets.sad = 0.18;
      exprTargets.relaxed = 0.08;
    } else if (state === "celebrando" || state === "alegre" || state === "victoria") {
      const hopPhase = tCore * 4.4;
      const hop = Math.pow(Math.max(0, Math.sin(hopPhase)), 1.6) * 0.045;
      const sway = expressiveWave(tCore * 2.2, 0.2);
      const armCheer = expressiveWave(tHands * 4.4, 0.8) * 0.15;

      hipsX = sway * 0.030;
      hipsY = hop - 0.008;

      this._setBoneTarget(b, "hips", SF * 0.02, sway * 0.10, SR * (-sway * 0.065));
      this._setBoneTarget(b, "spine", SF * -0.045, -sway * 0.05, SR * (sway * 0.05));
      this._setBoneTarget(b, "chest", SF * (-0.05 - chestRise * 0.8), 0, SR * sway * 0.03);
      this._setBoneTarget(b, "neck", SF * -0.04, sway * 0.04, SR * sway * 0.03);
      this._setBoneTarget(b, "head", SF * (-0.06 + hop * 0.6), sway * 0.09, SR * sway * 0.10);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * (0.12 + hop * 1.5));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * (0.12 + hop * 1.5));

      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.28, D * (0.46 - armCheer));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.62 + armCheer), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.28, -D * (0.46 + armCheer));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.62 - armCheer), 0);

      const kneeSquash = Math.max(0, 0.025 - hop) * 3.0;
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.04 - kneeSquash), -0.04, LO * sway * 0.035);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.04 - kneeSquash), 0.04, LO * sway * 0.035);
      this._setBoneTarget(b, "leftLowerLeg", KB * (0.09 + kneeSquash * 1.7), 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * (0.09 + kneeSquash * 1.7), 0, 0);

      const hasNegiProps =
        this.facialRigProfile?.allMorphs?.has("ネギ左") &&
        this.facialRigProfile?.allMorphs?.has("ネギ右");
      leftHandPreset = hasNegiProps ? "hold_negi" : "peace";
      rightHandPreset = hasNegiProps ? "hold_negi" : "peace";
      exprTargets.happy = 0.72;
      exprTargets.relaxed = 0.42;
      exprTargets.blush = 0.65;
    } else if (state === "timida" || state === "apenada") {
      // Pose tímida clásica: hombros recogidos, rodillas adentro y dedos índices tocándose en el pecho
      const shySway = expressiveWave(tCore * 1.5, 0.3);
      const pokeTap = expressiveWave(tHands * 5.0, 0.2) * 0.075;

      hipsX = shySway * 0.020;
      hipsY = -0.016 + breathWave * 0.006;
      hipsZ = -0.018;

      this._setBoneTarget(b, "hips", SF * 0.03, shySway * 0.05, SR * (-shySway * 0.04));
      this._setBoneTarget(b, "spine", SF * 0.075, -shySway * 0.03, SR * shySway * 0.035);
      this._setBoneTarget(b, "chest", SF * 0.05, 0, 0);
      this._setBoneTarget(b, "neck", SF * 0.06, 0.04, SR * -0.04);
      this._setBoneTarget(b, "head", SF * 0.15, 0.08 + shySway * 0.05, SR * (-0.12 + shySway * 0.05));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.14, -D * 0.14);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.14, D * 0.14);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.34, F * 0.44, D * 0.94);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.24, F * clamp(1.76 * reachScale + pokeTap, 1.38, 1.98), 0);
      this._setBoneTarget(b, "leftHand", 0.16, F * 0.34, -D * (0.16 + pokeTap * 0.6));

      this._setBoneTarget(b, "rightUpperArm", RX * 0.34, -F * 0.44, -D * 0.94);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.24, -F * clamp(1.76 * reachScale - pokeTap, 1.38, 1.98), 0);
      this._setBoneTarget(b, "rightHand", 0.16, -F * 0.34, D * (0.16 - pokeTap * 0.6));

      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.05), 0.13, LO * -0.035);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.05), -0.13, LO * 0.035);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.12, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.12, 0, 0);

      leftHandPreset = "shy_point";
      rightHandPreset = "shy_point";
      exprTargets.blush = 1.0;
      exprTargets.happy = 0.08;
      exprTargets.relaxed = 0.20;
    } else if (state === "tsundere") {
      // Pose "B-BAKA...": brazos cruzados sobre el pecho y mirada volteada con rubor
      const puff = expressiveWave(tCore * 2.1, 0.4) * 0.026;
      hipsX = -0.030 + puff * 0.3;
      hipsY = 0.006 + Math.abs(puff) * 0.3;
      this._setBoneTarget(b, "hips", SF * 0.02, -0.11, SR * (0.052 + puff * 0.4));
      this._setBoneTarget(b, "spine", SF * (-0.05 - Math.max(0, puff)), 0.10, SR * -0.04);
      this._setBoneTarget(b, "chest", SF * (-0.04 - chestRise), 0.08, SR * 0.025);
      this._setBoneTarget(b, "neck", SF * -0.04, -0.18, SR * -0.09);
      this._setBoneTarget(b, "head", SF * (-0.11 - puff * 0.5), -0.34 + puff * 0.7, SR * (-0.15 + puff));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.12, -D * 0.12);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.12, D * 0.12);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.42, F * 0.60, D * 0.80);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.26, F * clamp(1.80 - puff * 0.8, 1.55, 1.98), 0);
      this._setBoneTarget(b, "leftHand", 0.12, F * 0.16, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.34, -F * 0.64, -D * 0.78);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * clamp(1.86 + puff * 0.8, 1.58, 2.02), 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.16, 0);

      // Peso marcado en pierna derecha, pierna izquierda ligeramente adelantada en rechazo
      this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.04, LO * 0.03);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.05, 0, 0);
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.06), -0.06, LO * 0.05);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.14, 0, 0);

      leftHandPreset = "grab_cloth";
      rightHandPreset = "fist";
      exprTargets.angry = 0.88;
      exprTargets.blush = 1.0;
    } else if (state === "puchero") {
      // Pose "ぷん": inclinada adelante con ambos puños firmes en la cintura y puchero indignado
      const huff = expressiveWave(tCore * 2.8, 0.3) * 0.035;
      hipsX = huff * 0.25;
      hipsY = -0.018 + Math.abs(huff) * 0.2;
      hipsZ = -0.02;

      this._setBoneTarget(b, "hips", SF * 0.08, huff * 0.4, SR * -huff * 0.3);
      this._setBoneTarget(b, "spine", SF * (0.14 + Math.max(0, huff) * 0.5), 0, SR * huff * 0.3);
      this._setBoneTarget(b, "chest", SF * (0.06 + chestRise), 0, 0);
      this._setBoneTarget(b, "neck", SF * -0.04, 0, 0);
      this._setBoneTarget(b, "head", SF * (-0.12 - huff * 0.4), huff * 0.6, SR * (-0.08 + huff));

      this._setBoneTarget(b, "leftShoulder", 0, -F * 0.06, -D * (0.14 + Math.abs(huff)));
      this._setBoneTarget(b, "rightShoulder", 0, F * 0.06, D * (0.14 + Math.abs(huff)));
      this._setBoneTarget(b, "leftUpperArm", RX * -0.08, F * -0.24, D * 0.86);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.16, F * clamp(1.56 * reachScale, 1.25, 1.82), 0);
      this._setBoneTarget(b, "leftHand", 0.06, F * 0.12, -D * 0.20);
      this._setBoneTarget(b, "rightUpperArm", RX * -0.08, F * 0.24, -D * 0.86);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.16, -F * clamp(1.56 * reachScale, 1.25, 1.82), 0);
      this._setBoneTarget(b, "rightHand", 0.06, -F * 0.12, D * 0.20);

      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.06), -0.06, LO * 0.065);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.06), 0.06, LO * -0.065);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.13, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.13, 0, 0);

      leftHandPreset = "fist";
      rightHandPreset = "fist";
      exprTargets.angry = 0.96;
      exprTargets.blush = 0.88;
    } else if (state === "tehepero") {
      const teheWave = expressiveWave(tCore * 2.6, 0.2) * 0.04;
      hipsX = -0.032 + teheWave * 0.35;
      hipsY = -0.012 + Math.abs(teheWave) * 0.25;
      this._setBoneTarget(b, "hips", SF * 0.02, -0.04, SR * (0.045 + teheWave * 0.4));
      this._setBoneTarget(b, "spine", SF * 0.03, 0.03, SR * -0.035);
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.7), 0.02, SR * -0.02);
      this._setBoneTarget(b, "neck", SF * -0.03, -0.04, SR * 0.08);
      this._setBoneTarget(b, "head", SF * -0.05, -0.05, SR * (0.24 + teheWave * 1.1));

      const templeIK = this._solveArmFaceIK(0.75, 0.22, 0.65);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12);
      this._setBoneTarget(b, "rightUpperArm", RX * templeIK.shoulderPitchRX, -F * (templeIK.shoulderFwdF * 0.85), -D * clamp(templeIK.shoulderSideD * 0.88, 0.28, 0.72));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * clamp(templeIK.elbowBendF + teheWave * 1.2, 1.30, 2.25), 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.20, D * (0.15 + teheWave * 1.8));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.02, -D * 0.02);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.18);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.38, 0);
      this._setBoneTarget(b, "leftHand", -0.04, F * 0.06, D * 0.04);

      this._setBoneTarget(b, "leftUpperLeg", LF * 0.02, -0.04, LO * -0.03);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.04), 0.07, LO * 0.045);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.11, 0, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "peace";
      exprTargets.blush = 0.65;
    } else if (state === "smug" || state === "niyari") {
      // Pose pícara: cadera ladeada, brazo izquierdo atrás en cintura y mano derecha cubriendo risa en la boca
      const smugRock = expressiveWave(tCore * 1.7, 0.5) * 0.032;
      const laughBob = Math.sin(tHead * 7.5) * 0.015;
      hipsX = 0.030 + smugRock * 0.4;
      hipsY = -0.008;
      this._setBoneTarget(b, "hips", SF * 0.04, 0.08, SR * (-0.055 + smugRock * 0.5));
      this._setBoneTarget(b, "spine", SF * (0.06 + laughBob * 0.5), -0.05, SR * 0.04);
      this._setBoneTarget(b, "chest", SF * (0.04 - chestRise * 0.6), -0.02, SR * 0.03);
      this._setBoneTarget(b, "neck", SF * -0.04, 0.08, SR * -0.05);
      this._setBoneTarget(b, "head", SF * (-0.06 - laughBob), 0.12, SR * (-0.11 + smugRock * 1.1));

      const mouthIK = this._solveArmFaceIK(0.16, -0.45, 0.96);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.10);
      this._setBoneTarget(b, "rightUpperArm", RX * mouthIK.shoulderPitchRX, -F * mouthIK.shoulderFwdF, -D * clamp(mouthIK.shoulderSideD * 0.92, 0.34, 0.80));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * clamp(mouthIK.elbowBendF + smugRock * 1.2, 1.35, 2.22), 0);
      this._setBoneTarget(b, "rightHand", 0.14, -F * 0.22, D * (0.16 + laughBob));

      this._setBoneTarget(b, "leftShoulder", 0, -F * 0.06, -D * 0.08);
      this._setBoneTarget(b, "leftUpperArm", RX * -0.12, F * -0.32, D * 0.88);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.14, F * clamp(1.60 * reachScale, 1.28, 1.86), 0);
      this._setBoneTarget(b, "leftHand", 0.08, F * 0.12, -D * 0.18);

      // Apoyo asimétrico en cadera derecha con rodilla izquierda suelta
      this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.04, LO * -0.035);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.04, 0, 0);
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.05), -0.06, LO * 0.055);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.14, 0, 0);

      leftHandPreset = "fist";
      rightHandPreset = "cover_mouth";
      exprTargets.happy = 0.65;
      exprTargets.relaxed = 0.55;
      exprTargets.blush = 0.45;
    } else if (state === "deredere" || state === "enamorada") {
      const loveSway = expressiveWave(tCore * 2.1, 0.2) * 0.036;
      hipsX = loveSway;
      hipsY = Math.sin(tCore * 4.2) * 0.012;
      this._setBoneTarget(b, "hips", SF * 0.02, loveSway * 0.8, SR * (-loveSway * 0.4));
      this._setBoneTarget(b, "spine", SF * 0.03, 0, SR * (loveSway * 0.5));
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.8), 0, 0);
      this._setBoneTarget(b, "neck", SF * 0.02, 0, SR * (loveSway * 0.6));
      this._setBoneTarget(b, "head", SF * 0.04, 0, SR * (loveSway * 1.4 + 0.09));

      const loveIK = this._solveArmFaceIK(0.42, -0.42, 0.85);
      this._setBoneTarget(b, "leftUpperArm", RX * loveIK.shoulderPitchRX, F * (loveIK.shoulderFwdF * 0.72), D * clamp(loveIK.shoulderSideD * 1.1, 0.44, 0.86));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.20, F * clamp(loveIK.elbowBendF * 0.86 + Math.max(0, loveSway) * 1.5, 1.15, 2.05), 0);
      this._setBoneTarget(b, "leftHand", 0.12, F * 0.18, -D * 0.10);
      this._setBoneTarget(b, "rightUpperArm", RX * loveIK.shoulderPitchRX, -F * (loveIK.shoulderFwdF * 0.72), -D * clamp(loveIK.shoulderSideD * 1.1, 0.44, 0.86));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * clamp(loveIK.elbowBendF * 0.86 + Math.max(0, -loveSway) * 1.5, 1.15, 2.05), 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.18, D * 0.10);

      leftHandPreset = "shy_point";
      rightHandPreset = "shy_point";
      exprTargets.happy = 0.70;
      exprTargets.blush = 1.0;
    } else if (state === "shock_anime" || state === "nani") {
      const shockTremor = Math.sin(tCore * 24.0) * 0.010;
      hipsZ = -0.06;
      this._setBoneTarget(b, "hips", SF * -0.04, 0, 0);
      this._setBoneTarget(b, "spine", SF * -0.14, 0, SR * shockTremor);
      this._setBoneTarget(b, "chest", SF * -0.08, 0, 0);
      this._setBoneTarget(b, "neck", SF * -0.04, 0, 0);
      this._setBoneTarget(b, "head", SF * -0.06, shockTremor * 1.8, 0);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.14, -D * 0.18);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.14, D * 0.18);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.38, D * 0.65);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.22, F * 1.35, 0);
      this._setBoneTarget(b, "leftHand", -0.18, F * 0.10, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.38, -D * 0.65);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * 1.35, 0);
      this._setBoneTarget(b, "rightHand", -0.18, -F * 0.10, 0);

      // Postura de impacto anclada: rodillas flexionadas y pies ligeramente abiertos
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.08), -0.06, LO * 0.06);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.08), 0.06, LO * -0.06);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.18, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.18, 0, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 1.0;
    } else if (state === "nya_cat" || state === "nya") {
      const catSway = expressiveWave(tCore * 3.2, 0.2) * 0.032;
      const pawBobL = Math.max(0, Math.sin(tHands * 6.4)) * 0.14;
      const pawBobR = Math.max(0, -Math.sin(tHands * 6.4)) * 0.14;
      hipsX = catSway;
      hipsY = Math.abs(catSway) * 0.3;
      this._setBoneTarget(b, "hips", 0, catSway * 0.8, SR * -catSway * 0.5);
      this._setBoneTarget(b, "spine", SF * 0.03, 0, SR * -catSway * 0.4);
      this._setBoneTarget(b, "head", SF * 0.02, 0, SR * (catSway * 1.6 + 0.10));

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * 0.10);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.10);
      this._setBoneTarget(b, "leftUpperArm", RX * (0.28 + pawBobL * 0.35), F * 0.34, D * 0.62);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.22, F * (1.70 + pawBobL), 0);
      this._setBoneTarget(b, "leftHand", 0.48 + pawBobL * 0.6, F * 0.15, D * 0.12);
      this._setBoneTarget(b, "rightUpperArm", RX * (0.28 + pawBobR * 0.35), -F * 0.34, -D * 0.62);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * (1.70 + pawBobR), 0);
      this._setBoneTarget(b, "rightHand", 0.48 + pawBobR * 0.6, -F * 0.15, -D * 0.12);

      // Rebote felino elástico en rodillas y tobillos
      const catBounce = Math.abs(catSway) * 1.4;
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.05 - catBounce), 0.05, LO * 0.03);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.05 - catBounce), -0.05, LO * -0.03);
      this._setBoneTarget(b, "leftLowerLeg", KB * (0.12 + catBounce * 1.6), 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * (0.12 + catBounce * 1.6), 0, 0);

      leftHandPreset = "cat_paw";
      rightHandPreset = "cat_paw";
      exprTargets.happy = 0.58;
      exprTargets.blush = 0.60;
    } else if (state === "llorar" || state === "berrinche") {
      const sob = expressiveWave(tCore * 3.8, 0.2) * 0.018;
      hipsY = sob * 0.45;
      this._setBoneTarget(b, "spine", SF * (0.08 + sob * 0.5), 0, SR * (Math.sin(tCore * 2.0) * 0.025));
      this._setBoneTarget(b, "neck", SF * 0.06, 0, 0);
      this._setBoneTarget(b, "head", SF * (0.14 + sob * 0.9), 0, 0);

      const eyeIK = this._solveArmFaceIK(0.42, 0.05, 0.78);
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.12, -D * (0.20 + sob));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.12, D * (0.20 + sob));
      this._setBoneTarget(b, "leftUpperArm", RX * eyeIK.shoulderPitchRX, F * eyeIK.shoulderFwdF, D * clamp(eyeIK.shoulderSideD * 0.92, 0.34, 0.78));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.25, F * clamp(eyeIK.elbowBendF + Math.max(0, sob) * 3, 1.20, 2.22), 0);
      this._setBoneTarget(b, "leftHand", -0.20, -F * 0.22, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * eyeIK.shoulderPitchRX, -F * eyeIK.shoulderFwdF, -D * clamp(eyeIK.shoulderSideD * 0.92, 0.34, 0.78));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.25, -F * clamp(eyeIK.elbowBendF + Math.max(0, -sob) * 3, 1.20, 2.22), 0);
      this._setBoneTarget(b, "rightHand", -0.20, F * 0.22, 0);

      leftHandPreset = "fist";
      rightHandPreset = "fist";
      exprTargets.sad = 1.0;
      exprTargets.blush = 0.65;
    } else if (state === "explicando" || state === "senalar") {
      const phraseWaveR = expressiveWave(tHands * 2.4, 0.0);
      const phraseWaveL = expressiveWave(tHands * 1.9, 2.2);
      const liftR = Math.max(0, phraseWaveR);
      const liftL = Math.max(0, -phraseWaveL) * 0.72;

      hipsX = phraseWaveR * 0.020;
      hipsZ = 0.015;

      this._setBoneTarget(b, "hips", SF * 0.02, 0.07 + phraseWaveR * 0.04, SR * -0.03);
      this._setBoneTarget(b, "spine", SF * (0.035 + chestRise), 0.04, SR * 0.02);
      this._setBoneTarget(b, "chest", SF * (-chestRise * 0.7), 0.03, SR * 0.01);
      this._setBoneTarget(b, "head", SF * (-0.03 + liftR * 0.05), 0.06 + phraseWaveR * 0.05, SR * (-0.04 + phraseWaveL * 0.05));

      this._setBoneTarget(b, "rightShoulder", 0, -F * (0.06 + liftR * 0.06), D * (0.04 + liftR * 0.06));
      this._setBoneTarget(
        b,
        "rightUpperArm",
        RX * (0.30 + liftR * 0.18),
        -F * (0.24 + liftR * 0.14),
        -D * (0.70 - liftR * 0.12)
      );
      this._setBoneTarget(b, "rightLowerArm", RX * (0.22 + liftR * 0.15), -F * (1.34 + liftR * 0.25), 0);
      this._setBoneTarget(b, "rightHand", 0.14 + liftR * 0.10, -F * 0.28, D * (phraseWaveR * 0.12));

      this._setBoneTarget(
        b,
        "leftUpperArm",
        RX * (0.16 + liftL * 0.14),
        F * (0.16 + liftL * 0.12),
        D * (1.06 - liftL * 0.12)
      );
      this._setBoneTarget(b, "leftLowerArm", RX * 0.14, F * (0.60 + liftL * 0.45), 0);

      leftHandPreset = "relaxed";
      rightHandPreset = state === "senalar" ? "point" : "wave_open";
      exprTargets.happy = 0.10;
      exprTargets.relaxed = 0.12;
    } else if (state === "asentir") {
      const nodPulse = asymmetricPulse(tHead * 4.4, 0.2);
      const downNod = Math.max(0, nodPulse) * 0.24;
      hipsY = 0.008 - downNod * 0.04;

      this._setBoneTarget(b, "spine", SF * (downNod * 0.24 + chestRise), 0, 0);
      this._setBoneTarget(b, "chest", SF * (downNod * 0.28 - chestRise * 0.6), 0, 0);
      this._setBoneTarget(b, "neck", SF * (downNod * 0.42), 0, 0);
      this._setBoneTarget(b, "head", SF * (downNod * 0.72 - 0.03), 0, SR * -0.04);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.16, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * (0.52 + downNod * 0.4), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.14, -F * 0.16, -D * 1.10);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.12, -F * (0.52 + downNod * 0.4), 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "thumbs_up";
      exprTargets.happy = 0.22;
      exprTargets.relaxed = 0.15;
      exprTargets.blush = 0.35;
    } else if (state === "negar") {
      const shake = expressiveWave(tHead * 5.0, 0.0) * 0.22;
      const handWag = expressiveWave(tHands * 6.8, 0.6) * 0.28;

      this._setBoneTarget(b, "spine", SF * 0.02, -shake * 0.16, 0);
      this._setBoneTarget(b, "neck", 0, shake * 0.38, 0);
      this._setBoneTarget(b, "head", SF * -0.02, shake * 0.68, SR * shake * 0.14);

      this._setBoneTarget(b, "rightUpperArm", RX * 0.26, -F * 0.28, -D * 0.68);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 1.48, 0);
      this._setBoneTarget(b, "rightHand", 0.08, -F * 0.15, handWag);

      leftHandPreset = "relaxed";
      rightHandPreset = "wave_open";
      exprTargets.sad = 0.18;
      exprTargets.surprised = 0.14;
      exprTargets.relaxed = 0.25;
    } else if (state === "programando" || state === "navegando_web") {
      const typeL = expressiveWave(tHands * 5.2, 0.0) * 0.09;
      const typeR = expressiveWave(tHands * 5.2, 1.9) * 0.09;
      const scanX = expressiveWave(tHead * 1.4, 0.5) * 0.11;
      hipsZ = 0.020;

      this._setBoneTarget(b, "hips", SF * 0.04, 0, 0);
      this._setBoneTarget(b, "spine", SF * (0.08 + chestRise), 0, 0);
      this._setBoneTarget(b, "chest", SF * (0.05 - chestRise * 0.6), 0, 0);
      this._setBoneTarget(b, "neck", SF * 0.06, scanX * 0.35, 0);
      this._setBoneTarget(b, "head", SF * 0.14, scanX, SR * scanX * 0.22);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.05);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.05);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.22, D * 0.92);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.18 + typeL), 0);
      this._setBoneTarget(b, "leftHand", 0.16, F * 0.10, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.22, -D * 0.92);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.18 + typeR), 0);
      this._setBoneTarget(b, "rightHand", 0.16, -F * 0.10, 0);
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.04), -0.04, LO * 0.03);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.04), 0.04, LO * -0.03);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.09, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.09, 0, 0);

      leftHandPreset = Math.sin(tHands * 6.5) > 0.2 ? "hold_skirt" : "relaxed";
      rightHandPreset = Math.cos(tHands * 7.2) > 0.2 ? "hold_skirt" : "relaxed";
    } else if (state === "alerta_sistema") {
      const alertWave = expressiveWave(tTorso * 5.8, 0.0) * 0.06;
      hipsY = 0.015;
      this._setBoneTarget(b, "spine", SF * -0.04, 0, SR * alertWave * 0.4);
      this._setBoneTarget(b, "head", SF * -0.05, alertWave, SR * alertWave * 0.5);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.48, -F * 0.15, -D * 0.72);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 1.18, 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.12, F * 0.10, D * (1.10 - armClr));
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.06), -0.04, LO * 0.04);
      this._setBoneTarget(b, "rightUpperLeg", LF * 0.02, 0.04, LO * -0.04);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.12, 0, 0);
      rightHandPreset = "fist";
      leftHandPreset = "relaxed";
      exprTargets.surprised = 0.65;
      exprTargets.angry = 0.20;
    } else if (state === "modo_gaming_dormida" || state === "dormida") {
      const sleepBreath = Math.sin(tCore * 1.15);
      const drowsyNod = Math.max(0, Math.sin(tCore * 0.45)) * 0.04;
      hipsX = 0.015;
      hipsY = -0.022 + sleepBreath * 0.006;
      this._setBoneTarget(b, "hips", SF * 0.02, 0.03, SR * -0.03);
      this._setBoneTarget(b, "spine", SF * (0.08 + sleepBreath * 0.03), 0, SR * 0.02);
      this._setBoneTarget(b, "chest", SF * (0.06 + sleepBreath * 0.025), 0, SR * 0.01);
      this._setBoneTarget(b, "neck", SF * 0.12, 0, SR * 0.04);
      this._setBoneTarget(b, "head", SF * (0.26 + drowsyNod + sleepBreath * 0.035), 0.04, SR * 0.09);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.06, F * 0.06, D * Math.max(0.88, 1.22 - armClr));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.28, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.06, -F * 0.06, -D * Math.max(0.88, 1.22 - armClr));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.06, -F * 0.28, 0);
      this._setBoneTarget(b, "leftUpperLeg", LF * (-0.04), -0.03, LO * 0.02);
      this._setBoneTarget(b, "rightUpperLeg", LF * (-0.04), 0.03, LO * -0.02);
      this._setBoneTarget(b, "leftLowerLeg", KB * 0.09, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", KB * 0.09, 0, 0);
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = 0.55;
    }

    // --- CAPA 3: CAPA ADITIVA PROSÓDICA DE HABLA (multifrase expresiva) ---
    const isSpeakingActive = smoothLevel > 0.03 || state === "hablando";
    if (isSpeakingActive && !this.isDragging && state !== "modo_gaming_dormida" && state !== "dormida" && state !== "caida_equilibrio") {
      const voiceIntensity = clamp(smoothLevel * 2.0, state === "hablando" ? 0.34 : 0.0, 1.0);
      const phraseSelector = Math.sin(tTorso * 0.95);
      const onsetAccent = this.speakOnsetPulse || 0;
      const cadenceA = expressiveWave(tTorso * 2.9, 0.4) * voiceIntensity;
      const cadenceB = (asymmetricPulse(tHead * 3.6, 1.7) + onsetAccent * 0.42) * voiceIntensity;
      const leadR = (0.55 + 0.45 * Math.max(0, phraseSelector));
      const leadL = (0.40 + 0.45 * Math.max(0, -phraseSelector));
      const handBeatR = (Math.max(0, expressiveWave(tHands * 3.1, 0.9)) + onsetAccent * 0.32) * voiceIntensity * leadR;
      const handBeatL = (Math.max(0, expressiveWave(tHands * 2.7, 3.1)) + onsetAccent * 0.24) * voiceIntensity * leadL;

      hipsX += cadenceA * 0.018;
      hipsY += Math.abs(cadenceB) * 0.012;
      hipsZ += voiceIntensity * 0.014;

      this._addBoneTarget(b, "hips", SF * 0.015 * voiceIntensity, cadenceA * 0.065, SR * -cadenceA * 0.032);
      this._addBoneTarget(b, "spine", SF * (0.03 * voiceIntensity + cadenceB * 0.025), cadenceA * 0.055, SR * cadenceA * 0.025);
      this._addBoneTarget(b, "chest", SF * (0.02 * voiceIntensity + Math.abs(cadenceB) * 0.025), cadenceA * 0.035, 0);
      this._addBoneTarget(b, "neck", SF * (cadenceB * 0.045), cadenceA * 0.045, SR * -cadenceA * 0.035);
      this._addBoneTarget(
        b,
        "head",
        SF * (cadenceB * 0.085 - 0.025 * voiceIntensity),
        organicNoise(tHead * 1.6, 9.1) * 0.095 * voiceIntensity,
        SR * cadenceA * 0.085
      );

      const armFreedom = (state === "hablando" || isIdle) ? 1.0 : 0.32;
      this._addBoneTarget(b, "rightShoulder", 0, -F * 0.06 * handBeatR * armFreedom, -D * 0.06 * handBeatR * armFreedom);
      this._addBoneTarget(
        b,
        "rightUpperArm",
        RX * (0.20 + handBeatR * 0.24) * armFreedom,
        -F * (0.18 + handBeatR * 0.16) * armFreedom,
        D * (0.24 + handBeatR * 0.20) * armFreedom
      );
      this._addBoneTarget(
        b,
        "rightLowerArm",
        RX * 0.18 * handBeatR * armFreedom,
        -F * (0.62 + handBeatR * 0.48) * armFreedom,
        0
      );
      this._addBoneTarget(b, "rightHand", 0.14 * handBeatR * armFreedom, -F * 0.20 * handBeatR * armFreedom, 0);

      this._addBoneTarget(b, "leftShoulder", 0, F * 0.05 * handBeatL * armFreedom, -D * 0.05 * handBeatL * armFreedom);
      this._addBoneTarget(
        b,
        "leftUpperArm",
        RX * (0.14 + handBeatL * 0.20) * armFreedom,
        F * (0.14 + handBeatL * 0.14) * armFreedom,
        -D * (0.18 + handBeatL * 0.16) * armFreedom
      );
      this._addBoneTarget(
        b,
        "leftLowerArm",
        RX * 0.14 * handBeatL * armFreedom,
        F * (0.44 + handBeatL * 0.38) * armFreedom,
        0
      );

      if (state === "hablando") {
        rightHandPreset = handBeatR > 0.25 ? "wave_open" : rightHandPreset;
        leftHandPreset = handBeatL > 0.28 ? "wave_open" : leftHandPreset;
      }
      // La voz anima la boca y los gestos de manos; no fuerza una sonrisa.
      exprTargets.surprised = Math.max(exprTargets.surprised, Math.max(0, voiceIntensity - 0.55) * 0.28);
    }

    if (this.headpatTimer > 0) {
      const p = Math.sin((this.headpatTimer / 1.65) * Math.PI);
      const purrSway = Math.sin(tHead * 6.5) * 0.05 * p;
      hipsY -= 0.012 * p;
      this._addBoneTarget(b, "spine", SF * 0.03 * p, 0, SR * purrSway * 0.4);
      this._addBoneTarget(b, "leftShoulder", 0, 0, -D * 0.08 * p);
      this._addBoneTarget(b, "rightShoulder", 0, 0, D * 0.08 * p);
      this._setBoneTarget(b, "neck", SF * -0.02, purrSway * 0.5, SR * 0.06 * p);
      this._setBoneTarget(b, "head", SF * 0.04 * p, purrSway, SR * (0.14 + purrSway) * p);
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = Math.max(exprTargets.relaxed, 0.52);
      exprTargets.happy = Math.max(exprTargets.happy, 0.38);
      exprTargets.blush = Math.max(exprTargets.blush, 0.95);
    }

    if (this.appearTimer > 0) {
      const t = 1 - this.appearTimer / 1.45;
      const wave = expressiveWave(tHands * 8.5, 0.0) * 0.26;
      const easeIntro = Math.sin(Math.min(1, t * 1.5) * Math.PI * 0.5);

      hipsY += Math.max(0, Math.sin(t * Math.PI)) * 0.022;
      this._setBoneTarget(b, "head", SF * -0.04, 0.06, SR * -0.11 * easeIntro);
      this._setBoneTarget(b, "neck", SF * -0.02, 0.03, SR * -0.04 * easeIntro);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12 * easeIntro);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.38, D * (0.06 * easeIntro));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.82 * easeIntro), 0);
      this._setBoneTarget(b, "rightHand", 0.08, 0, -D * (wave * easeIntro * 0.90));

      rightHandPreset = "wave_open";
      leftHandPreset = "relaxed";
      exprTargets.happy = 0.30;
      exprTargets.relaxed = 0.45;
      exprTargets.blush = 0.45;
    }

    if (this.disappearTimer > 0) {
      hipsY -= 0.022;
      hipsZ -= 0.025;
      this._setBoneTarget(b, "spine", SF * 0.18, 0, 0);
      this._setBoneTarget(b, "chest", SF * 0.12, 0, 0);
      this._setBoneTarget(b, "head", SF * 0.20, 0, 0);
      exprTargets.relaxed = 0.70;
    }

    if (this.tapTimer > 0) {
      const t = 1 - this.tapTimer / 1.15;
      const wave = expressiveWave(tHands * 9.0, 0.5) * 0.24;
      const easeIntro = Math.sin(Math.min(1, t * 1.8) * Math.PI * 0.5);

      hipsY += Math.sin(t * Math.PI) * 0.028;
      this._setBoneTarget(b, "head", SF * -0.04, -0.05, SR * 0.11 * easeIntro);
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.12 * easeIntro);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.38, -D * (0.06 * easeIntro));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.82 * easeIntro), 0);
      this._setBoneTarget(b, "leftHand", 0.08, 0, D * (wave * easeIntro * 0.90));

      leftHandPreset = "wave_open";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.30;
      exprTargets.blush = 0.55;
    }

    // ------------------------------------------------------------------
    // CAPA DE VIDA (LifeDirector)
    // Solo suma movimientos orgánicos cuando no está caminando, ni en arrastre Doll/tela ni en reacción explícita,
    // evitando que dos gestos compitan o se sobrepongan en las mismas extremidades.
    // ------------------------------------------------------------------
    const allowFullLife =
      !this.isDragging &&
      !this.isRoamMoving &&
      !(this.doll && this.doll.hasActivePoses()) &&
      !(this.zoneReactionTimer > 0);
    if (life && allowFullLife) {
      // Deriva lenta de la postura (ruido, no seno: no se repite el patron).
      hipsX += life.sway.x;
      hipsZ += life.sway.z;
      this._addBoneTarget(b, "spine", life.sway.y * 0.5, 0, 0);
      this._addBoneTarget(b, "chest", life.sway.y * 0.3, 0, 0);

      // Micro-vibracion (1/5 de amplitud) para que nunca haya un "clic".
      this._addBoneTarget(b, "head", life.micro.x, life.micro.y, life.micro.z);
      this._addBoneTarget(b, "spine", life.micro.z * 0.5, 0, 0);

      // --- Transferencia de peso anatómica y fidgets (solo en reposo estático; silenciados durante la marcha) ---
      if (!this.isRoamMoving) {
        const w = life.weight.amount;
        if (Math.abs(w) > 1e-4) {
          hipsX += w * 0.006;
          hipsY -= Math.abs(w) * 0.005;
          const dz = -w * 0.05;
          this._addBoneTarget(b, "hips", 0, 0, dz);
          this._addBoneTarget(b, "spine", 0, 0, -dz * 0.65);
          this._addBoneTarget(b, "chest", 0, 0, -dz * 0.45);
          // Pierna libre: la rodilla flexiona y el tobillo hace rollo.
          const kneeL = Math.max(0, w) * 0.11;
          const kneeR = Math.max(0, -w) * 0.11;
          this._addBoneTarget(b, "leftLowerLeg", KB * kneeL, 0, 0);
          this._addBoneTarget(b, "rightLowerLeg", KB * kneeR, 0, 0);
          this._addBoneTarget(b, "leftFoot", FT * Math.max(0, w) * 0.07, 0, 0);
          this._addBoneTarget(b, "rightFoot", FT * Math.max(0, -w) * 0.07, 0, 0);
          // Hombro opuesto: contrapeso de los brazos.
          this._addBoneTarget(b, "leftShoulder", 0, 0, D * w * 0.025);
          this._addBoneTarget(b, "rightShoulder", 0, 0, -D * w * 0.025);
        }

        // --- Fidget continuo de brazos (tonicidad propia por lado) ---
        const aL = life.arms.left;
        const aR = life.arms.right;
        this._addBoneTarget(b, "leftShoulder", 0, aL.shoulderY * F, D * aL.shoulderZ);
        this._addBoneTarget(b, "rightShoulder", 0, aR.shoulderY * F, -D * aR.shoulderZ);
        this._addBoneTarget(b, "leftUpperArm", 0, 0, D * aL.shoulderZ * 0.55);
        this._addBoneTarget(b, "rightUpperArm", 0, 0, -D * aR.shoulderZ * 0.55);
        this._addBoneTarget(b, "leftLowerArm", 0, F * aL.elbow, 0);
        this._addBoneTarget(b, "rightLowerArm", 0, -F * aR.elbow, 0);
        this._addBoneTarget(b, "leftHand", 0, 0, D * aL.wrist);
        this._addBoneTarget(b, "rightHand", 0, 0, -D * aR.wrist);
      }

      // --- Gesto de reposo en curso (con anticipacion y manos acordes) ---
      if (life.bones && Object.keys(life.bones).length) {
        for (const [boneName, d] of Object.entries(life.bones)) {
          const signs = this._lifeBoneSigns(boneName);
          if (!signs) continue;
          this._addBoneTarget(b, boneName, d.x * signs[0], d.y * signs[1], d.z * signs[2]);
        }
        const gName = life.gesture?.name;
        if (gName === "agarrar_ropa" || gName === "tocar_falda") {
          if (gName === "agarrar_ropa") {
            leftHandPreset = "grab_cloth";
            rightHandPreset = "grab_cloth";
          } else {
            if (life.bones.leftHand) leftHandPreset = "grab_cloth";
            if (life.bones.rightHand) rightHandPreset = "grab_cloth";
          }
        } else if (gName === "taparse_boca" || gName === "bostezar") {
          rightHandPreset = "cover_mouth";
        } else if (gName === "estirarse") {
          leftHandPreset = "wave_open";
          rightHandPreset = "wave_open";
        }
      }
    }

    // --- ANTICIPACIÓN Y COMPENSACIÓN DE PESO EN PIES (3-ACTOS & ANTI-PATINAJE) ---
    if (!isIdle && !this.isDragging && state !== "caida_equilibrio") {
      if (anticipationDip > 0.005) {
        hipsY -= anticipationDip * 0.014 * hipsScale;
        this._addBoneTarget(b, "leftLowerLeg", KB * anticipationDip * 0.08, 0, 0);
        this._addBoneTarget(b, "rightLowerLeg", KB * anticipationDip * 0.08, 0, 0);
      }
      if (accentPeak > 0.005) {
        hipsY += accentPeak * 0.012 * hipsScale;
      }

      const dollLegBusy = this.doll && (this.doll.activeDrag?.kind === "leg" || this.doll.legTimers?.left > 0 || this.doll.legTimers?.right > 0);
      if (!dollLegBusy && Math.abs(hipsX) > 0.002) {
        const thetaLeg = clamp(Math.atan2(hipsX, prop.legLen || 0.86), -0.09, 0.09);
        this._addBoneTarget(b, "leftUpperLeg", 0, 0, LO * thetaLeg * 0.55);
        this._addBoneTarget(b, "rightUpperLeg", 0, 0, LO * thetaLeg * 0.55);
        this._addBoneTarget(b, "leftFoot", 0, 0, -LO * thetaLeg * 0.45);
        this._addBoneTarget(b, "rightFoot", 0, 0, -LO * thetaLeg * 0.45);
      }
    }

    if (this.doll) {
      const dollGaze = this.doll.applyToBoneTargets(b);
      if (dollGaze) {
        if (this.doll.activeDrag?.kind === "leg") {
          exprTargets.surprised = Math.max(exprTargets.surprised, 0.52);
          exprTargets.blush = Math.max(exprTargets.blush, 0.72);
        } else if (this.doll.activeDrag?.zone?.startsWith("hand")) {
          exprTargets.happy = Math.max(exprTargets.happy, 0.28);
          exprTargets.blush = Math.max(exprTargets.blush, 0.40);
        } else {
          exprTargets.surprised = Math.max(exprTargets.surprised, 0.28);
          exprTargets.blush = Math.max(exprTargets.blush, 0.28);
        }
      }
    }

    this._applyActionBeat(b, se);
    return { boneTargets: b, exprTargets, hipsX, hipsY, hipsZ, leftHandPreset, rightHandPreset };
  }

  /**
   * Signos de convencion por hueso para las deltas del LifeDirector, de modo
   * que un gesto se escriba en terminos naturales y se aplique igual en los
   * dos lados (y en modelos con distinta convencion de ejes).
   */
  _lifeBoneSigns(boneName) {
    const {
      armDownSign: D,
      armForwardSign: F,
      armRaiseXSign: RX,
      legForwardSign: LF = -1,
      kneeBendSign: KB = 1,
      ankleToeUpSign: FT = -1,
      legOutSign: LO = -1,
      spineForwardSign: SF = 1,
      spineRollSign: SR = 1,
    } = this.signs;
    switch (boneName) {
      case "leftShoulder":
        return [1, F, D];
      case "rightShoulder":
        return [1, -F, -D];
      case "leftUpperArm":
        return [RX, F, D];
      case "rightUpperArm":
        return [RX, -F, -D];
      case "leftLowerArm":
        return [RX, F, 1];
      case "rightLowerArm":
        return [RX, -F, 1];
      case "leftHand":
        return [1, F, D];
      case "rightHand":
        return [1, -F, -D];
      case "leftUpperLeg":
        return [LF, 1, LO];
      case "rightUpperLeg":
        return [LF, 1, -LO];
      case "leftLowerLeg":
      case "rightLowerLeg":
        return [KB, 1, 1];
      case "leftFoot":
      case "rightFoot":
        return [FT, 1, 1];
      case "hips":
      case "spine":
      case "chest":
      case "neck":
      case "head":
        return [SF, 1, SR];
      default:
        return null;
    }
  }

  _applyStateArmIK(vrm, state, elapsed, dt, life = null) {
    if (!this.armIK || !vrm?.humanoid) return;
    if (this.doll?.hasActivePoses() || this.isDragging || state === "caida_equilibrio" || this.isAnimationClipPlaying) {
      this.armIK.resetBlending();
      this.physicsSystem?.endSelfClothClutch?.();
      return;
    }

    const h = vrm.humanoid;
    vrm.scene.updateMatrixWorld(true);
    const hipsNode = h.getNormalizedBoneNode("hips");
    const chestNode = h.getNormalizedBoneNode("chest") || h.getNormalizedBoneNode("spine");
    const headNode = h.getNormalizedBoneNode("head");
    const lShNode = h.getNormalizedBoneNode("leftUpperArm");
    const rShNode = h.getNormalizedBoneNode("rightUpperArm");
    if (!hipsNode || !chestNode || !headNode || !lShNode || !rShNode) return;

    const hipsPos = new THREE.Vector3();
    const chestPos = new THREE.Vector3();
    const headPos = new THREE.Vector3();
    const lShPos = new THREE.Vector3();
    const rShPos = new THREE.Vector3();
    hipsNode.getWorldPosition(hipsPos);
    chestNode.getWorldPosition(chestPos);
    headNode.getWorldPosition(headPos);
    lShNode.getWorldPosition(lShPos);
    rShNode.getWorldPosition(rShPos);

    const ws = Math.max(0.05, vrm.scene.parent?.scale?.y || 1.0);
    const leftDir = new THREE.Vector3().subVectors(lShPos, rShPos);
    if (leftDir.lengthSq() < 1e-6) leftDir.set(1, 0, 0);
    leftDir.normalize();

    const upDir = new THREE.Vector3().subVectors(headPos, hipsPos);
    if (upDir.lengthSq() < 1e-6) upDir.set(0, 1, 0);
    upDir.normalize();

    const fwdDir = new THREE.Vector3().crossVectors(leftDir, upDir).normalize();
    upDir.crossVectors(fwdDir, leftDir).normalize();

    const prop = this.proportions || {};
    const hipHalfW = (prop.hipHalfW || 0.085) * ws;
    const shHalfW = ((prop.shoulderWidth || 0.24) * 0.5) * ws;
    const headR = (prop.headRadius || 0.11) * ws;
    const indexLen = (prop.indexLen || 0.105) * ws;
    const waistCenter = hipsPos.clone().lerp(chestPos, 0.32);
    // En modelos con piernas cortas y torso muy largo (ej. rakkun), limitar la cintura según el alcance real del brazo
    const minWaistY = chestPos.y - (prop.upperArmLen || 0.22) * 0.85 * ws;
    if (waistCenter.y < minWaistY) waistCenter.y = minWaistY;
    const chestDepth = Math.max(0.085 * ws, shHalfW * 0.72);
    const se = this.stateElapsed || 0;

    const pt = (base, l, u, f) =>
      base.clone().addScaledVector(leftDir, l).addScaledVector(upDir, u).addScaledVector(fwdDir, f);
    const dir = (l, u, f) =>
      new THREE.Vector3().addScaledVector(leftDir, l).addScaledVector(upDir, u).addScaledVector(fwdDir, f).normalize();

    let leftCfg = null;
    let rightCfg = null;
    let clutchSkirt = false;

    const gName = life?.gesture?.name;
    const isClothSelf = state === "skirt_shy_allow" || (state === "idle" && (gName === "agarrar_ropa" || gName === "tocar_falda") && !this.isRoamMoving);

    if (state === "puchero") {
      const huff = se < 0.16 ? (1 - se / 0.16) * 0.03 * ws : Math.sin(elapsed * 3.2) * 0.006 * ws;
      const hipYOff = huff;
      const hipSpread = hipHalfW + 0.082 * ws;
      leftCfg = {
        target: pt(waistCenter, hipSpread, hipYOff, 0.015 * ws),
        pole: pt(chestPos, shHalfW + 0.26 * ws, -0.02 * ws, -0.14 * ws),
        aim: dir(-0.75, -0.62, 0.15),
        palm: dir(-0.96, -0.25, 0.10),
        speed: 15,
        arc: 0.08,
      };
      rightCfg = {
        target: pt(waistCenter, -hipSpread, hipYOff, 0.015 * ws),
        pole: pt(chestPos, -(shHalfW + 0.26 * ws), -0.02 * ws, -0.14 * ws),
        aim: dir(0.75, -0.62, 0.15),
        palm: dir(0.96, -0.25, 0.10),
        speed: 15,
        arc: 0.08,
      };
    } else if (state === "smug" || state === "niyari") {
      const giggle = Math.max(0, Math.sin(elapsed * 9.5)) * 0.010 * ws * Math.exp(-Math.max(0, se - 0.2) * 0.35);
      leftCfg = {
        target: pt(waistCenter, hipHalfW + 0.075 * ws, 0.01 * ws, -0.045 * ws),
        pole: pt(chestPos, shHalfW + 0.24 * ws, -0.04 * ws, -0.16 * ws),
        aim: dir(-0.72, -0.58, 0.35),
        palm: dir(-0.95, -0.20, 0.25),
        speed: 12,
        arc: 0.07,
      };
      rightCfg = {
        target: pt(headPos, -0.024 * ws, -headR * 0.56 + giggle, headR * 1.12),
        pole: pt(chestPos, -(shHalfW + 0.20 * ws), -0.08 * ws, 0.08 * ws),
        aim: dir(0.32, 0.90, -0.24),
        palm: dir(0.18, -0.12, -0.96),
        speed: 14,
        arc: 0.09,
      };
    } else if (state === "tsundere") {
      leftCfg = {
        target: pt(chestPos, -(shHalfW * 0.62), 0.025 * ws, chestDepth + 0.022 * ws),
        pole: pt(chestPos, shHalfW + 0.20 * ws, -0.15 * ws, 0.03 * ws),
        aim: dir(-0.96, 0.14, -0.18),
        palm: dir(0.0, 0.1, -1.0),
        speed: 15,
        arc: 0.09,
      };
      rightCfg = {
        target: pt(chestPos, shHalfW * 0.62, 0.035 * ws, chestDepth + 0.058 * ws),
        pole: pt(chestPos, -(shHalfW + 0.20 * ws), -0.13 * ws, 0.05 * ws),
        aim: dir(0.96, 0.12, -0.14),
        palm: dir(0.0, 0.1, -1.0),
        speed: 15,
        arc: 0.11,
      };
    } else if (state === "timida" || state === "apenada") {
      const irregularTap = Math.max(0, Math.sin(elapsed * 4.8) * Math.sin(elapsed * 2.1)) * 0.016 * ws;
      const wristX = indexLen * 0.95 + irregularTap * 0.5;
      leftCfg = {
        target: pt(chestPos, wristX, 0.035 * ws, chestDepth + 0.13 * ws),
        pole: pt(chestPos, shHalfW + 0.11 * ws, -0.20 * ws, 0.02 * ws),
        aim: dir(-0.98, 0.06, -0.10),
        palm: dir(-0.1, -0.78, -0.62),
        speed: 13,
        arc: 0.06,
      };
      rightCfg = {
        target: pt(chestPos, -wristX, 0.032 * ws, chestDepth + 0.13 * ws),
        pole: pt(chestPos, -(shHalfW + 0.11 * ws), -0.20 * ws, 0.02 * ws),
        aim: dir(0.98, 0.06, -0.10),
        palm: dir(0.1, -0.78, -0.62),
        speed: 13,
        arc: 0.06,
      };
    } else if (isClothSelf) {
      const tremor = state === "skirt_shy_allow" ? Math.sin(elapsed * 12.0) * 0.008 * ws : 0;
      const trackL = clamp(this.pointerLook?.x || 0, -0.4, 0.4) * 0.04 * ws;

      // Buscar nodos reales frontales de falda si existen para agarrar el borde exacto
      const anchorL = pt(hipsPos, hipHalfW + 0.055 * ws + trackL, -0.095 * ws, 0.125 * ws);
      const anchorR = pt(hipsPos, -(hipHalfW + 0.055 * ws) + trackL, -0.095 * ws, 0.125 * ws);
      let rimL = anchorL.clone();
      let rimR = anchorR.clone();
      let foundSkirtL = false;
      let foundSkirtR = false;
      const skirts = this.physicsSystem?.capabilities?.skirtJoints || [];
      if (skirts.length > 0) {
        const tmpJ = new THREE.Vector3();
        let bestLDist = Infinity, bestRDist = Infinity;
        for (const sj of skirts) {
          if (!sj?.bone) continue;
          sj.bone.getWorldPosition(tmpJ);
          const rel = tmpJ.clone().sub(hipsPos);
          const fProj = rel.dot(fwdDir);
          const uProj = rel.dot(upDir);
          const lProj = rel.dot(leftDir);
          if (fProj > 0.025 * ws && uProj < -0.020 * ws && uProj > -0.22 * ws) {
            const dL = tmpJ.distanceToSquared(anchorL);
            const dR = tmpJ.distanceToSquared(anchorR);
            if (lProj >= 0.030 * ws && lProj <= (hipHalfW + 0.14 * ws) && dL < bestLDist) {
              bestLDist = dL;
              rimL = tmpJ.clone();
              foundSkirtL = true;
            }
            if (lProj <= -0.030 * ws && lProj >= -(hipHalfW + 0.14 * ws) && dR < bestRDist) {
              bestRDist = dR;
              rimR = tmpJ.clone();
              foundSkirtR = true;
            }
          }
        }
      }
      if (!foundSkirtL || !foundSkirtR) {
        // Sin falda física frontal (shorts o torso largo como rakkun): sujetar frente bajo/cadera alta sin hiperextender el brazo
        const minReachY = Math.min(lShPos.y, rShPos.y) - (prop.armLen || 0.43) * 0.90 * ws;
        if (!foundSkirtL && rimL.y < minReachY) rimL.y = minReachY;
        if (!foundSkirtR && rimR.y < minReachY) rimR.y = minReachY;
      }

      const handOffL = (foundSkirtL ? 0.028 : 0.042) * ws;
      const handOffR = (foundSkirtR ? 0.028 : 0.042) * ws;
      const gripL = rimL.clone().addScaledVector(upDir, handOffL).addScaledVector(leftDir, tremor);
      const gripR = rimR.clone().addScaledVector(upDir, handOffR).addScaledVector(leftDir, -tremor);

      leftCfg = {
        target: gripL,
        pole: pt(chestPos, shHalfW + 0.16 * ws, -0.18 * ws, -0.05 * ws),
        aim: dir(-0.20, -0.94, 0.20),
        palm: dir(-0.88, -0.25, -0.40),
        speed: 15,
        arc: 0.07,
      };
      if (gName !== "tocar_falda" || life?.bones?.rightHand) {
        rightCfg = {
          target: gripR,
          pole: pt(chestPos, -(shHalfW + 0.16 * ws), -0.18 * ws, -0.05 * ws),
          aim: dir(0.20, -0.94, 0.20),
          palm: dir(0.88, -0.25, -0.40),
          speed: 15,
          arc: 0.07,
        };
      }
      clutchSkirt = true;
      this.physicsSystem?.applySelfClothClutch?.(vrm, rimL, rightCfg ? rimR : null, state === "skirt_shy_allow" ? 1.0 : 0.65);
    } else if (state === "pensando" || state === "pensando_arquitectura") {
      rightCfg = {
        target: pt(headPos, -0.022 * ws, -headR * 0.72, headR * 0.96),
        pole: pt(chestPos, -(shHalfW + 0.20 * ws), -0.06 * ws, 0.06 * ws),
        aim: dir(0.32, 0.92, -0.20),
        palm: dir(-0.35, -0.25, -0.90),
        speed: 12,
        arc: 0.07,
      };
    } else if (state === "tehepero") {
      rightCfg = {
        target: pt(headPos, -(headR * 1.18), headR * 0.12, headR * 0.62),
        pole: pt(chestPos, -(shHalfW + 0.24 * ws), -0.02 * ws, 0.04 * ws),
        aim: dir(-0.22, 0.96, 0.14),
        palm: dir(0.15, 0.0, 0.98),
        speed: 14,
        arc: 0.08,
      };
    } else if (state === "llorar" || state === "berrinche") {
      const sob = Math.sin(elapsed * 7.5) * 0.008 * ws;
      leftCfg = {
        target: pt(headPos, 0.062 * ws, -headR * 0.16 + sob, headR * 1.05),
        pole: pt(chestPos, shHalfW + 0.16 * ws, -0.06 * ws, 0.12 * ws),
        aim: dir(-0.18, 0.92, -0.28),
        palm: dir(0.0, -0.2, -0.98),
        speed: 13,
        arc: 0.06,
      };
      rightCfg = {
        target: pt(headPos, -0.062 * ws, -headR * 0.16 - sob, headR * 1.05),
        pole: pt(chestPos, -(shHalfW + 0.16 * ws), -0.06 * ws, 0.12 * ws),
        aim: dir(0.18, 0.92, -0.28),
        palm: dir(0.0, -0.2, -0.98),
        speed: 13,
        arc: 0.06,
      };
    } else if (state === "mareado") {
      rightCfg = {
        target: pt(headPos, -0.03 * ws, headR * 0.35, headR * 1.02),
        pole: pt(chestPos, -(shHalfW + 0.20 * ws), -0.02 * ws, 0.05 * ws),
        aim: dir(0.25, 0.85, -0.45),
        palm: dir(0.0, -0.2, -0.98),
        speed: 10,
        arc: 0.07,
      };
    } else if (state === "deredere" || state === "enamorada") {
      const sway = Math.sin(elapsed * 2.5) * 0.012 * ws;
      leftCfg = {
        target: pt(headPos, headR * 1.05, -headR * 0.36 + sway, headR * 0.72),
        pole: pt(chestPos, shHalfW + 0.20 * ws, -0.08 * ws, 0.04 * ws),
        aim: dir(-0.22, 0.92, -0.28),
        palm: dir(-0.88, 0.1, -0.45),
        speed: 12,
        arc: 0.06,
      };
      rightCfg = {
        target: pt(headPos, -headR * 1.05, -headR * 0.36 - sway, headR * 0.72),
        pole: pt(chestPos, -(shHalfW + 0.20 * ws), -0.08 * ws, 0.04 * ws),
        aim: dir(0.22, 0.92, -0.28),
        palm: dir(0.88, 0.1, -0.45),
        speed: 12,
        arc: 0.06,
      };
    }

    if (!clutchSkirt) {
      this.physicsSystem?.endSelfClothClutch?.();
    }

    // Aplicar IK o decaer suavemente si esta extremidad dejó el modo IK
    for (const [side, cfg] of [["left", leftCfg], ["right", rightCfg]]) {
      if (cfg) {
        this.armIK.applyArmIK(vrm, side, cfg.target, cfg.pole, cfg.aim, cfg.palm, 1.0, dt, cfg.speed, cfg.arc);
      } else if (this.armIK.blend[side]?.weight > 0.005) {
        const curH = new THREE.Vector3();
        this.armIK.sides[side]?.hand?.getWorldPosition(curH);
        this.armIK.applyArmIK(vrm, side, curH, pt(chestPos, side === "left" ? shHalfW : -shHalfW, -0.2, -0.1), null, null, 0.0, dt, 12, 0);
      }
    }
  }

  /**
   * Redireccion de la mirada impuesta por el estado emocional.
   * Devuelve null cuando el estado no manda sobre la mirada (el personaje
   * sigue la fijacion libre o el cursor).
   */
  _computeStateGaze(state, elapsed, fallbackX = 0) {
    const headY = this.headWorldY;

    if (state === "pensando" || state === "pensando_arquitectura") {
      return { x: 0.55, y: headY + 0.52 };
    }
    if (state === "confundido" || state === "confundida") {
      return { x: -0.42 + Math.sin(elapsed * 2.0) * 0.2, y: headY + 0.12 };
    }
    if (state === "timida" || state === "apenada" || state === "skirt_shy_allow") {
      return { x: Math.sin(elapsed * 1.4) * 0.18 + 0.35, y: headY - 0.28 };
    }
    if (state === "celebrando" || state === "alegre" || state === "festejo_paz") {
      return { x: Math.sin(elapsed * 3.8) * 0.16, y: headY + 0.22 };
    }
    if (state === "programando" || state === "navegando_web") {
      return { x: Math.sin(elapsed * 2.2) * 0.26, y: headY - 0.34 };
    }
    if (state === "modo_gaming_dormida" || state === "dormida") {
      return { x: fallbackX, y: headY - 0.6 };
    }
    if (state === "tsundere" || state === "puchero") {
      return { x: -0.65, y: headY + 0.25 };
    }
    if (state === "tehepero") {
      return { x: 0, y: headY };
    }
    if (state === "smug" || state === "niyari") {
      return { x: 0.4, y: headY - 0.15 };
    }
    if (state === "deredere" || state === "enamorada") {
      return { x: Math.sin(elapsed * 1.5) * 0.08, y: headY };
    }
    if (state === "shock_anime" || state === "nani") {
      return { x: 0, y: headY - 0.4 };
    }
    if (state === "nya_cat" || state === "nya") {
      return { x: Math.sin(elapsed * 2.5) * 0.22, y: headY + 0.1 };
    }
    if (state === "llorar" || state === "berrinche") {
      return { x: Math.sin(elapsed * 6.0) * 0.12, y: headY - 0.35 };
    }
    return null;
  }

  update(vrm, avatarRoot, state, dt, elapsed, smoothLevel, audioFrame = null) {
    if (this.doll) this.doll.stepTimers(dt);
    if (this.fallTimer > 0) {
      this.fallTimer = Math.max(0, this.fallTimer - dt);
    } else if (this.doll && this.doll.areBothLegsLifted(0.22)) {
      this.triggerBothLegsFall();
    }
    if (audioFrame) {
      this.audioFrame = audioFrame;
      if (audioFrame.onset) this.speakOnsetPulse = 1.0;
    }
    this.speakOnsetPulse = damp(this.speakOnsetPulse || 0, 0, 11, dt);
    if (this.appearTimer > 0) this.appearTimer = Math.max(0, this.appearTimer - dt);
    if (this.disappearTimer > 0) this.disappearTimer = Math.max(0, this.disappearTimer - dt);
    if (this.tapTimer > 0) this.tapTimer = Math.max(0, this.tapTimer - dt);
    if (this.headpatTimer > 0) this.headpatTimer = Math.max(0, this.headpatTimer - dt);
    if (this.dizzyTimer > 0) this.dizzyTimer = Math.max(0, this.dizzyTimer - dt);
    if (this.zoneReactionTimer > 0) {
      this.zoneReactionTimer = Math.max(0, this.zoneReactionTimer - dt);
      if (this.zoneReactionTimer === 0) this.zoneReaction = null;
    }
    if (this.specialAnimTimer > 0) this.specialAnimTimer = Math.max(0, this.specialAnimTimer - dt);

    let effectiveState = state;
    if (this.fallTimer > 0) {
      effectiveState = "caida_equilibrio";
    } else if (this.dizzyTimer > 0) {
      effectiveState = "mareado";
    } else if (this.specialAnimTimer > 0 && this.currentSpecialAnim) {
      effectiveState = this.currentSpecialAnim;
    } else if (this.zoneReactionTimer > 0 && this.zoneReaction && (!state || state === "idle" || state === "reposo" || state === "esperando")) {
      effectiveState = this.zoneReaction;
    }

    const isIdle =
      effectiveState === "idle" ||
      effectiveState === "reposo" ||
      !effectiveState ||
      effectiveState === "esperando";

    if (this.stanceTransitionTimer > 0) {
      this.stanceTransitionTimer = Math.max(0, this.stanceTransitionTimer - dt);
    }

    // Capa de vida: transferencia de peso real, fidget de brazos y gestos de
    // reposo aperiodicos. Sustituye al antiguo planificador de reposo, que se
    // apagaba en cuanto el cursor estaba encima del avatar y dejaba al
    // personaje completamente congelado.
    const life = this.life.update(dt, {
      isIdle,
      pointerActive: this.pointerLook.active,
      night: this.chronoManager.isNight,
    });

    // 1. Ciclos automáticos de postura en reposo (Contrapposto orgánico).
    //    No se repiten mientras hay un gesto de reposo en curso.
    if (isIdle && !life.gesture) {
      this.idleCycleTimer += dt;
      if (this.idleCycleTimer >= this.nextIdleStanceAt) {
        this.idleCycleTimer = 0;
        this.nextIdleStanceAt = 7.5 + Math.random() * 5.5;
        this.currentIdleStance = (this.currentIdleStance + 1) % 4;
        this.stanceTransitionTimer = 0.55;
      }
    } else if (!isIdle) {
      this.idleCycleTimer = 0;
    }

    // 3. Coordinación Ojo-Cabeza Cognitiva (Fijaciones Sacádicas Anime y Eye-Lead VOR)
    this.saccadeTimer += dt;
    this.gazeFixation.timer += dt;

    if (this.pointerLook.active) {
      // Seguimiento atento del cursor con microsacadas biológicas
      if (this.saccadeTimer >= this.nextSaccadeAt) {
        this.saccadeTimer = 0;
        this.nextSaccadeAt = 0.8 + Math.random() * 1.2;
        this.saccadeOffset.x = (Math.random() - 0.5) * 0.035;
        this.saccadeOffset.y = (Math.random() - 0.5) * 0.03;
      }
      this.gazeFixation.targetX = this.pointerLook.x * 0.78 + this.saccadeOffset.x;
      this.gazeFixation.targetY = this.pointerLook.y * 0.48 + this.saccadeOffset.y;
    } else {
      // En reposo: Fijaciones discretas (anime gaze 1.8-3.5s) en vez de barridos sinusoidales mecánicos
      if (this.gazeFixation.timer >= this.gazeFixation.nextFixationAt) {
        this.gazeFixation.timer = 0;
        this.gazeFixation.nextFixationAt = 1.8 + Math.random() * 2.2;
        const roll = Math.random();
        if (roll < 0.60) {
          // Mirada al usuario / pantalla con sutil variación natural
          this.gazeFixation.targetX = (Math.random() - 0.5) * 0.08;
          this.gazeFixation.targetY = (Math.random() - 0.5) * 0.06;
        } else if (roll < 0.82) {
          // Mirada contemplativa / pensativa hacia abajo y lateral
          this.gazeFixation.targetX = (Math.random() > 0.5 ? 1 : -1) * (0.14 + Math.random() * 0.10);
          this.gazeFixation.targetY = -0.10 - Math.random() * 0.06;
        } else {
          // Vistazo curioso hacia arriba / costado
          this.gazeFixation.targetX = (Math.random() > 0.5 ? 1 : -1) * (0.15 + Math.random() * 0.12);
          this.gazeFixation.targetY = 0.07 + Math.random() * 0.08;
        }
      }

      if (this.saccadeTimer >= this.nextSaccadeAt) {
        this.saccadeTimer = 0;
        this.nextSaccadeAt = 1.1 + Math.random() * 1.6;
        this.saccadeOffset.x = (Math.random() - 0.5) * 0.025;
        this.saccadeOffset.y = (Math.random() - 0.5) * 0.02;
      }
    }

    const desiredGazeX = this.gazeFixation.targetX + (this.pointerLook.active ? 0 : this.saccadeOffset.x);
    const desiredGazeY = this.gazeFixation.targetY + (this.pointerLook.active ? 0 : this.saccadeOffset.y);

    // El estado emocional puede redirigir la mirada (mirar arriba, al lado...)
    // y un gesto de reposo puede tomar el relevo (p. ej. "buscar algo").
    let stateGaze = this._computeStateGaze(effectiveState, elapsed, desiredGazeX);
    if (life?.gesture && life.gaze) {
      stateGaze = {
        x: life.gaze.x,
        y: this.headWorldY + life.gaze.y,
      };
    }
    const gazeTargetX = stateGaze ? stateGaze.x : desiredGazeX;
    const gazeTargetY = stateGaze ? stateGaze.y : this.headWorldY - desiredGazeY;

    // El motor facial convierte el objetivo en un salto balistico real (no un
    // "nado" lento) y calcula el giro de cabeza con zona muerta y velocidad
    // maxima humana: los ojos van delante, la cabeza sigue con retardo.
    const gaze = this.face.updateGaze(dt, {
      offsetX: gazeTargetX,
      offsetY: gazeTargetY - this.headWorldY,
      track: this.pointerLook.active && !stateGaze,
    });

    // Espejo del desplazamiento real de la mirada (lo consumen la inercia del
    // cabello y otros ajustes de la fisica).
    this.eyeLeadOffset.x = this.face.gazeOffsetX;
    this.eyeLeadOffset.y = -this.face.gazeOffsetY;

    // 4. Parpadeo biologico v2: Poisson + micro-parpadeos + post-sacadicos.
    //    NUNCA se anula al sonreir (mirar fijamente es el efecto "muneco").
    const eyesClosedState =
      effectiveState === "modo_gaming_dormida" ||
      effectiveState === "dormida" ||
      this.disappearTimer > 0.15;
    this.face.updateEyes(dt, { eyesClosed: eyesClosedState });
    const blinkVal = this.face.output.blink;
    this.currentBlinkVal = blinkVal;

    // Amortiguación de impacto de aterrizaje al soltar
    if (this.landingFlexTimer > 0) {
      this.landingFlexTimer = Math.max(0, this.landingFlexTimer - dt);
      this.landingFlexAmount = Math.max(0, this.landingFlexAmount - dt * 0.12);
    }

    // Micro-movilidad autónoma en el espacio (Deambulación y pasos libres en el suelo)
    const canRoam =
      isIdle &&
      this.roamMaxX > 0.01 &&
      !this.isDragging &&
      !this.isAnimationClipPlaying &&
      !this.pointerLook.active &&
      !(this.doll && this.doll.hasActivePoses()) &&
      !(this.zoneReactionTimer > 0);
    if (canRoam) {
      this.roamTimer += dt;
      if (this.roamTimer >= this.nextRoamAt) {
        this.roamTimer = 0;
        this.nextRoamAt = 6.5 + Math.random() * 6.5;
        this.isRoamMoving = true;
        this.roamProgress = 0;
        this.roamStartX = this.roamCurrentX;
        
        const minMove = Math.min(0.09, this.roamMaxX * 0.8);
        let targetX = (Math.random() * 2 - 1) * this.roamMaxX;
        if (Math.abs(targetX - this.roamStartX) < minMove) {
          const dir = this.roamStartX >= 0 ? -1 : 1;
          targetX = this.roamStartX + dir * (minMove + Math.random() * 0.04);
        }
        this.roamTargetX = THREE.MathUtils.clamp(targetX, -this.roamMaxX, this.roamMaxX);
        
        const dist = Math.abs(this.roamTargetX - this.roamStartX);
        const stepDist = 0.075; // longitud de paso
        const steps = Math.max(2, Math.round(dist / stepDist));
        this.roamTotalSteps = steps;
        const secondsPerStep = 0.48; // cadencia suave anime
        this.roamDuration = steps * secondsPerStep;
      }

      if (this.isRoamMoving) {
        this.roamProgress += dt / this.roamDuration;
        if (this.roamProgress >= 1.0) {
          this.roamProgress = 1.0;
          this.isRoamMoving = false;
          this.roamCurrentX = this.roamTargetX;
          this.roamFacingAngle = 0;
        } else {
          const t = this.roamProgress;
          const u = THREE.MathUtils.clamp((t - 0.08) / 0.82, 0, 1);
          const s = u * u * (3 - 2 * u);
          this.roamCurrentX = this.roamStartX + (this.roamTargetX - this.roamStartX) * s;

          const dir = Math.sign(this.roamTargetX - this.roamStartX) || 1;
          const turnIn = THREE.MathUtils.clamp(t / 0.22, 0, 1);
          const turnOut = THREE.MathUtils.clamp((1 - t) / 0.26, 0, 1);
          const turnEnvelope = Math.sin(Math.min(turnIn, turnOut) * Math.PI * 0.5);
          this.roamFacingAngle = -dir * 0.72 * turnEnvelope;
        }
      }
    } else {
      // Cancelar limpiamente cualquier caminata pendiente si entra otra acción, Doll o estado no-idle
      this.isRoamMoving = false;
      this.roamFacingAngle = 0;
      if (this.roamMaxX <= 0.01) {
        this.roamCurrentX = damp(this.roamCurrentX || 0, 0, 6, dt);
      }
    }

    let targetRootY = 0;
    let targetRootRotY = 0;
    if (this.appearTimer > 0) {
      const t = 1 - this.appearTimer / 1.45;
      const easeOut = 1 - Math.pow(1 - Math.min(1, t * 2.2), 3);
      targetRootY = (1 - easeOut) * -0.38;
      targetRootRotY = (1 - easeOut) * -0.45;
    } else if (this.disappearTimer > 0) {
      const t = 1 - this.disappearTimer / 0.72;
      targetRootY = -0.38 * (t * t);
      targetRootRotY = 0.25 * t;
    } else if (this.tapTimer > 0) {
      const t = 1 - this.tapTimer / 1.15;
      targetRootY = Math.sin(Math.min(1, t * 2.0) * Math.PI) * 0.045;
    }

    const finalRootX = this.roamCurrentX;
    const finalRootY = targetRootY - this.landingFlexAmount;
    const finalRootRotY = (this.userRotationY || 0) + this.roamFacingAngle + targetRootRotY;

    avatarRoot.position.x = damp(avatarRoot.position.x || 0, finalRootX, this.isRoamMoving ? 7.8 : 6.5, dt);
    avatarRoot.position.y = damp(avatarRoot.position.y || 0, finalRootY, 10.5, dt);
    avatarRoot.rotation.y = damp(avatarRoot.rotation.y || 0, finalRootRotY, this.isRoamMoving ? 6.5 : 8.5, dt);

    if (!vrm) return;

    if (this.lastState !== effectiveState) {
      this.actionTransitionTimer = 0.42;
      this.stateElapsed = 0;
      this._actEntryTargets = this._snapshotBoneTargets();
    } else {
      this.stateElapsed = (this.stateElapsed || 0) + dt;
    }
    this.lastState = effectiveState;
    if (this.actionTransitionTimer > 0) {
      this.actionTransitionTimer = Math.max(0, this.actionTransitionTimer - dt);
    }

    // Cabeceo de escucha: cada pico de la voz del usuario empuja el resorte
    // de la cabeza, que se asienta solo (como un asentimiento real).
    const isListening = effectiveState === "escuchando";
    if (isListening && this.audioFrame?.userOnset) {
      this.nodSpring.vel += 1.5;
    }
    this.listenNod = this.nodSpring.update(0, dt);

    const {
      boneTargets,
      exprTargets,
      hipsX,
      hipsY,
      hipsZ,
      leftHandPreset,
      rightHandPreset,
    } = this._computeTargets(effectiveState, elapsed, smoothLevel, life);

    // Número de pasos de simulación de este frame (paso fijo de 120 Hz).
    const physSteps = this.physAccumulator.steps(dt);

    let curHipsX = this.hipsXSpring.val;
    let curHipsY = this.hipsYSpring.val;
    let curHipsZ = this.hipsZSpring.val;
    for (let s = 0; s < physSteps; s++) {
      curHipsX = this.hipsXSpring.update(hipsX, this.physAccumulator.step);
      curHipsY = this.hipsYSpring.update(hipsY, this.physAccumulator.step);
      curHipsZ = this.hipsZSpring.update(hipsZ, this.physAccumulator.step);
    }
    const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");
    if (hipsNode && !this.isAnimationClipPlaying) {
      hipsNode.position.set(
        this.baseHipsPos.x + curHipsX,
        this.baseHipsPos.y + curHipsY,
        this.baseHipsPos.z + curHipsZ
      );
    }

    this.lookAtTarget.position.x = damp(this.lookAtTarget.position.x, gaze.offsetX, 22, dt);
    this.lookAtTarget.position.y = damp(
      this.lookAtTarget.position.y,
      this.headWorldY + gaze.offsetY,
      22,
      dt
    );

    const softnessMult = this.actionTransitionTimer > 0
      ? 0.78 + 0.22 * (1 - this.actionTransitionTimer / 0.42)
      : (this.stanceTransitionTimer > 0 ? 0.82 : 1.0);

    if (vrm?.lookAt) {
      // El seguimiento ocular se mantiene activo incluso durante bailes y poses
      // para que el personaje conserve la mirada viva hacia el usuario/cámara.
      vrm.lookAt.autoUpdate = true;
    } else if (vrm?.humanoid) {
      // Seguimiento ocular para rigs FBX/GLB genéricos sin vrm.lookAt
      const eyeYaw = clamp((this.lookAtTarget.position.x || 0) * 0.16, -0.11, 0.11);
      const eyePitch = clamp(-((this.lookAtTarget.position.y || this.headWorldY) - this.headWorldY) * 0.12, -0.08, 0.08);
      for (const eyeKey of ["leftEye", "rightEye"]) {
        const eyeNode = vrm.humanoid.getNormalizedBoneNode(eyeKey);
        if (eyeNode) {
          eyeNode.rotation.y = damp(eyeNode.rotation.y || 0, eyeYaw, 18, dt);
          eyeNode.rotation.x = damp(eyeNode.rotation.x || 0, eyePitch, 18, dt);
        }
      }
    }

    if (this.isAnimationClipPlaying) {
      // Si hay una animación FBX/VRMA activa, preservamos los huesos del clip y realineamos los resortes
      for (const boneName of Object.keys(boneTargets)) {
        const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
        if (node && this.springs[boneName]) {
          this.springs[boneName].reset(node.rotation.x, node.rotation.y, node.rotation.z);
        }
      }
    } else {
      // Cinemática procedural física normal.
      // Se integra con paso fijo (120 Hz) para que la inercia, el rebote y el
      // retardo por hueso sean idénticos a 30, 60 o 144 fps.
      for (let s = 0; s < physSteps; s++) {
        const simTime = this.physAccumulator.advance();
        for (const [boneName, tgt] of Object.entries(boneTargets)) {
          const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
          if (!node) continue;

          let spring = this.springs[boneName];
          if (!spring) {
            const prof = BONE_SPRING_PROFILES[boneName] || DEFAULT_BONE_PROFILE;
            spring = new SpringRot3(prof);
            spring.reset(node.rotation.x, node.rotation.y, node.rotation.z);
            this.springs[boneName] = spring;
          }

          spring.pushTarget(tgt.x, tgt.y, tgt.z, simTime);
          spring.update(this.physAccumulator.step, simTime, softnessMult);
        }
      }

      // Si no hubo ningún sub-paso (frame muy rápido) se registra igualmente el
      // objetivo para que el hueso no se quede congelado.
      if (physSteps === 0) {
        for (const [boneName, tgt] of Object.entries(boneTargets)) {
          const spring = this.springs[boneName];
          if (!spring) continue;
          spring.pushTarget(tgt.x, tgt.y, tgt.z, this.physAccumulator.time);
        }
      }

      for (const [boneName] of Object.entries(boneTargets)) {
        const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
        const spring = this.springs[boneName];
        if (!node || !spring) continue;
        node.rotation.set(spring.x, spring.y, spring.z);
      }

      // Solver IK 3D de precisión en cuaterniones para posturas de contacto y arcos
      this._applyStateArmIK(vrm, effectiveState, elapsed, dt, life);

      // Articulación completa de los 30 huesos falángicos de las manos acopladas a la respiración y prosodia
      applyHandPoseSmooth(vrm.humanoid, "left", leftHandPreset, dt, this.fingerState, this.breathWave, 0, this.signs, this.springs?.leftHand);
      applyHandPoseSmooth(vrm.humanoid, "right", rightHandPreset, dt, this.fingerState, this.breathWave, smoothLevel, this.signs, this.springs?.rightHand);
    }

    // 5. Motor de Expresión Facial Universal Multi-Modelo (4 Canales Anatómicos Ortogonales: Cejas, Ojos, Boca/Colmillo, FX)
    // Intenciones de cejas propias del estado: concentracion (ceja baja de
    // concentracion) y confusion (cejas exterioreslevantadas).
    this.face.intent.concentration =
      effectiveState === "pensando" ||
      effectiveState === "pensando_arquitectura" ||
      effectiveState === "programando" ||
      effectiveState === "navegando_web"
        ? 0.45
        : 0;
    this.face.intent.confusion =
      effectiveState === "confundido" || effectiveState === "confundida" ? 0.55 : 0;

    // El motor facial suaviza las emociones (ataque rapido / liberacion lenta),
    // genera el acento de cejas y calcula los visemas con coarticulacion real
    // a partir de la envolvente de audio y de los acentos prosodicos.
    const faceOut = this.face.updateExpression(dt, {
      emotions: exprTargets,
      brow: this.face.intent.brow,
      audio: this.audioFrame,
    });

    const aa = faceOut.aa;
    const oh = faceOut.oh;
    const ih = faceOut.ih;
    const ou = faceOut.ou;
    const ee = faceOut.ee;
    const speechTotal = faceOut.speechTotal;
    // El lip-sync modula la boca; la voz por si sola no debe activar una sonrisa.
    const exprMouthScale = clamp(1.0 - speechTotal * 0.55, 0.28, 1.0);

    // Receta canónica de las 4 zonas faciales independientes (sin colisiones entre zonas)
    const zones = {
      brow: { type: "neutral", w: 0 },
      eye: { mode: "open", w: 0 },
      mouth: { shape: "neutral", w: 0, fang: "none", fangW: 0 },
      fx: { blush: clamp(faceOut.blush || 0, 0, 1), tears: 0, gloom: 0 },
    };

    if (effectiveState === "tsundere" || effectiveState === "puchero") {
      zones.brow = { type: "angry", w: 0.88 };
      zones.eye = { mode: "jitome", w: 0.62 };
      zones.mouth = { shape: "pout", w: 0.74, fang: "none", fangW: 0 };
      zones.fx.blush = 0.90;
    } else if (effectiveState === "tehepero") {
      const winkPulse = Math.max(0, 1 - Math.abs((this.stateElapsed || 0) - 0.18) / 0.18);
      zones.brow = { type: "fun", w: 0.85 };
      zones.eye = { mode: winkPulse > 0.05 ? "wink_right_joy" : "open", w: winkPulse };
      zones.mouth = { shape: "tehepero", w: 0.92, fang: "single", fangW: 0.68 };
      zones.fx.blush = 0.65;
    } else if (effectiveState === "smug" || effectiveState === "niyari") {
      zones.brow = { type: "fun", w: 0.88 };
      zones.eye = { mode: "smug", w: 0.62 };
      zones.mouth = { shape: "smug", w: 0.68, fang: "right", fangW: 0.72 };
      zones.fx.blush = 0.30;
    } else if (effectiveState === "deredere" || effectiveState === "enamorada") {
      zones.brow = { type: "joy", w: 0.88 };
      zones.eye = { mode: "heart", w: 0.95 };
      zones.mouth = { shape: "smile_open", w: 0.85, fang: "none", fangW: 0 };
      zones.fx.blush = 1.0;
    } else if (effectiveState === "shock_anime" || effectiveState === "nani") {
      zones.brow = { type: "surprised", w: 1.0 };
      zones.eye = { mode: "shock", w: 1.0 };
      zones.mouth = { shape: "shock", w: 0.90, fang: "none", fangW: 0 };
      zones.fx.blush = 0.0;
      zones.fx.tears = 0.22;
      zones.fx.gloom = 1.0;
    } else if (effectiveState === "nya_cat" || effectiveState === "nya") {
      zones.brow = { type: "fun", w: 0.90 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "cat_omega", w: 0.68, fang: "both", fangW: 0.72 };
      zones.fx.blush = 0.60;
    } else if (effectiveState === "llorar" || effectiveState === "berrinche") {
      zones.brow = { type: "sorrow", w: 1.0 };
      zones.eye = { mode: "cry", w: 1.0 };
      zones.mouth = { shape: "cry", w: 0.90, fang: "none", fangW: 0 };
      zones.fx.blush = 0.65;
      zones.fx.tears = 1.0;
    } else if (effectiveState === "modo_gaming_dormida" || effectiveState === "dormida") {
      zones.brow = { type: "fun", w: 0.35 };
      zones.eye = { mode: "closed_sleep", w: 1.0 };
      zones.mouth = { shape: "sleep_breath", w: 0.40, fang: "none", fangW: 0 };
      zones.fx.blush = 0.30;
    } else if (effectiveState === "skirt_full_allow") {
      zones.brow = { type: "fun", w: 0.85 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_open", w: 0.56, fang: "single", fangW: 0.36 };
      zones.fx.blush = 0.85;
    } else if (this.headpatTimer > 0) {
      const headpatElapsed = Math.max(0, 1.65 - this.headpatTimer);
      const eyePulse = Math.max(0, Math.sin(headpatElapsed * 3.1)) * 0.48;
      zones.brow = { type: "joy", w: 0.48 };
      zones.eye = { mode: eyePulse > 0.06 ? "closed_joy" : "open", w: eyePulse };
      zones.mouth = { shape: "cat_omega", w: 0.48, fang: "single", fangW: 0.30 };
      zones.fx.blush = 0.62;
    } else if (effectiveState === "belly_tickles" || effectiveState === "cosquillas") {
      const eyePulse = Math.max(0, Math.sin((this.stateElapsed || 0) * 4.0)) * 0.58;
      zones.brow = { type: "joy", w: 0.62 };
      zones.eye = { mode: eyePulse > 0.08 ? "closed_joy" : "open", w: eyePulse };
      zones.mouth = { shape: "smile_open", w: 0.66, fang: "single", fangW: 0.30 };
      zones.fx.blush = 0.68;
    } else if (effectiveState === "belly_defend" || effectiveState === "skirt_rejected_angry") {
      zones.brow = { type: "angry", w: 0.92 };
      zones.eye = { mode: "jitome", w: 0.64 };
      zones.mouth = { shape: "pout", w: 0.76, fang: "none", fangW: 0 };
      zones.fx.blush = 0.90;
    } else if (effectiveState === "skirt_shy_allow") {
      zones.brow = { type: "sorrow", w: 0.78 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "pout", w: 0.42, fang: "none", fangW: 0 };
      zones.fx.blush = 1.0;
    } else if (effectiveState === "face_caress" || effectiveState === "hair_brush") {
      zones.brow = { type: "joy", w: 0.48 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.42, fang: "none", fangW: 0 };
      zones.fx.blush = 0.62;
    } else if (effectiveState === "hair_pull" || effectiveState === "cloth_pull" || effectiveState === "skirt_brush" || effectiveState === "cloth_brush") {
      zones.brow = { type: "surprised", w: 0.72 };
      zones.eye = { mode: "shock", w: 0.62 };
      zones.mouth = { shape: "pout", w: 0.62, fang: "none", fangW: 0 };
      zones.fx.blush = 0.78;
    } else if (effectiveState === "hand_touch") {
      zones.brow = { type: "joy", w: 0.42 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.32, fang: "none", fangW: 0 };
      zones.fx.blush = 0.32;
    } else if (
      effectiveState === "celebrando" ||
      effectiveState === "alegre" ||
      effectiveState === "victoria" ||
      effectiveState === "festejo_paz"
    ) {
      zones.brow = { type: "joy", w: 0.68 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_open", w: 0.62, fang: "single", fangW: 0.28 };
    } else if (effectiveState === "asentir") {
      zones.brow = { type: "joy", w: 0.22 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.14, fang: "none", fangW: 0 };
    } else if (effectiveState === "timida" || effectiveState === "apenada") {
      zones.brow = { type: "sorrow", w: 0.68 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "pout", w: 0.34, fang: "none", fangW: 0 };
      zones.fx.blush = 1.0;
    } else if (effectiveState === "pensando" || effectiveState === "pensando_arquitectura") {
      zones.brow = { type: "fun", w: 0.45 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "neutral", w: 0, fang: "none", fangW: 0 };
    } else if (effectiveState === "confundido" || effectiveState === "confundida") {
      zones.brow = { type: "sorrow", w: 0.78 };
      zones.eye = { mode: "shock", w: 0.55 };
      zones.mouth = { shape: "pout", w: 0.55, fang: "none", fangW: 0 };
    } else if (effectiveState === "saludo") {
      zones.brow = { type: "fun", w: 0.30 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.24, fang: "none", fangW: 0 };
    } else if (effectiveState === "escuchando") {
      zones.brow = { type: "fun", w: 0.24 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "neutral", w: 0, fang: "none", fangW: 0 };
    } else if (effectiveState === "hablando" || effectiveState === "speaking") {
      zones.brow = { type: "fun", w: clamp(faceOut.browAccent * 0.32, 0.08, 0.28) };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "neutral", w: 0, fang: "none", fangW: 0 };
    } else if (effectiveState === "explicando" || effectiveState === "senalar") {
      zones.brow = { type: "fun", w: 0.22 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "neutral", w: 0, fang: "none", fangW: 0 };
    } else if (effectiveState === "negar") {
      zones.brow = { type: "angry", w: 0.20 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "pout", w: 0.16, fang: "none", fangW: 0 };
    } else if (effectiveState === "idle_hum_dance") {
      zones.brow = { type: "joy", w: 0.24 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.20, fang: "none", fangW: 0 };
    } else if (effectiveState === "idle_check_nails") {
      zones.brow = { type: "fun", w: 0.22 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "smile_closed", w: 0.12, fang: "none", fangW: 0 };
    } else if (effectiveState === "idle_stretch" || effectiveState === "estirarse") {
      zones.brow = { type: "fun", w: 0.18 };
      zones.eye = { mode: "open", w: 0 };
      zones.mouth = { shape: "neutral", w: 0, fang: "none", fangW: 0 };
    } else if (effectiveState === "idle_sleepy_nod" || effectiveState === "bostezo") {
      zones.brow = { type: "fun", w: 0.16 };
      zones.eye = { mode: "fun_open", w: 0.24 };
      zones.mouth = { shape: "sleep_breath", w: 0.16, fang: "none", fangW: 0 };
    } else {
      // Estados estándar / reposo / habla / saludo: mantener ojos abiertos y expresivos sin sobrecierre
      const joyLevel = faceOut.happy || 0;
      const sadLevel = faceOut.sad || 0;
      const angryLevel = faceOut.angry || 0;
      const surpLevel = faceOut.surprised || 0;

      if (angryLevel > 0.25 && angryLevel >= sadLevel && angryLevel >= joyLevel) {
        zones.brow = { type: "angry", w: clamp(angryLevel, 0, 1) };
        zones.eye = { mode: "jitome", w: clamp(angryLevel * 0.75, 0, 0.85) };
        zones.mouth = { shape: "pout", w: clamp(angryLevel * 0.70, 0, 0.85), fang: "none", fangW: 0 };
      } else if (sadLevel > 0.25 && sadLevel >= joyLevel) {
        zones.brow = { type: "sorrow", w: clamp(sadLevel, 0, 1) };
        zones.eye = { mode: "cry", w: clamp(sadLevel * 0.70, 0, 0.85) };
        zones.mouth = { shape: "pout", w: clamp(sadLevel * 0.65, 0, 0.80), fang: "none", fangW: 0 };
      } else if (surpLevel > 0.25 && surpLevel >= joyLevel) {
        zones.brow = { type: "surprised", w: clamp(surpLevel, 0, 1) };
        zones.eye = { mode: "shock", w: clamp(surpLevel * 0.80, 0, 0.90) };
        zones.mouth = { shape: "shock", w: clamp(surpLevel * 0.65, 0, 0.80), fang: "none", fangW: 0 };
      } else if (joyLevel > 0.24) {
        zones.brow = { type: "fun", w: clamp(joyLevel * 0.85, 0, 0.90) };
        zones.eye = { mode: "fun_open", w: clamp(joyLevel * 0.85, 0, 0.85) };
        zones.mouth = {
          shape: joyLevel > 0.75 ? "smile_open" : "smile_closed",
          w: clamp(joyLevel * 0.78, 0, 0.85),
          fang: "none",
          fangW: 0,
        };
      }
    }

    // Vida de las cejas: micro-variacion continua + acento prosodico en los
    // picos de voz. Sin esto las cejas quedan congeladas en la receta del
    // estado y el rostro se lee como una mascara.
    if (zones.brow.type === "angry" || zones.brow.type === "sorrow") {
      zones.brow.w = clamp(zones.brow.w + faceOut.browWobble * 0.02, 0, 1);
    } else {
      zones.brow.w = clamp(
        zones.brow.w * (1 + faceOut.browAccent * 0.16) + faceOut.browWobble * 0.035,
        0,
        1
      );
    }

    // Canales de ceja ortogonales (VRM 1.0) derivados de la receta del estado
    const browChannels = {
      innerUp: Math.max(faceOut.browInnerUp, 0),
      down: Math.max(faceOut.browDown, 0),
      outerUpL: Math.max(faceOut.browOuterUpL, 0),
      outerUpR: Math.max(faceOut.browOuterUpR, 0),
    };
    if (zones.brow.type === "angry") {
      browChannels.down = Math.max(browChannels.down, zones.brow.w);
    } else if (zones.brow.type === "sorrow") {
      browChannels.innerUp = Math.max(browChannels.innerUp, zones.brow.w * 0.55);
      browChannels.outerUpL = Math.max(browChannels.outerUpL, zones.brow.w);
      browChannels.outerUpR = Math.max(browChannels.outerUpR, zones.brow.w);
    } else if (zones.brow.type === "surprised") {
      browChannels.innerUp = Math.max(browChannels.innerUp, zones.brow.w);
    } else if (zones.brow.type === "joy" || zones.brow.type === "fun") {
      browChannels.innerUp = Math.max(browChannels.innerUp, zones.brow.w * 0.45);
      browChannels.outerUpL = Math.max(browChannels.outerUpL, zones.brow.w * 0.25);
      browChannels.outerUpR = Math.max(browChannels.outerUpR, zones.brow.w * 0.25);
    }

    const profile = this.facialRigProfile || this._analyzeFacialRig(vrm);
    const directTargets = {};
    const exp = vrm.expressionManager;

    if (profile.archetype === "VROID_ATOMIC") {
      // PERFIL 1: VRoid Atómico (Hatsune Miku, Alice Chan, 4638934083462534908)
      // Se anulan al 100% los presets Fcl_ALL_* compuestos para evitar colisiones de párpados y boca
      if (exp) {
        for (const k of ["happy", "sad", "angry", "relaxed", "surprised", "blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh"]) {
          this._applyExpression(exp, k, 0, 24, dt);
        }
      }

      // 1. Canal Cejas (Fcl_BRW_*)
      if (zones.brow.type === "angry") directTargets.Fcl_BRW_Angry = zones.brow.w;
      else if (zones.brow.type === "sorrow") directTargets.Fcl_BRW_Sorrow = zones.brow.w;
      else if (zones.brow.type === "joy") directTargets.Fcl_BRW_Joy = zones.brow.w;
      else if (zones.brow.type === "fun") directTargets.Fcl_BRW_Fun = zones.brow.w;
      else if (zones.brow.type === "surprised") directTargets.Fcl_BRW_Surprised = zones.brow.w;

      // 2. Canal Ojos y Párpados (Fcl_EYE_*) con presupuesto estricto <= 1.0 por párpado
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      const openScale = clamp(1.0 - blinkVal, 0, 1);
      if (em === "closed_sleep") {
        directTargets.Fcl_EYE_Close = 1.0;
      } else if (em === "closed_joy") {
        directTargets.Fcl_EYE_Joy = ew;
      } else if (em === "wink_right_joy") {
        directTargets.Fcl_EYE_Joy_R = ew;
      } else if (em === "wink_left_joy") {
        directTargets.Fcl_EYE_Joy_L = ew;
      } else if (em === "wink_left_soft") {
        directTargets.Fcl_EYE_Close_L = ew;
        directTargets.Fcl_EYE_Fun = clamp(0.45, 0, 1.0 - ew);
      } else if (em === "jitome") {
        directTargets.Fcl_EYE_Angry = ew * openScale;
        directTargets.Fcl_EYE_Spread = ew * 0.40;
        if (blinkVal > 0.05) directTargets.Fcl_EYE_Close = blinkVal;
      } else if (em === "smug") {
        const leftWink = 0.16 * openScale;
        directTargets.Fcl_EYE_Close_L = leftWink;
        directTargets.Fcl_EYE_Angry = ew * 0.42 * openScale;
        directTargets.Fcl_EYE_Fun = Math.min(ew * 0.72, 0.96 - leftWink) * openScale;
        if (blinkVal > 0.05) directTargets.Fcl_EYE_Close = blinkVal;
      } else if (em === "heart") {
        directTargets.Fcl_EYE_Fun = 0.95 * openScale;
        if (blinkVal > 0.05) directTargets.Fcl_EYE_Joy = blinkVal;
      } else if (em === "shock") {
        directTargets.Fcl_EYE_Surprised = ew;
        if (ew > 0.75) {
          directTargets.Fcl_EYE_Spread = ew * 0.90;
          directTargets.Fcl_EYE_Highlight_Hide = ew;
        }
      } else if (em === "cry") {
        const sobPulse = 0.25 * Math.max(0, Math.sin(elapsed * 8.0));
        directTargets.Fcl_EYE_Close = sobPulse;
        directTargets.Fcl_EYE_Sorrow = clamp(ew * (1.0 - sobPulse), 0, 1.0 - sobPulse);
      } else if (em === "fun_open") {
        directTargets.Fcl_EYE_Fun = ew * openScale;
        if (blinkVal > 0.05) directTargets.Fcl_EYE_Close = blinkVal;
      } else {
        if (blinkVal > 0.01) directTargets.Fcl_EYE_Close = blinkVal;
      }

      // 3. Canal Boca y Colmillos (Fcl_MTH_* y Fcl_HA_*) con presupuesto normalizado <= 1.0
      const ms = zones.mouth.shape;
      const mw = zones.mouth.w * exprMouthScale;
      if (ms === "tehepero") {
        directTargets.Fcl_MTH_Fun = mw * 0.85;
        directTargets.Fcl_MTH_Small = mw * 0.25;
      } else if (ms === "smug") {
        directTargets.Fcl_MTH_Fun = mw;
      } else if (ms === "pout") {
        directTargets.Fcl_MTH_Small = mw * 0.52;
        directTargets.Fcl_MTH_Up = mw * 0.24;
        directTargets.Fcl_MTH_Angry = mw * 0.36;
      } else if (ms === "cat_omega") {
        directTargets.Fcl_MTH_Up = mw * 0.75;
        directTargets.Fcl_MTH_Fun = mw * 0.25;
      } else if (ms === "smile_open") {
        directTargets.Fcl_MTH_Joy = mw;
      } else if (ms === "smile_closed") {
        directTargets.Fcl_MTH_Fun = mw;
      } else if (ms === "shock") {
        directTargets.Fcl_MTH_Surprised = mw;
      } else if (ms === "cry") {
        directTargets.Fcl_MTH_Sorrow = mw;
      } else if (ms === "sleep_breath") {
        directTargets.Fcl_MTH_Small = (0.32 + 0.14 * Math.sin(elapsed * 1.5)) * exprMouthScale;
      }

      if (zones.mouth.fang === "both") {
        directTargets.Fcl_MTH_SkinFung = zones.mouth.fangW * exprMouthScale;
        directTargets.Fcl_HA_Fung1 = zones.mouth.fangW;
      } else if (zones.mouth.fang === "right") {
        directTargets.Fcl_MTH_SkinFung_R = zones.mouth.fangW * exprMouthScale;
        directTargets.Fcl_HA_Fung2 = zones.mouth.fangW;
      } else if (zones.mouth.fang === "single") {
        directTargets.Fcl_HA_Fung1 = zones.mouth.fangW;
      }

      if (speechTotal > 0.01) {
        directTargets.Fcl_MTH_A = (directTargets.Fcl_MTH_A || 0) + aa;
        directTargets.Fcl_MTH_I = (directTargets.Fcl_MTH_I || 0) + ih;
        directTargets.Fcl_MTH_U = (directTargets.Fcl_MTH_U || 0) + ou;
        directTargets.Fcl_MTH_E = (directTargets.Fcl_MTH_E || 0) + ee;
        directTargets.Fcl_MTH_O = (directTargets.Fcl_MTH_O || 0) + oh;
      }

      // Normalización estricta del presupuesto de apertura de boca en VRoid (<= 1.0)
      const vroidMouthKeys = [
        "Fcl_MTH_Up", "Fcl_MTH_Down", "Fcl_MTH_Angry", "Fcl_MTH_Small", "Fcl_MTH_Large",
        "Fcl_MTH_Fun", "Fcl_MTH_Joy", "Fcl_MTH_Sorrow", "Fcl_MTH_Surprised",
        "Fcl_MTH_A", "Fcl_MTH_I", "Fcl_MTH_U", "Fcl_MTH_E", "Fcl_MTH_O"
      ];
      let mSum = 0;
      for (const mk of vroidMouthKeys) mSum += directTargets[mk] || 0;
      if (mSum > 1.0) {
        const scaleM = 1.0 / mSum;
        for (const mk of vroidMouthKeys) {
          if (directTargets[mk]) directTargets[mk] *= scaleM;
        }
      }
    } else if (profile.archetype === "MMD_JAPANESE") {
      // PERFIL 2: MMD / VTuber Japonés Nativo (ej. rakkun.vrm)
      if (exp) {
        for (const k of ["happy", "sad", "angry", "relaxed", "surprised", "blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh"]) {
          this._applyExpression(exp, k, 0, 24, dt);
        }
      }

      // 1. Cejas (上/下 solo se habilitan más abajo si el rig confirma que son cejas)
      directTargets["上"] = 0;
      directTargets["下"] = 0;
      if (zones.brow.type === "angry") directTargets["怒り"] = zones.brow.w;
      else if (zones.brow.type === "sorrow" || zones.brow.type === "surprised") directTargets["困る"] = zones.brow.w * (zones.brow.type === "surprised" ? 0.45 : 1.0);
      else if (zones.brow.type === "joy" || zones.brow.type === "fun") directTargets["にこり"] = zones.brow.w;

      // Hatsune Miku NT expone elevación, descenso y cejas izquierda/derecha.
      // Otros rigs MMD reutilizan 上/下 para controles de mirada, así que los
      // activamos solo cuando están presentes los morphs de ceja de este rig.
      const hasMikuNtBrows =
        profile.allMorphs.has("左眉下げ") && profile.allMorphs.has("右眉下げ");
      const browDrop = zones.brow.type === "angry"
        ? zones.brow.w * 0.24
        : zones.brow.type === "sorrow"
        ? zones.brow.w * 0.16
        : 0;
      directTargets["上"] = hasMikuNtBrows && (zones.brow.type === "joy" || zones.brow.type === "fun" || zones.brow.type === "surprised")
        ? zones.brow.w * 0.28
        : 0;
      directTargets["下"] = hasMikuNtBrows && (zones.brow.type === "angry" || zones.brow.type === "sorrow")
        ? zones.brow.w * 0.20
        : 0;
      directTargets["左眉下げ"] = browDrop;
      directTargets["右眉下げ"] = browDrop;

      // 2. Ojos (máximo 1 morph de cierre por ojo)
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      if (em === "closed_sleep") {
        directTargets["まばたき"] = 1.0;
      } else if (em === "closed_joy") {
        directTargets["笑い"] = ew;
      } else if (em === "wink_right_joy") {
        directTargets["ウィンク右"] = ew;
        directTargets["ウィンク２右"] = ew;
        directTargets["ｳｨﾝｸ２右"] = ew;
      } else if (em === "wink_left_joy") {
        directTargets["ウィンク"] = ew;
        directTargets["ウィンク２"] = ew;
      } else if (em === "wink_left_soft") {
        directTargets["はぅ"] = ew * 0.88;
        directTargets["じと目"] = ew * 0.65;
      } else if (em === "jitome") {
        directTargets["じと目"] = ew;
      } else if (em === "smug") {
        directTargets["じと目"] = ew * 0.65;
        directTargets["ｷﾘｯ"] = ew * 0.45;
      } else if (em === "heart") {
        directTargets["はぁと"] = 1.0;
        directTargets["星目"] = 0.70;
        if (blinkVal > 0.05) directTargets["笑い"] = blinkVal;
      } else if (em === "shock") {
        directTargets["びっくり"] = ew;
        if (ew > 0.75) {
          directTargets["恐ろしい子！"] = ew;
          directTargets["瞳小"] = ew * 0.85;
          directTargets["光下"] = ew;
          directTargets["光小"] = ew * 0.55;
        }
      } else if (em === "cry") {
        directTargets["なごみ"] = ew * 0.85;
      } else if (em === "fun_open") {
        if (blinkVal > 0.05) directTargets["笑い"] = blinkVal;
      } else {
        if (blinkVal > 0.01) directTargets["まばたき"] = blinkVal;
      }

      // El FBX conserva morphs de dirección ocular que su exportación VRM no
      // tiene. Se mezclan suavemente con el movimiento de los huesos oculares.
      const gazeY = clamp((gaze?.offsetY || 0) / 0.14, -1, 1);
      directTargets["Looking Up"] = Math.max(0, gazeY) * 0.72;
      directTargets["Looking Down"] = Math.max(0, -gazeY) * 0.72;

      if (effectiveState === "nya_cat" || effectiveState === "nya") {
        directTargets["はちゅ目"] = 0.32;
        directTargets["ω□"] = 0.24;
      }
      if (effectiveState === "mareado" || effectiveState === "confundido") {
        directTargets["グルグル"] = effectiveState === "mareado" ? 0.82 : 0.28;
      }
      if (effectiveState === "pensando" || effectiveState === "pensando_arquitectura") {
        directTargets["真面目"] = 0.48;
      }
      if (effectiveState === "celebrando" || effectiveState === "victoria" || effectiveState === "festejo_paz" || effectiveState === "dance_breakdance" || effectiveState === "baile_loser") {
        // Los dos morphs mueven las cebolletas del modelo al frente para los
        // festejos y bailes; al terminar, el mezclador los devuelve a reposo.
        directTargets["ネギ左"] = 0.82;
        directTargets["ネギ右"] = 0.82;
      }

      // 3. Boca y Colmillos
      const ms = zones.mouth.shape;
      const mw = zones.mouth.w * exprMouthScale;
      if (ms === "tehepero") {
        directTargets["ぺろっ"] = mw;
        directTargets["舌前"] = mw * 0.62;
        directTargets["舌曲げ下"] = mw * 0.24;
      } else if (ms === "smug") {
        directTargets["にやり"] = mw;
      } else if (ms === "pout") {
        directTargets["∧"] = mw * 0.80;
        directTargets["▲"] = mw * 0.55;
        directTargets["口角下げ"] = mw * 0.35;
      } else if (ms === "cat_omega") {
        directTargets["ω"] = mw;
      } else if (ms === "smile_open") {
        directTargets["ワ"] = mw;
        directTargets["口角広げ"] = mw * 0.42;
      } else if (ms === "smile_closed") {
        directTargets["口角上げ"] = mw;
      } else if (ms === "shock") {
        directTargets["▲"] = mw * 0.85;
      } else if (ms === "cry") {
        directTargets["ん"] = mw * 0.30;
        directTargets["口角下げ"] = mw * 0.45;
      } else if (ms === "sleep_breath") {
        directTargets["ん"] = (0.25 + 0.12 * Math.sin(elapsed * 1.5)) * exprMouthScale;
      }

      if (zones.mouth.fang === "both") {
        directTargets["八重歯左"] = zones.mouth.fangW;
        directTargets["八重歯右"] = zones.mouth.fangW;
      } else if (zones.mouth.fang === "right") {
        directTargets["八重歯右"] = zones.mouth.fangW;
      } else if (zones.mouth.fang === "single") {
        directTargets["八重歯右"] = zones.mouth.fangW * 0.72;
      }

      if (speechTotal > 0.01) {
        directTargets["あ"] = aa;
        directTargets["い"] = ih;
        directTargets["う"] = ou;
        directTargets["え"] = ee;
        directTargets["お"] = oh;
        // El FBX incluye también visemas VRC; sus cinco vocales son copias
        // geométricas de あ/い/う/え/お, por eso no las duplicamos. Sí usamos
        // silencio y el cierre PP en los inicios prosódicos de la voz.
        directTargets["vrc.v_sil"] = 0;
        directTargets["vrc.v_PP"] = clamp((this.speakOnsetPulse || 0) * 0.26, 0, 0.26);
      } else {
        directTargets["vrc.v_sil"] = 1;
      }

      // 4. Mejillas y FX nativos
      directTargets["照れ"] = zones.fx.blush;
      directTargets["チーク"] = zones.fx.blush * 0.58;
      directTargets["涙"] = zones.fx.tears;
      directTargets["がーん"] = zones.fx.gloom;

      // Cuando el paquete trae sus propias poses faciales Unity, se usan como
      // autoría nativa del estado y se mantienen por encima de la receta
      // genérica. Mirada y lip-sync siguen siendo capas vivas del asistente.
      const nativeFacePreset = this._modelFacePresetForState(effectiveState);
      if (nativeFacePreset) {
        Object.assign(directTargets, nativeFacePreset);

        const presetGazeY = clamp((gaze?.offsetY || 0) / 0.14, -1, 1);
        directTargets["Looking Up"] = Math.max(0, presetGazeY) * 0.72;
        directTargets["Looking Down"] = Math.max(0, -presetGazeY) * 0.72;
        if (speechTotal > 0.01) {
          directTargets["あ"] = aa;
          directTargets["い"] = ih;
          directTargets["う"] = ou;
          directTargets["え"] = ee;
          directTargets["お"] = oh;
          directTargets["vrc.v_sil"] = 0;
          directTargets["vrc.v_PP"] = clamp((this.speakOnsetPulse || 0) * 0.26, 0, 0.26);
        } else {
          directTargets["vrc.v_sil"] = 1;
        }
        if (blinkVal > 0.02 && effectiveState !== "tehepero") {
          directTargets["まばたき"] = Math.max(directTargets["まばたき"] || 0, blinkVal);
        }
      }
    } else if (profile.archetype === "CUSTOM_ROMAJI") {
      // PERFIL 3: Custom Romaji / VRChat Booth (ej. 1387880372248538184.vrm - YoiFace / CMayuD)
      // Se desactivan los presets VRM base porque en este modelo comparten el índice 0 (párpado) entre Blink, Angry y Sorrow
      if (exp) {
        for (const k of ["happy", "sad", "angry", "relaxed", "surprised", "blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh"]) {
          this._applyExpression(exp, k, 0, 24, dt);
        }
      }

      // 1. Cejas (CMayuD)
      if (zones.brow.type === "angry") directTargets.Oko = zones.brow.w;
      else if (zones.brow.type === "sorrow") directTargets.Koma = zones.brow.w;
      else if (zones.brow.type === "joy" || zones.brow.type === "fun") {
        directTargets.Up = zones.brow.w * 0.65;
        directTargets.Yowa = zones.brow.w * 0.25;
      } else if (zones.brow.type === "surprised") {
        directTargets.Up = zones.brow.w;
      }

      // 2. Ojos (YoiFace) con presupuesto estricto <= 1.0 por párpado
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      if (em === "closed_sleep") {
        directTargets.blink_left = 1.0;
        directTargets.blink_right = 1.0;
      } else if (em === "closed_joy") {
        directTargets.Nico_L = ew;
        directTargets.Nico_R = ew;
      } else if (em === "wink_right_joy") {
        directTargets.Nico_R = ew;
        directTargets.lowerlid_left = 0.55;
      } else if (em === "wink_left_joy") {
        directTargets.Nico_L = ew;
        directTargets.lowerlid_right = 0.55;
      } else if (em === "wink_left_soft") {
        directTargets.Jito_L = ew;
        directTargets.lowerlid_left = 0.45;
        directTargets.lowerlid_right = 0.45;
      } else if (em === "jitome") {
        directTargets.Jito_L = ew;
        directTargets.Jito_R = ew;
      } else if (em === "smug") {
        directTargets.Jito_L = ew * 0.72;
        directTargets.Jito_R = ew * 0.48;
        directTargets.lowerlid_left = 0.65;
        directTargets.lowerlid_right = 0.65;
      } else if (em === "heart") {
        directTargets.lowerlid_left = 0.85;
        directTargets.lowerlid_right = 0.85;
        directTargets.MeKatachi = 0.65;
        if (blinkVal > 0.05) {
          directTargets.Nico_L = blinkVal;
          directTargets.Nico_R = blinkVal;
        }
      } else if (em === "shock") {
        directTargets.MeHiraki = ew;
      } else if (em === "cry") {
        directTargets.lowerlid_left = 1.0;
        directTargets.lowerlid_right = 1.0;
        directTargets.Jito_L = 0.35;
        directTargets.Jito_R = 0.35;
      } else if (em === "fun_open") {
        directTargets.lowerlid_left = ew * 0.78;
        directTargets.lowerlid_right = ew * 0.78;
        if (blinkVal > 0.05) {
          directTargets.blink_left = blinkVal;
          directTargets.blink_right = blinkVal;
        }
      } else {
        if (blinkVal > 0.01) {
          directTargets.blink_left = blinkVal;
          directTargets.blink_right = blinkVal;
        }
      }

      // 3. Boca (YoiFace)
      const ms = zones.mouth.shape;
      const mw = zones.mouth.w * exprMouthScale;
      if (ms === "tehepero" || ms === "smug" || ms === "smile_open" || ms === "smile_closed") {
        directTargets.KutiWara = mw;
      } else if (ms === "pout" || ms === "cry") {
        directTargets.KuchiTogari = mw;
      } else if (ms === "cat_omega") {
        directTargets.KuchiTogari = mw * 0.65;
        directTargets.KutiWara = mw * 0.35;
      } else if (ms === "shock") {
        directTargets.v_oh = mw * 0.75;
      } else if (ms === "sleep_breath") {
        directTargets.Kuchi_S = 0.45 * exprMouthScale;
        directTargets.v_ou = (0.20 + 0.10 * Math.sin(elapsed * 1.5)) * exprMouthScale;
      }

      if (speechTotal > 0.01) {
        directTargets.v_aa = (directTargets.v_aa || 0) + aa;
        directTargets.v_ih = (directTargets.v_ih || 0) + ih;
        directTargets.v_ou = (directTargets.v_ou || 0) + ou;
        directTargets.v_ee = (directTargets.v_ee || 0) + ee;
        directTargets.v_oh = (directTargets.v_oh || 0) + oh;
      }
    } else if (profile.archetype === "ARKIT_CUSTOM") {
      // PERFIL 4: ARKit / Custom Toggle (ej. REPO_VRM.vrm)
      if (exp) {
        for (const k of ["happy", "sad", "angry", "relaxed", "surprised", "blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh"]) {
          this._applyExpression(exp, k, 0, 24, dt);
        }
      }

      const em = zones.eye.mode;
      const ew = zones.eye.w;
      if (em === "closed_sleep") {
        directTargets.eyeBlinkLeft = 1.0;
        directTargets.eyeBlinkRight = 1.0;
      } else if (em === "closed_joy") {
        directTargets.eyeBlinkLeft = ew;
        directTargets.eyeBlinkRight = ew;
      } else if (em === "wink_right_joy") {
        directTargets.eyeBlinkRight = ew;
        directTargets.Cute_Eyes = ew * 0.65;
      } else if (em === "wink_left_joy") {
        directTargets.eyeBlinkLeft = ew;
        directTargets.Cute_Eyes = ew * 0.65;
      } else if (em === "jitome" || em === "smug") {
        directTargets.eyeBlinkLeft = 0.48;
        directTargets.eyeBlinkRight = em === "smug" ? 0.35 : 0.48;
      } else if (em === "heart" || em === "fun_open") {
        directTargets.Cute_Eyes = ew;
        if (blinkVal > 0.05) {
          directTargets.eyeBlinkLeft = blinkVal;
          directTargets.eyeBlinkRight = blinkVal;
        }
      } else if (em === "shock") {
        directTargets.eyeWideLeft = ew;
        directTargets.eyeWideRight = ew;
        directTargets.Tiny_Eyes = ew * 0.85;
      } else if (em === "cry") {
        directTargets.Cute_Eyes = 0.85;
        directTargets.eyeBlinkLeft = 0.45;
        directTargets.eyeBlinkRight = 0.45;
      } else if (blinkVal > 0.01) {
        directTargets.eyeBlinkLeft = blinkVal;
        directTargets.eyeBlinkRight = blinkVal;
      }

      const ms = zones.mouth.shape;
      const mw = zones.mouth.w * exprMouthScale;
      let jaw = speechTotal > 0.01 ? clamp(aa * 0.9 + oh * 0.7 + ou * 0.4 + ee * 0.5, 0, 1) : 0;
      if (ms === "smile_open" || ms === "shock" || ms === "tehepero" || ms === "cry") {
        jaw = Math.max(jaw, mw * 0.65);
      } else if (ms === "sleep_breath") {
        jaw = Math.max(jaw, (0.15 + 0.08 * Math.sin(elapsed * 1.5)) * exprMouthScale);
      }
      directTargets.jawOpen = jaw;
    } else {
      // PERFIL 5: VRM Estándar Puro (VRM 0.x / 1.0 universal: Miku, Rakkun, Alice, etc.)
      if (exp) {
        const safeEmotions = { happy: 0, sad: 0, angry: 0, relaxed: 0, surprised: 0 };
        let safeBlink = 0, safeBlinkL = 0, safeBlinkR = 0;
        let extraAa = 0, extraOh = 0, extraOu = 0;

        if (effectiveState === "tehepero") {
          // Tehepero anime maestro: guiño derecho + sonrisa radiante + boquita entreabierta
          safeBlinkR = 0.96;
          safeEmotions.happy = 0.82;
          extraAa = 0.16 * exprMouthScale;
        } else if (effectiveState === "smug" || effectiveState === "niyari") {
          // Smug / Pícara: sonrisa confiada + ojos entrecerrados con superioridad
          safeEmotions.happy = 0.72;
          safeEmotions.relaxed = 0.45;
          safeBlink = 0.26;
          safeBlinkL = 0.18;
        } else if (effectiveState === "tsundere" || effectiveState === "puchero") {
          // Tsundere: ceño ligeramente fruncido + puchero orgulloso
          safeEmotions.angry = 0.68;
          safeEmotions.surprised = 0.12;
          safeBlink = 0.10;
        } else if (effectiveState === "deredere" || effectiveState === "enamorada") {
          // Deredere: afecto pleno + felicidad radiante
          safeEmotions.happy = 0.98;
          safeEmotions.relaxed = 0.45;
          safeBlink = 0.08;
        } else if (effectiveState === "shock_anime" || effectiveState === "nani") {
          // Shock: ojos muy abiertos + boca redonda
          safeEmotions.surprised = 1.0;
          extraOh = 0.58 * exprMouthScale;
        } else if (effectiveState === "nya_cat" || effectiveState === "nya") {
          // Felina / Nya: sonrisa alegre y traviesa
          safeEmotions.happy = 0.88;
          safeBlink = 0.16;
          extraAa = 0.12 * exprMouthScale;
        } else if (effectiveState === "llorar" || effectiveState === "berrinche") {
          // Llorar: tristeza profunda con labios curvados
          safeEmotions.sad = 0.95;
          extraOu = 0.24 * exprMouthScale;
        } else if (effectiveState === "dormida" || effectiveState === "modo_gaming_dormida") {
          // Dormida: ojos cerrados suaves + relajación total
          safeBlink = 1.0;
          safeEmotions.relaxed = 0.85;
          extraOu = (0.12 + 0.08 * Math.sin(elapsed * 1.5)) * exprMouthScale;
        } else {
          // Base expresiva continua del motor facial + modulación viva de ojos y parpadeo biológico
          safeEmotions.happy = clamp(faceOut.happy || 0, 0, 1);
          safeEmotions.relaxed = clamp(faceOut.relaxed || 0, 0, 1);
          safeEmotions.sad = clamp(faceOut.sad || 0, 0, 1);
          safeEmotions.angry = clamp(faceOut.angry || 0, 0, 1);
          safeEmotions.surprised = clamp(faceOut.surprised || 0, 0, 1);

          if (zones.eye.mode === "closed_sleep") {
            safeBlink = 1.0;
          } else if (zones.eye.mode === "closed_joy") {
            safeBlink = Math.max(zones.eye.w * 0.25, blinkVal);
          } else if (zones.eye.mode === "wink_right_joy") {
            safeBlinkR = zones.eye.w;
            safeEmotions.happy = Math.max(safeEmotions.happy, 0.48);
          } else if (zones.eye.mode === "wink_left_joy" || zones.eye.mode === "wink_left_soft") {
            safeBlinkL = zones.eye.w;
            safeEmotions.happy = Math.max(safeEmotions.happy, 0.40);
          } else if (zones.eye.mode === "jitome") {
            safeEmotions.angry = Math.max(safeEmotions.angry, zones.eye.w * 0.78);
            safeBlink = Math.max(blinkVal, 0.16);
          } else if (zones.eye.mode === "smug" || zones.eye.mode === "heart") {
            safeEmotions.relaxed = Math.max(safeEmotions.relaxed, zones.eye.w * 0.85);
            safeBlink = blinkVal;
          } else if (zones.eye.mode === "fun_open") {
            safeEmotions.happy = Math.max(safeEmotions.happy, (faceOut.happy || 0) * 0.95);
            safeEmotions.relaxed = Math.max(safeEmotions.relaxed, zones.eye.w * 0.55);
            safeBlink = blinkVal;
          } else if (zones.eye.mode === "shock") {
            safeEmotions.surprised = Math.max(safeEmotions.surprised, zones.eye.w);
            safeBlink = blinkVal * 0.35;
          } else if (zones.eye.mode === "cry") {
            safeEmotions.sad = Math.max(safeEmotions.sad, zones.eye.w);
            safeBlink = blinkVal;
          } else {
            safeBlink = blinkVal;
          }
        }

        // El canal VRM estándar "happy" suele mezclar boca y párpados en un
        // solo morph. Limitarlo conserva la sonrisa sin convertirla en ojos
        // cerrados; los rigs con canales atómicos usan sus recetas propias.
        safeEmotions.happy = clamp(safeEmotions.happy, 0, 0.58);

        for (const [k, v] of Object.entries(safeEmotions)) {
          this._applyExpression(exp, k, v, 14, dt);
        }
        this._applyExpression(exp, "blink", safeBlink, 30, dt);
        this._applyExpression(exp, "blinkLeft", safeBlinkL, 20, dt);
        this._applyExpression(exp, "blinkRight", safeBlinkR, 20, dt);

        this._applyExpression(exp, "aa", Math.max(aa * exprMouthScale, extraAa), 28, dt);
        this._applyExpression(exp, "oh", Math.max(oh * exprMouthScale, extraOh), 24, dt);
        this._applyExpression(exp, "ih", ih * exprMouthScale, 24, dt);
        this._applyExpression(exp, "ou", Math.max(ou * exprMouthScale, extraOu), 22, dt);
        this._applyExpression(exp, "ee", ee * exprMouthScale, 22, dt);

        // Cejas: los VRM estándar (1.0) exponen las cejas como grupos de
        // expresión independientes. Sin este canal el rostro se lee plano.
        if (this.faceCaps?.hasBrow) {
          this._setExpressionValue(exp, "browInnerUp", browChannels.innerUp);
          this._setExpressionValue(exp, "browDown", browChannels.down);
          this._setExpressionValue(exp, "browOuterUpLeft", browChannels.outerUpL);
          this._setExpressionValue(exp, "browOuterUpRight", browChannels.outerUpR);
        }
      }
    }

    if (exp && this.physicsSystem?.capabilities?.customBlushName) {
      this._applyExpression(exp, this.physicsSystem.capabilities.customBlushName, zones.fx.blush, 12, dt);
    }

    if (this.blushMat) {
      // Si el modelo ya tiene un blendshape nativo de rubor (ej. 照れ en rakkun), no duplicar con planos 3D
      const planeOpacity = profile.hasNativeBlushMorph ? 0.0 : clamp(zones.fx.blush * 0.78, 0, 0.85);
      this.blushMat.opacity = damp(this.blushMat.opacity || 0, planeOpacity, 14, dt);
    }

    // Física de pelo, ropa y contenido suelto (anim/cloth.js).
    // Aquí se activan la gravedad y la caída de rigidez por cadena, y se
    // generan las ráfagas: el pelo cuelga, oscila y puede "posarse".
    let skipJoints = null;
    if (this.physicsSystem?.activeClothPull?.grabbed?.length) {
      skipJoints = new Set(this.physicsSystem.activeClothPull.grabbed.map((g) => g.joint));
    }

    this.cloth.apply(vrm, {
      elapsed,
      dt,
      dragging: this.isDragging,
      dragVelocity: this.isDragging ? this.dragVel : null,
      skipJoints,
    });

    // Actualización del núcleo VRM (cinemática humanoide, lookAt y expresiones base)
    vrm.update(dt);

    // Aplicación amortiguada de canales atómicos directos post-vrm.update con recorte matemático [0.0, 1.0]
    if (this.faceMorphMeshes && this.faceMorphMeshes.length > 0) {
      if (!this.directMorphState) this.directMorphState = {};

      if (profile.archetype !== "STANDARD_VRM") {
        const allTrackedKeys = new Set([
          ...Object.keys(this.directMorphState),
          ...Object.keys(directTargets),
        ]);

        for (const mKey of allTrackedKeys) {
          const targetVal = clamp(directTargets[mKey] || 0, 0, 1);
          const curVal = this.directMorphState[mKey] || 0;
          const nextVal = damp(curVal, targetVal, 18, dt);
          const finalVal = nextVal < 0.001 && targetVal === 0 ? 0 : nextVal;
          this.directMorphState[mKey] = finalVal;

          for (const mesh of (this.faceMorphMeshes || [])) {
            const idx = mesh.morphTargetDictionary?.[mKey];
            if (idx !== undefined && mesh.morphTargetInfluences) {
              mesh.morphTargetInfluences[idx] = clamp(finalVal, 0, 1);
            }
          }
        }
      }

      // Garantía universal: ningún morphTargetInfluence en ninguna malla puede exceder [0.0, 1.0]
      for (const mesh of (this.faceMorphMeshes || [])) {
        const inf = mesh.morphTargetInfluences;
        if (!inf) continue;
        for (let i = 0; i < inf.length; i++) {
          if (inf[i] > 1.0) inf[i] = 1.0;
          else if (inf[i] < 0.0) inf[i] = 0.0;
        }
      }
    }
  }
}
