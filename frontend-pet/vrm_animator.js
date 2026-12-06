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

/**
 * Utilidades matemÃ¡ticas y de interpolaciÃ³n fÃ­sica
 */
function damp(current, target, speed, dt) {
  return current + (target - current) * (1 - Math.exp(-speed * dt));
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Generador de ruido orgÃ¡nico multifrecuencia (aproximaciÃ³n fractal pseudo-Perlin).
 */
function organicNoise(t, seed = 0) {
  return (
    Math.sin(t * 1.05 + seed) * 0.52 +
    Math.sin(t * 2.21 + seed * 2.3) * 0.31 +
    Math.sin(t * 0.42 + seed * 3.7) * 0.17
  );
}

/**
 * Curva de ritmo expresivo "Slow-In / Slow-Out" con retenciÃ³n en los extremos.
 */
function expressiveWave(t, seed = 0) {
  const s = Math.sin(t + seed);
  const c = Math.sin(t * 0.5 + seed * 1.7) * 0.25;
  const shaped = Math.sign(s) * (1 - Math.pow(1 - Math.abs(s), 1.65));
  return clamp(shaped * 0.82 + c, -1, 1);
}

/**
 * Pulso asimÃ©trico con anticipaciÃ³n.
 */
function asymmetricPulse(t, seed = 0) {
  const phase = (t + seed) % (Math.PI * 2);
  const raw = Math.sin(phase) + 0.35 * Math.sin(phase * 2.0 - 0.6);
  return clamp(raw * 0.78, -1, 1);
}

/**
 * Sistema de resortes fÃ­sicos de 2do orden (Spring-Damper) para rotaciones Euler en 3 ejes.
 * La implementaciÃ³n vive en anim/body.js: incluye retardo de objetivo por
 * hueso (solapamiento anatomico), ratio de amortiguacion configurable y tope
 * de rebote.
 */

export function calibrateVrmSigns(vrm) {
  const signs = {
    armDownSign: -1,
    armForwardSign: 1,
    armRaiseXSign: -1,
  };
  const humanoid = vrm?.humanoid;
  if (!humanoid) return signs;

  const lUpper = humanoid.getNormalizedBoneNode("leftUpperArm");
  const lLower = humanoid.getNormalizedBoneNode("leftLowerArm");
  const lHand = humanoid.getNormalizedBoneNode("leftHand");
  if (!lUpper || !lLower) return signs;

  const p0 = new THREE.Vector3();
  const pTest = new THREE.Vector3();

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
  fist: {
    Thumb: [0.55, 0.65, 0.45],
    Index: [1.20, 1.30, 0.95],
    Middle: [1.25, 1.35, 0.95],
    Ring: [1.30, 1.35, 0.95],
    Little: [1.35, 1.40, 0.95],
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
 * Diccionario maestro de morph targets anime (japonÃ©s, inglÃ©s y VRoid)
 */
export const ANIME_MORPH_GROUPS = {
  blush: ["ç…§ã‚Œ", "cheek", "blush", "tere", "Pink", "Red"],
  tehepero: ["ã¦ã¸ãºã‚", "ã¦ã¸ãºã‚ï¼’", "ãºã‚ã£", "tongue", "f_tehepero", "Fcl_MTH_Fun"],
  winkRight: ["ã‚¦ã‚£ãƒ³ã‚¯å³", "ã‚¦ã‚£ãƒ³ã‚¯ï¼’å³", "wink_r", "Fcl_EYE_Joy_R", "Fcl_EYE_Close_R", "blinkRight"],
  winkLeft: ["ã‚¦ã‚£ãƒ³ã‚¯", "ã‚¦ã‚£ãƒ³ã‚¯ï¼’", "wink", "wink_l", "Fcl_EYE_Joy_L", "Fcl_EYE_Close_L", "blinkLeft"],
  jitome: ["ã˜ã¨ç›®", "jitome", "stare", "disdain", "Fcl_EYE_Angry"],
  nikkori: ["ã«ã£ã“ã‚Š", "ã«ã“ã‚Š", "ç¬‘ã„", "smile_eyes", "Fcl_EYE_Joy"],
  smug: ["ã«ã‚„ã‚Š", "ã«ã‚„ã‚Šï¼’", "smug", "smirk", "grin", "ï½·ï¾˜ï½¯"],
  catMouth: ["Ï‰", "Ï‰â–¡", "cat_mouth", "nya"],
  fang: ["çŠ¬æ­¯", "ç‹¼æ­¯", "é¯Šé­šé½’", "fang", "Fcl_HA_Fung1", "Fcl_MTH_SkinFung"],
  heartEyes: ["ã¯ãã¨", "heart", "heart_eyes", "Cute_Eyes_Toggle"],
  starEyes: ["æ˜Ÿç›®", "star", "star_eyes"],
  shock: ["æã‚ã—ã„å­ï¼", "ãŒãƒ¼ã‚“", "çž³å°", "ã³ã£ãã‚Š", "shock", "scared", "Tiny_Eyes_Toggle", "Fcl_EYE_Highlight_Hide"],
  tears: ["æ¶™", "tear", "tears", "cry"],
  pout: ["å›°ã‚‹", "å›°ã‚‹å·¦", "pout", "f_pout", "Fcl_BRW_Sorrow"],
  anger: ["æ€’ã‚Š", "æ€’ã‚Šå·¦", "anger", "angry_brow", "Fcl_BRW_Angry"],
};

/**
 * Articula las treinta articulaciones manuales de VRMHumanoid con respiraciÃ³n orgÃ¡nica,
 * micro-desfase falÃ¡ngico independiente y acumulador persistente sin vibraciÃ³n ni reset.
 */
export function applyHandPoseSmooth(humanoid, side, presetName, dt, state = null, breathWave = 0, speakingEnergy = 0) {
  if (!humanoid) return;
  const preset = HAND_POSE_PRESETS[presetName] || HAND_POSE_PRESETS.relaxed;
  const zSign = side === "left" ? 1 : -1;
  const ySign = side === "left" ? 1 : -1;

  const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"];

  fingers.forEach((finger, fIdx) => {
    const curls = preset[finger] || [0.2, 0.2, 0.1];
    const phalanges = finger === "Thumb"
      ? ["Metacarpal", "Proximal", "Distal"]
      : ["Proximal", "Intermediate", "Distal"];

    // Micro-desfase orgánico por dedo para respiración viva de la mano (sin temblor ni vibración)
    const fingerPhase = fIdx * 0.18;
    const isRelaxedType = presetName === "relaxed" || presetName === "hold_skirt";
    const breathCurlOffset = isRelaxedType ? (breathWave - 0.45) * 0.025 : 0;
    const speechJitter = (isRelaxedType && side === "right" && speakingEnergy > 0.08)
      ? Math.sin(fingerPhase * 2.0) * (speakingEnergy * 0.015)
      : 0;

    phalanges.forEach((phalanx, pIdx) => {
      let boneName = `${side}${finger}${phalanx}`;
      let node = humanoid.getNormalizedBoneNode(boneName);
      if (!node && finger === "Thumb" && phalanx === "Metacarpal") {
        node = humanoid.getNormalizedBoneNode(`${side}ThumbProximal`);
      }
      if (!node) return;

      const targetCurl = Math.max(0, curls[pIdx] + breathCurlOffset + speechJitter);

      if (state) {
        const curZ = state[`${boneName}_z`] ?? node.rotation.z;
        const curY = state[`${boneName}_y`] ?? node.rotation.y;
        const curX = state[`${boneName}_x`] ?? node.rotation.x;

        if (finger === "Thumb") {
          const nextY = damp(curY, targetCurl * ySign * 0.85, 18, dt);
          const nextZ = damp(curZ, targetCurl * zSign * 0.40, 18, dt);
          const nextX = damp(curX, 0, 18, dt);
          state[`${boneName}_y`] = nextY;
          state[`${boneName}_z`] = nextZ;
          state[`${boneName}_x`] = nextX;
          node.rotation.set(nextX, nextY, nextZ);
        } else {
          const targetZ = targetCurl * zSign;
          const targetSpreadY = (finger === "Index" ? -0.06 : finger === "Middle" ? 0.03 : 0) * ySign;
          const nextZ = damp(curZ, targetZ, 18, dt);
          const nextY = damp(curY, targetSpreadY, 18, dt);
          const nextX = damp(curX, 0, 18, dt);
          state[`${boneName}_z`] = nextZ;
          state[`${boneName}_y`] = nextY;
          state[`${boneName}_x`] = nextX;
          node.rotation.set(nextX, nextY, nextZ);
        }
      } else {
        const smoothing = 1 - Math.exp(-18 * dt);
        if (finger === "Thumb") {
          node.rotation.y += (targetCurl * ySign * 0.85 - node.rotation.y) * smoothing;
          node.rotation.z += (targetCurl * zSign * 0.40 - node.rotation.z) * smoothing;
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
 * Inspector DinÃ¡mico de Modelos VRM, CalibraciÃ³n de FÃ­sicas y Colisiones AnatÃ³micas Multi-Zona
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
      skirtJoints: [],
      hairJoints: [],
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
  }

  attachVrm(vrm, currentScale = 1.0) {
    this.cleanupHitboxes();
    this.vrm = vrm;
    if (!vrm) return;

    if (this.scene && !this.cursorColliderNode.parent) {
      this.scene.add(this.cursorColliderNode);
    }

    this.inspectModelCapabilities(vrm);
    this.calibrateSpringBoneColliders(vrm, currentScale);
    this.injectCursorColliderIntoSpringBones(vrm);
    this.buildAnatomicalHitboxes(vrm);
  }

  inspectModelCapabilities(vrm) {
    this.capabilities = {
      hasSkirt: false,
      hasLongHair: false,
      hasAnimalEars: false,
      hasTail: false,
      skirtJoints: [],
      hairJoints: [],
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
      } else if (/tail|shippo/i.test(name) && jointWorldPos.y < hipsPos.y + 0.15) {
        this.capabilities.hasTail = true;
      } else if (/hair|bang|twin|ponytail|side|ahoge|braid/i.test(name) || jointWorldPos.y > headPos.y - 0.25) {
        this.capabilities.hasLongHair = true;
        this.capabilities.hairJoints.push(joint);
      }
    }
  }

  calibrateSpringBoneColliders(vrm, scaleFactor = 1.0) {
    const manager = vrm?.springBoneManager;
    if (!manager || !manager.colliders) return;

    // Los colisores NO deben encogerse mucho: con el radio al 50% el pelo y la
    // falda se hunden dentro del cuerpo en vez de descansar sobre los hombros
    // y la cadera, y la tela queda desinflada (el aspecto "tieso").
    const REDUCTION_FACTOR = 0.85;
    for (const collider of manager.colliders) {
      if (collider === this.cursorSpringCollider) continue;
      if (collider.shape && typeof collider.shape.radius === "number") {
        if (collider._originalRadius === undefined) {
          collider._originalRadius = collider.shape.radius;
        }
        const boneName = (collider.name || collider.parent?.name || "").toLowerCase();
        const factor = boneName.includes("head") || boneName.includes("face") ? 0.9 : REDUCTION_FACTOR;
        collider.shape.radius = collider._originalRadius * factor * scaleFactor;
      }
    }
  }

  injectCursorColliderIntoSpringBones(vrm) {
    const manager = vrm?.springBoneManager;
    if (!manager) return;

    if (manager.colliders && typeof manager.colliders.add === "function") {
      manager.colliders.add(this.cursorSpringCollider);
    } else if (Array.isArray(manager.colliders) && !manager.colliders.includes(this.cursorSpringCollider)) {
      manager.colliders.push(this.cursorSpringCollider);
    }

    const interactiveJoints = [
      ...this.capabilities.skirtJoints,
      ...this.capabilities.hairJoints,
    ];

    for (const joint of interactiveJoints) {
      if (Array.isArray(joint.colliderGroups)) {
        if (!joint.colliderGroups.includes(this.cursorColliderGroup)) {
          joint.colliderGroups.push(this.cursorColliderGroup);
        }
      }
    }
  }

  buildAnatomicalHitboxes(vrm) {
    const h = vrm?.humanoid;
    if (!h) return;

    const mat = new THREE.MeshBasicMaterial({ visible: false });
    const addZone = (boneName, geometry, offset, zoneType) => {
      const bone = h.getNormalizedBoneNode(boneName) || h.getRawBoneNode?.(boneName);
      if (!bone) return;
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.position.copy(offset);
      mesh.userData = { type: zoneType, boneName };
      bone.add(mesh);
      this.anatomicalHitboxes.push(mesh);
    };

    addZone("head", new THREE.SphereGeometry(0.13, 12, 12), new THREE.Vector3(0, 0.12, 0.0), "head");
    addZone("head", new THREE.SphereGeometry(0.10, 12, 12), new THREE.Vector3(0, 0.02, 0.06), "face");
    addZone("chest", new THREE.CapsuleGeometry(0.11, 0.10, 4, 8), new THREE.Vector3(0, 0.04, 0.03), "chest");
    addZone("spine", new THREE.SphereGeometry(0.115, 12, 12), new THREE.Vector3(0, 0.03, 0.04), "belly");
    addZone("hips", new THREE.CylinderGeometry(0.15, 0.24, 0.28, 16), new THREE.Vector3(0, -0.08, 0.0), "skirt");
    addZone("leftHand", new THREE.SphereGeometry(0.065, 8, 8), new THREE.Vector3(0, 0, 0), "hand_left");
    addZone("rightHand", new THREE.SphereGeometry(0.065, 8, 8), new THREE.Vector3(0, 0, 0), "hand_right");
  }

  updateCursorPhysics(worldPoint, activeZone, trustLevel = 50, isDraggingUp = false) {
    if (!worldPoint || !activeZone) {
      this.cursorColliderShape.radius = 0.0;
      return { reaction: "none" };
    }

    this.cursorColliderNode.position.copy(worldPoint);

    if (activeZone === "head") {
      this.cursorColliderShape.radius = 0.075;
      return { reaction: "head_physics" };
    }

    if (activeZone === "face") {
      this.cursorColliderShape.radius = 0.045;
      return { reaction: "face_caress" };
    }

    if (activeZone === "belly") {
      this.cursorColliderShape.radius = 0.055;
      return { reaction: trustLevel < 30 ? "belly_defend" : "belly_tickles" };
    }

    if (activeZone === "skirt" && this.capabilities.hasSkirt) {
      if (isDraggingUp) {
        if (trustLevel < 40) {
          this.cursorColliderShape.radius = 0.0;
          return { reaction: "skirt_rejected_angry" };
        } else if (trustLevel < 75) {
          this.cursorColliderShape.radius = 0.055;
          return { reaction: "skirt_shy_allow" };
        } else {
          this.cursorColliderShape.radius = 0.095;
          return { reaction: "skirt_full_allow" };
        }
      }
      this.cursorColliderShape.radius = 0.045;
      return { reaction: "skirt_brush" };
    }

    if (activeZone === "hand_left" || activeZone === "hand_right") {
      this.cursorColliderShape.radius = 0.035;
      return { reaction: "hand_touch" };
    }

    this.cursorColliderShape.radius = 0.0;
    return { reaction: "none" };
  }

  cleanupHitboxes() {
    for (const mesh of this.anatomicalHitboxes) {
      if (mesh.parent) mesh.parent.remove(mesh);
      mesh.geometry?.dispose();
    }
    this.anatomicalHitboxes = [];
  }
}

/**
 * Motor CronolÃ³gico Horario y Calendario Festivo (ChronoFestiveManager)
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
 * Planificador AutÃ³nomo de Comportamientos en Reposo (IdleBehaviorScheduler)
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
    this.signs = { armDownSign: 1, armForwardSign: -1, armRaiseXSign: 1 };
    this.springs = {};

    this.hipsXSpring = new SpringVal(82, 0.86);
    this.hipsYSpring = new SpringVal(95, 0.88);
    this.hipsZSpring = new SpringVal(82, 0.86);
    // Paso fijo de simulaciÃ³n (120 Hz): inercia y rebote idÃ©nticos a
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
    this.face = new FaceController({ capabilities: {}, rng: sessionRng });
    this.cloth = new ClothTuner({ rng: sessionRng });
    this.life = new LifeDirector({ rng: sessionRng });
    this.audioFrame = { env: 0, peak: 0, onset: false };
    this.activeWinkRequest = null;

    this.physicsSystem = new VrmInteractionAndPhysicsSystem();
    this.idleScheduler = new IdleBehaviorScheduler();
    this.chronoManager = new ChronoFestiveManager();

    this.isDragging = false;
    this.dragVel = { x: 0, y: 0 };

    // RotaciÃ³n 3D del usuario (Girar 360Â° con clic derecho)
    this.userRotationY = 0;

    // FÃ­sica de caÃ­da y amortiguaciÃ³n de aterrizaje al soltar
    this.landingFlexTimer = 0;
    this.landingFlexAmount = 0;

    // Micro-movilidad autÃ³noma en el espacio (DeambulaciÃ³n y pasos en reposo)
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

  triggerManualWalk() {
    this.isRoamMoving = true;
    this.roamProgress = 0;
    this.roamStartX = this.roamCurrentX;
    const minMove = 0.16;
    let targetX = (Math.random() - 0.5) * 0.42;
    if (Math.abs(targetX - this.roamStartX) < minMove) {
      const dir = targetX >= this.roamStartX ? 1 : -1;
      targetX = this.roamStartX + dir * (minMove + Math.random() * 0.12);
    }
    this.roamTargetX = THREE.MathUtils.clamp(targetX, -0.22, 0.22);
    const dist = Math.abs(this.roamTargetX - this.roamStartX);
    const stepDist = 0.085;
    const steps = Math.max(2, Math.round(dist / stepDist));
    this.roamTotalSteps = steps;
    this.roamDuration = steps * 0.44;
  }

  triggerSpecialAnim(name, duration = 3.5) {
    this.currentSpecialAnim = name;
    this.specialAnimTimer = duration;
  }

  calibrateSpringBoneColliders(scaleFactor = 1.0) {
    if (this.currentVrm) {
      this.physicsSystem.calibrateSpringBoneColliders(this.currentVrm, scaleFactor);
    }
  }

  updateCursorPhysics(worldPoint, activeZone, trustLevel = 50, isDraggingUp = false) {
    return this.physicsSystem.updateCursorPhysics(worldPoint, activeZone, trustLevel, isDraggingUp);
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
      });

      // CalibraciÃ³n dinÃ¡mica respecto al hueso del ojo del modelo para adaptarse a cualquier proporciÃ³n de cabeza
      let cheekY = 0.025;
      let cheekX = 0.062;
      let cheekZ = 0.088;
      const lEye = this.currentVrm?.humanoid?.getNormalizedBoneNode("leftEye");
      if (lEye) {
        const hPos = new THREE.Vector3();
        const ePos = new THREE.Vector3();
        headNode.getWorldPosition(hPos);
        lEye.getWorldPosition(ePos);
        const dy = ePos.y - hPos.y;
        const dx = Math.abs(ePos.x - hPos.x);
        if (dy > 0.02 && dy < 0.16) {
          cheekY = dy - 0.028;
        }
        if (dx > 0.015 && dx < 0.09) {
          cheekX = Math.max(0.052, dx * 1.35);
        }
      }

      const geo = new THREE.PlaneGeometry(0.052, 0.034);
      const leftBlush = new THREE.Mesh(geo, blushMat);
      leftBlush.position.set(-cheekX, cheekY, cheekZ);
      leftBlush.rotation.set(-0.05, 0.25, 0.08);

      const rightBlush = new THREE.Mesh(geo, blushMat);
      rightBlush.position.set(cheekX, cheekY, cheekZ);
      rightBlush.rotation.set(-0.05, -0.25, -0.08);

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
   * en primitives[0].extras.targetNames y Three.js genera claves numÃ©ricas ("0", "1", ...).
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
   * IntrospecciÃ³n automÃ¡tica de capacidades y arquitectura del rig facial del VRM cargado.
   * Clasifica el modelo en uno de los 5 perfiles universales para evitar colisiones de vÃ©rtices.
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
      allMorphs.has("ã¾ã°ãŸã") ||
      allMorphs.has("ã˜ã¨ç›®") ||
      allMorphs.has("ã¦ã¸ãºã‚") ||
      allMorphs.has("ã«ã‚„ã‚Š");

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
      allMorphs.has("ç…§ã‚Œ") ||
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

  attachVrm(vrm, scene = null, camera = null, scale = 1.0) {
    this.currentVrm = vrm;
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

  _computeTargets(state, elapsed, smoothLevel, life = null) {
    const { armDownSign: D, armForwardSign: F, armRaiseXSign: RX } = this.signs;
    const b = this._boneTargets;

    const tCore = elapsed;
    const tTorso = elapsed - 0.07;
    const tChest = elapsed - 0.12;
    const tHead = elapsed - 0.17;
    const tHands = elapsed - 0.23;

    // RespiraciÃ³n biomÃ³rfica asimÃ©trica (1.5s inhalaciÃ³n activa, 2.3s exhalaciÃ³n relajante = 3.8s ciclo)
    const breathPeriod = 3.8;
    const bPhase = (((tTorso % breathPeriod) + breathPeriod) % breathPeriod) / breathPeriod;
    let breathWave = 0;
    if (bPhase < 0.395) {
      // InhalaciÃ³n activa: subida suave cuadrÃ¡tica con expansiÃ³n torÃ¡cica
      const u = bPhase / 0.395;
      const s = Math.sin(u * Math.PI * 0.5);
      breathWave = s * s;
    } else {
      // ExhalaciÃ³n pasiva: caÃ­da gradual cosenoidal relajante
      const u = (bPhase - 0.395) / 0.605;
      breathWave = 0.5 + 0.5 * Math.cos(u * Math.PI);
    }
    this.breathWave = breathWave;

    const chestRise = breathWave * 0.034;
    const shoulderBreath = Math.max(0, breathWave - 0.12) * 0.038;
    const spineInhalePitch = (breathWave - 0.35) * -0.024; // ExpansiÃ³n torÃ¡cica hacia atrÃ¡s al inhalar

    // Micro-cabeceo y relajaciÃ³n de cejas biolÃ³gicos acoplados al parpadeo (Firma de Kyoto Animation)
    const blinkDip = Math.sin(clamp(this.currentBlinkVal || 0, 0, 1) * Math.PI) * 0.016;

    const coreSwayX = organicNoise(tCore * 0.62, 1.2);
    const coreSwayZ = organicNoise(tCore * 0.48, 4.5);
    const torsoSway = organicNoise(tTorso * 0.62, 2.4);
    const headDriftX = organicNoise(tHead * 0.58, 3.8) * 0.055;
    const headDriftY = organicNoise(tHead * 0.44, 5.1) * 0.085;
    const headDriftZ = organicNoise(tHead * 0.50, 7.2) * 0.045;

    let hipsX = coreSwayX * 0.012;
    let hipsY = breathWave * 0.010 - Math.abs(hipsX) * 0.15;
    let hipsZ = coreSwayZ * 0.012;

    let leftHandPreset = "relaxed";
    let rightHandPreset = "relaxed";
    // Seguimiento de cabeza heredado (nombres antiguos conservados): ahora
    // procede del motor facial, con zona muerta y velocidad maxima real.
    const eyeLeadX = this.face.headPitch;
    const eyeLeadY = this.face.headYaw;

    // Copia efimera: ningun estado puede dejar valores "pegados" en el
    // objeto de expresiones persistente (fuera de los 6 canales base).
    const exprTargets = { ...this._exprTargets };
    exprTargets.happy = 0.08;
    exprTargets.sad = 0;
    exprTargets.angry = 0;
    exprTargets.relaxed = 0.16;
    exprTargets.surprised = 0;
    exprTargets.blush = 0;

    let microSpinePitch = 0;
    let microShoulderLift = 0;
    let microHeadTiltZ = 0;
    let microHeadTurnY = 0;
    let microArmLift = 0;

    // Micro-gestos de vida (suspirar, inclinar la cabeza): los produce el
    // LifeDirector, que los programa con su propio ritmo aperiodico.
    if (life?.microGesture) {
      const p = life.microGesture.p;
      const envelope = life.microGesture.envelope;

      if (life.microGesture.type === "sigh") {
        const sighCurve = Math.sin(p * Math.PI * 1.4);
        microSpinePitch = sighCurve * -0.055;
        microShoulderLift = Math.max(0, sighCurve) * 0.065;
        hipsY += sighCurve * 0.014;
        exprTargets.relaxed += envelope * 0.42;
      } else if (life.microGesture.type === "curious_tilt") {
        microHeadTiltZ = envelope * -0.16;
        microHeadTurnY = envelope * 0.1;
        hipsZ += envelope * 0.018;
        exprTargets.happy += envelope * 0.28;
        exprTargets.surprised += envelope * 0.14;
      }
    }

    // La cabeza sigue a la mirada con zona muerta y velocidad maxima humana
    // (ver FaceController.updateGaze). Antes la cabeza apenas acompanaba a
    // los ojos (~5 grados), por lo que el personaje parecia un busto rigido.
    const headYaw = this.face.headYaw;
    const headPitch = this.face.headPitch;

    const hipRollZ = -hipsX * 1.45;
    this._setBoneTarget(b, "hips", hipsZ * 0.8, coreSwayX * 0.065, hipRollZ);
    this._setBoneTarget(
      b,
      "spine",
      chestRise + spineInhalePitch + microSpinePitch - hipsZ * 0.5,
      -torsoSway * 0.055,
      -hipRollZ * 0.65 - torsoSway * 0.03
    );
    this._setBoneTarget(
      b,
      "chest",
      chestRise * 1.15,
      -torsoSway * 0.04,
      -hipRollZ * 0.45
    );
    this._setBoneTarget(
      b,
      "neck",
      headPitch * 0.35 - chestRise * 0.25 + blinkDip * 0.4 + this.listenNod * 0.14,
      microHeadTurnY * 0.45 + headYaw * 0.45,
      -hipRollZ * 0.15 + microHeadTiltZ * 0.35
    );
    this._setBoneTarget(
      b,
      "head",
      headDriftX + headPitch * 0.65 + blinkDip + this.listenNod * 0.26,
      headDriftY + microHeadTurnY + headYaw * 0.55,
      headDriftZ + microHeadTiltZ
    );

    const baseShLift = shoulderBreath + microShoulderLift;
    this._setBoneTarget(b, "leftShoulder", 0, F * 0.03, D * (-0.04 - baseShLift));
    this._setBoneTarget(b, "rightShoulder", 0, -F * 0.03, -D * (-0.04 - baseShLift));

    const armSwingL = organicNoise(tHands * 0.65, 6.1) * 0.04;
    const armSwingR = organicNoise(tHands * 0.65, 8.4) * 0.04;
    this._setBoneTarget(
      b,
      "leftUpperArm",
      RX * (0.09 + armSwingL),
      F * 0.08,
      D * (1.16 - microArmLift + shoulderBreath * 0.4)
    );
    this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * (0.32 + Math.max(0, armSwingL)), 0);
    this._setBoneTarget(b, "leftHand", -0.05, F * 0.08, D * 0.06);

    this._setBoneTarget(
      b,
      "rightUpperArm",
      RX * (0.09 + armSwingR),
      -F * 0.08,
      -D * (1.16 - microArmLift + shoulderBreath * 0.4)
    );
    this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.32 + Math.max(0, armSwingR)), 0);
    this._setBoneTarget(b, "rightHand", -0.05, -F * 0.08, -D * 0.06);

    const legCompZ = hipsX * 1.15;
    const kneeFlex = Math.max(0, -hipsY * 3.5);

    this._setBoneTarget(b, "leftUpperLeg", -0.03 - kneeFlex * 0.5, -0.04, legCompZ);
    this._setBoneTarget(b, "rightUpperLeg", 0.02 - kneeFlex * 0.5, 0.04, legCompZ);
    this._setBoneTarget(b, "leftLowerLeg", 0.07 + kneeFlex, 0, 0);
    this._setBoneTarget(b, "rightLowerLeg", 0.05 + kneeFlex, 0, 0);
    this._setBoneTarget(b, "leftFoot", -0.02, 0, -legCompZ * 0.4);
    this._setBoneTarget(b, "rightFoot", -0.02, 0, -legCompZ * 0.4);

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

      this._setBoneTarget(b, "leftUpperLeg", 0.22 + legFlutter, 0, swayZ * 0.85);
      this._setBoneTarget(b, "rightUpperLeg", 0.22 - legFlutter, 0, swayZ * 0.85);
      this._setBoneTarget(b, "leftLowerLeg", 0.35 + Math.max(0, legFlutter) * 0.4, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", 0.35 + Math.max(0, -legFlutter) * 0.4, 0, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 0.75;
      exprTargets.happy = 0.18;
      exprTargets.relaxed = 0.0;
    } else if (state === "mareado") {
      const dizzyRoll = elapsed * 2.8;
      hipsX = Math.sin(dizzyRoll) * 0.024;
      hipsY = -0.015 + Math.cos(dizzyRoll) * 0.008;
      this._setBoneTarget(b, "hips", 0.02, Math.sin(dizzyRoll) * 0.08, Math.cos(dizzyRoll) * 0.06);
      this._setBoneTarget(b, "spine", 0.06, Math.sin(dizzyRoll) * 0.12, Math.cos(dizzyRoll) * 0.10);
      this._setBoneTarget(b, "chest", 0.04, Math.sin(dizzyRoll) * 0.08, 0);
      this._setBoneTarget(b, "head", 0.12, Math.sin(dizzyRoll) * 0.15, 0.18);

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.38, -F * 0.46, -D * 0.52);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 2.05, 0);
      this._setBoneTarget(b, "rightHand", 0.16, -F * 0.18, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.12, F * 0.12, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.40, 0);

      rightHandPreset = "fist";
      leftHandPreset = "relaxed";
      exprTargets.sad = 0.75;
      exprTargets.surprised = 0.45;
      exprTargets.blush = 0.55;
    } else if (state === "cosquillas" || state === "belly_tickles") {
      const tickleJitter = Math.sin(elapsed * 15.0) * 0.04;
      hipsY = -0.012 + Math.abs(tickleJitter) * 0.02;
      this._setBoneTarget(b, "hips", 0.02, 0, tickleJitter * 0.5);
      this._setBoneTarget(b, "spine", 0.14 + tickleJitter, 0, tickleJitter);
      this._setBoneTarget(b, "chest", 0.10 + tickleJitter, 0, 0);
      this._setBoneTarget(b, "head", -0.05, tickleJitter * 0.8, -0.08);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.28, D * 0.95);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * 1.35, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.28, -D * 0.95);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.35, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.happy = 1.0;
      exprTargets.blush = 0.65;
    } else if (state === "belly_defend") {
      hipsZ = -0.035;
      this._setBoneTarget(b, "hips", -0.02, 0, 0);
      this._setBoneTarget(b, "spine", 0.08, 0, 0);
      this._setBoneTarget(b, "chest", 0.05, 0, 0);
      this._setBoneTarget(b, "head", 0.04, 0, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.42, D * 0.85);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * 1.65, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.42, -D * 0.85);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.65, 0);

      leftHandPreset = "fist";
      rightHandPreset = "fist";
      exprTargets.angry = 0.85;
      exprTargets.surprised = 0.40;
    } else if (state === "skirt_rejected_angry") {
      hipsZ = -0.042;
      this._setBoneTarget(b, "hips", 0.02, 0, 0);
      this._setBoneTarget(b, "spine", 0.08, 0, 0);
      this._setBoneTarget(b, "chest", 0.04, 0, 0);
      this._setBoneTarget(b, "head", 0.08, 0, 0);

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
      hipsZ = -0.018;
      this._setBoneTarget(b, "spine", 0.06, -0.04, 0.03);
      this._setBoneTarget(b, "head", 0.12, 0.10, -0.12);

      this._setBoneTarget(b, "leftUpperLeg", 0.06, 0.16, -0.03);
      this._setBoneTarget(b, "rightUpperLeg", 0.06, -0.16, 0.03);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.12, F * 0.15, D * 1.22);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.55, 0);
      this._setBoneTarget(b, "leftHand", 0.10, F * 0.10, 0);

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.32, -F * 0.36, -D * 0.75);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.82, 0);
      this._setBoneTarget(b, "rightHand", 0.15, -F * 0.20, 0);

      leftHandPreset = "hold_skirt";
      rightHandPreset = "shy_point";
      exprTargets.surprised = 0.70;
      exprTargets.blush = 0.95;
    } else if (state === "skirt_full_allow") {
      hipsX = 0.026;
      this._setBoneTarget(b, "hips", 0.02, 0.06, -0.04);
      this._setBoneTarget(b, "spine", -0.02, -0.03, 0.03);
      this._setBoneTarget(b, "head", -0.04, 0.06, 0.08);

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.06);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.22, -F * 0.25, -D * 0.85);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * 1.35, 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.35, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "peace";
      exprTargets.happy = 0.85;
      exprTargets.blush = 0.85;
    } else if (state === "idle_stretch" || state === "estirarse") {
      hipsY = 0.015;
      this._setBoneTarget(b, "spine", -0.12, 0, 0);
      this._setBoneTarget(b, "chest", -0.14, 0, 0);
      this._setBoneTarget(b, "head", -0.18, 0, 0);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.10, -D * 0.20);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.10, D * 0.20);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.20, F * 0.12, D * 0.22);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.25, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.20, -F * 0.12, -D * 0.22);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * 0.25, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.relaxed = 0.88;
      exprTargets.happy = 0.40;
    } else if (state === "idle_look_around") {
      hipsZ = 0.032;
      const lookScan = Math.sin(elapsed * 1.6) * 0.24;
      this._setBoneTarget(b, "spine", 0.10, lookScan * 0.2, 0);
      this._setBoneTarget(b, "head", 0.05, lookScan, lookScan * 0.15);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.12);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.45, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.14, -F * 0.14, -D * 1.12);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.10, -F * 0.45, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.surprised = 0.32;
      exprTargets.happy = 0.35;
    } else if (state === "idle_check_nails") {
      this._setBoneTarget(b, "head", 0.14, 0.14, 0.10);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.32, -D * 0.90);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * 1.65, 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.24, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.18);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.25, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = 0.65;
    } else if (state === "idle_hum_dance") {
      const humSway = Math.sin(elapsed * 2.8) * 0.038;
      hipsX = humSway;
      this._setBoneTarget(b, "hips", 0.02, humSway * 1.4, -humSway);
      this._setBoneTarget(b, "spine", -0.02, -humSway * 0.6, humSway * 0.4);
      this._setBoneTarget(b, "head", -0.04, humSway * 0.8, humSway * 0.6);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.05, -F * 0.24, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.05, -F * 0.35, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.05, F * 0.24, -D * 1.15);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.05, F * 0.35, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.65;
      exprTargets.relaxed = 0.50;
    } else if (state === "idle_sleepy_nod" || state === "bostezo") {
      const nodT = Math.sin(elapsed * 1.2);
      const isStartle = nodT > 0.85;
      if (isStartle) {
        this._setBoneTarget(b, "head", -0.08, 0, 0);
        exprTargets.surprised = 0.55;
      } else {
        const droop = Math.max(0, -nodT) * 0.26;
        this._setBoneTarget(b, "head", droop + 0.06, 0, 0.04);
        exprTargets.relaxed = 0.75;
      }
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
    } else if (state === "festejo_paz") {
      const hop = Math.pow(Math.max(0, Math.sin(tCore * 5.0)), 1.6) * 0.045;
      hipsY = hop;
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.12);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.28, D * 0.55);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * 1.65, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.28, -D * 0.55);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.65, 0);

      leftHandPreset = "peace";
      rightHandPreset = "peace";
      exprTargets.happy = 1.0;
      exprTargets.blush = 0.60;
    } else if (isIdle) {
      if (this.stanceTransitionTimer > 0) {
        const transNorm = this.stanceTransitionTimer / 0.55;
        hipsY -= Math.sin(transNorm * Math.PI) * 0.014; // Agachado anticipatorio suave de amortiguaciÃ³n
      }
      switch (this.currentIdleStance) {
        case 1: {
          hipsX = coreSwayX * 0.022;
          hipsZ = 0.018 + coreSwayZ * 0.01;
          this._setBoneTarget(b, "hips", 0.03, coreSwayX * 0.08, -0.025);
          this._setBoneTarget(b, "spine", 0.045 + chestRise + microSpinePitch, -0.04 + torsoSway * 0.05, 0.02);
          this._setBoneTarget(b, "chest", 0.035 + chestRise, -0.02, 0.015);
          this._setBoneTarget(b, "neck", -0.025 + eyeLeadX * 0.3, 0.05 + microHeadTurnY + eyeLeadY * 0.4, 0.04);
          this._setBoneTarget(
            b,
            "head",
            -0.02 + headDriftX + eyeLeadX * 0.6 + blinkDip,
            0.10 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            -0.09 + microHeadTiltZ
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.12);
            this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * 0.52, 0);
            this._setBoneTarget(b, "rightUpperArm", RX * 0.16, -F * 0.16, -D * 1.10);
            this._setBoneTarget(b, "rightLowerArm", RX * 0.14, -F * 0.58, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.18;
          break;
        }

        case 2: {
          hipsX = 0.010 + coreSwayX * 0.012;
          hipsY -= 0.008;
          this._setBoneTarget(b, "hips", -0.01, 0.07, -0.065);
          this._setBoneTarget(b, "spine", chestRise + microSpinePitch, -0.04, 0.045);
          this._setBoneTarget(b, "chest", chestRise * 1.1, -0.02, 0.035);
          this._setBoneTarget(b, "neck", eyeLeadX * 0.3, microHeadTurnY + eyeLeadY * 0.4, 0.02);
          this._setBoneTarget(
            b,
            "head",
            -0.02 + headDriftX + eyeLeadX * 0.6 + blinkDip,
            -0.06 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            0.065 + microHeadTiltZ
          );
          this._setBoneTarget(b, "leftShoulder", 0, 0, -D * 0.03);
          this._setBoneTarget(b, "rightShoulder", 0, 0, -D * 0.07);
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * 0.10, F * 0.10, D * 1.12);
            this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * 0.42, 0);
            this._setBoneTarget(b, "rightUpperArm", RX * 0.06, -F * 0.06, -D * 1.22);
            this._setBoneTarget(b, "rightLowerArm", RX * 0.06, -F * 0.26, 0);
            this._setBoneTarget(b, "leftUpperLeg", 0.06, -0.06, 0.04);
            this._setBoneTarget(b, "leftLowerLeg", 0.14, 0, 0);
            this._setBoneTarget(b, "rightUpperLeg", -0.02, 0.03, 0.04);
            this._setBoneTarget(b, "rightLowerLeg", 0.04, 0, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          break;
        }

        case 3: {
          hipsX = -0.010 + coreSwayX * 0.012;
          hipsY -= 0.008;
          this._setBoneTarget(b, "hips", -0.01, -0.07, 0.065);
          this._setBoneTarget(b, "spine", chestRise + microSpinePitch, 0.04, -0.045);
          this._setBoneTarget(b, "chest", chestRise * 1.1, 0.02, -0.035);
          this._setBoneTarget(b, "neck", eyeLeadX * 0.3, microHeadTurnY + eyeLeadY * 0.4, -0.02);
          this._setBoneTarget(
            b,
            "head",
            -0.02 + headDriftX + eyeLeadX * 0.6 + blinkDip,
            0.06 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            -0.065 + microHeadTiltZ
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "rightUpperArm", RX * 0.18, -F * 0.24, -D * 1.05);
            this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 0.95, 0);
            this._setBoneTarget(b, "leftUpperArm", RX * 0.06, F * 0.06, D * 1.22);
            this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.26, 0);
            this._setBoneTarget(b, "rightUpperLeg", 0.06, 0.06, -0.04);
            this._setBoneTarget(b, "rightLowerLeg", 0.14, 0, 0);
            this._setBoneTarget(b, "leftUpperLeg", -0.02, -0.03, -0.04);
            this._setBoneTarget(b, "leftLowerLeg", 0.04, 0, 0);
          }
          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.14;
          break;
        }

        default: {
          // Postura 0: Contrapposto femenino clÃ¡sico anime (peso en pierna derecha, cadera ladeada, rodilla izquierda suave)
          hipsX = 0.008 + coreSwayX * 0.012;
          hipsZ = 0.012 + coreSwayZ * 0.008;
          this._setBoneTarget(b, "hips", 0.015, 0.05, -0.045);
          this._setBoneTarget(b, "spine", chestRise + spineInhalePitch + microSpinePitch, -0.03, 0.035);
          this._setBoneTarget(b, "chest", chestRise * 1.1, -0.015, 0.025);
          this._setBoneTarget(b, "neck", eyeLeadX * 0.25, microHeadTurnY + eyeLeadY * 0.4, 0.03);
          this._setBoneTarget(
            b,
            "head",
            -0.015 + headDriftX + eyeLeadX * 0.6 + blinkDip,
            -0.03 + headDriftY + microHeadTurnY + eyeLeadY * 0.6,
            0.055 + microHeadTiltZ
          );
          if (!this.isRoamMoving) {
            this._setBoneTarget(b, "leftUpperArm", RX * 0.12, F * 0.12, D * 1.15);
            this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * 0.40, 0);
            this._setBoneTarget(b, "rightUpperArm", RX * 0.08, -F * 0.08, -D * 1.20);
            this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * 0.32, 0);

            if (this.landingFlexAmount > 0.005) {
              const flex = this.landingFlexAmount * 2.2;
              this._setBoneTarget(b, "rightUpperLeg", -0.02 - flex * 0.4, 0.02, 0.03);
              this._setBoneTarget(b, "rightLowerLeg", 0.04 + flex, 0, 0);
              this._setBoneTarget(b, "leftUpperLeg", 0.05 - flex * 0.4, -0.04, 0.04);
              this._setBoneTarget(b, "leftLowerLeg", 0.12 + flex, 0, 0);
            } else {
              this._setBoneTarget(b, "rightUpperLeg", -0.02, 0.02, 0.03);
              this._setBoneTarget(b, "rightLowerLeg", 0.04, 0, 0);
              this._setBoneTarget(b, "leftUpperLeg", 0.05, -0.04, 0.04);
              this._setBoneTarget(b, "leftLowerLeg", 0.12, 0, 0);
            }
          }

          leftHandPreset = "relaxed";
          rightHandPreset = "relaxed";
          exprTargets.happy = 0.16;
          exprTargets.relaxed = 0.20;
          break;
        }
      }

      if (this.isRoamMoving) {
        // --- CICLO DE MARCHA ANIME DE ALTA FLUIDEZ (Estándar Kyoto Animation) ---
        // 1. Envolvente suave al arrancar y frenar (inicio y parada orgánicos sin tirones)
        const walkEnvelope = Math.sin(Math.PI * THREE.MathUtils.clamp(this.roamProgress, 0, 1));
        const totalStrides = Math.max(1.0, (this.roamTotalSteps || 2) / 2);
        const walkPhase = this.roamProgress * Math.PI * 2 * totalStrides;

        const phiL = walkPhase;
        const phiR = walkPhase + Math.PI;

        // 2. REBOTE VERTICAL PÉLVICO VIVO ("Bounce" anime elástico: 3.8 cm con doble frecuencia)
        // En contacto baja (absorbe peso), en paso medio se eleva sobre la pierna de apoyo
        const bounceY = -Math.cos(2 * walkPhase) * 0.038 * walkEnvelope;
        hipsY += bounceY;

        // 3. TRANSFERENCIA LATERAL DEL CENTRO DE MASA (El cuerpo oscila sobre el pie de apoyo)
        const lateralShift = -Math.sin(walkPhase) * 0.028 * walkEnvelope;
        hipsX += lateralShift;

        // 4. CONTRAPPOSTO PÉLVICO Y VAIVÉN DE CADERAS
        // Elevación de cadera en pierna de apoyo (Roll Z: ~6.5°) y giro transversal con el paso (Yaw Y: ~8°)
        const pelvisRoll = Math.sin(walkPhase) * 0.11 * walkEnvelope;
        const pelvisYaw = -Math.cos(walkPhase) * 0.13 * walkEnvelope;
        const pelvisPitch = -Math.sin(2 * walkPhase) * 0.03 * walkEnvelope;

        this._addBoneTarget(b, "hips", pelvisPitch, pelvisYaw, pelvisRoll);

        // 5. TORSO Y ESPINA: CONTRA-ROTACIÓN DINÁMICA (Mantiene los hombros equilibrados)
        this._addBoneTarget(b, "spine", 0.03 * walkEnvelope, -pelvisYaw * 0.72, -pelvisRoll * 0.68);
        this._addBoneTarget(b, "chest", 0.02 * walkEnvelope, -pelvisYaw * 0.50, -pelvisRoll * 0.45);

        // 6. ESTABILIZACIÓN DE CABEZA CON MIRADA HACIA EL USUARIO
        // Compensación de cabeceo vertical para que los ojos no tiemblen
        const headBob = -bounceY * 2.4;
        // La dirección física de avance
        const moveDir = Math.sign(this.roamTargetX - this.roamStartX) || 1;
        // Cuando el cuerpo gira 55° hacia la marcha, la cabeza se gira de vuelta hacia la cámara
        const headFaceUser = moveDir * 0.38 * walkEnvelope;
        this._addBoneTarget(b, "neck", headBob * 0.35, headFaceUser * 0.4, -pelvisRoll * 0.30);
        this._addBoneTarget(b, "head", headBob * 0.65, headFaceUser * 0.6, -pelvisRoll * 0.20);

        // 7. CINEMÁTICA BIOMECÁNICA DE PIERNAS (Fase de Oscilación vs Fase de Apoyo)
        // Pierna Izquierda
        const thighL = Math.sin(phiL) * 0.45 * walkEnvelope;
        // Retraso de rodilla: flexiona fuertemente durante el balanceo (hasta 52°) para despegar limpiamente del suelo
        const swingKneeL = Math.max(0, Math.sin(phiL - 0.38)) * 0.92 * walkEnvelope;
        const stanceKneeL = 0.06 + Math.max(0, -Math.sin(phiL)) * 0.06 * walkEnvelope;
        const kneeL = swingKneeL + stanceKneeL;
        // Rueda del pie (Talón en contacto, plano en apoyo, despegue en punta de dedos)
        const footPitchL = (-Math.sin(phiL) * 0.24 - Math.cos(phiL) * 0.20) * walkEnvelope;
        const footRollL = -pelvisRoll * 0.65; // Planta paralela al suelo

        // Pierna Derecha
        const thighR = Math.sin(phiR) * 0.45 * walkEnvelope;
        const swingKneeR = Math.max(0, Math.sin(phiR - 0.38)) * 0.92 * walkEnvelope;
        const stanceKneeR = 0.06 + Math.max(0, -Math.sin(phiR)) * 0.06 * walkEnvelope;
        const kneeR = swingKneeR + stanceKneeR;
        const footPitchR = (-Math.sin(phiR) * 0.24 - Math.cos(phiR) * 0.20) * walkEnvelope;
        const footRollR = pelvisRoll * 0.65;

        // Inclinación anatómica femenina sutil (las rodillas rozan ligeramente hacia dentro)
        this._setBoneTarget(b, "leftUpperLeg", thighL, -0.04, -pelvisRoll * 0.35 - 0.02);
        this._setBoneTarget(b, "leftLowerLeg", kneeL, 0, 0);
        this._setBoneTarget(b, "leftFoot", footPitchL, 0, footRollL);

        this._setBoneTarget(b, "rightUpperLeg", thighR, 0.04, pelvisRoll * 0.35 + 0.02);
        this._setBoneTarget(b, "rightLowerLeg", kneeR, 0, 0);
        this._setBoneTarget(b, "rightFoot", footPitchR, 0, footRollR);

        // 8. BRACEO VIVO DE ANIME CON ACCIÓN SUPERPUESTA EN ANTEBRAZOS Y MUÑECAS
        // Braceo en contrafase al paso: el brazo izquierdo avanza con la pierna derecha
        const armSwingL = Math.sin(phiR) * 0.38 * walkEnvelope;
        const armSwingR = Math.sin(phiL) * 0.38 * walkEnvelope;
        // Retraso de codo
        const elbowLagL = Math.max(0, Math.sin(phiR - 0.45)) * 0.35 * walkEnvelope;
        const elbowLagR = Math.max(0, Math.sin(phiL - 0.45)) * 0.35 * walkEnvelope;
        // Muñeca con rebote elástico (Overlapping action que elimina la sensación de marioneta tiesa)
        const wristFlopL = -Math.cos(phiR) * 0.18 * walkEnvelope;
        const wristFlopR = -Math.cos(phiL) * 0.18 * walkEnvelope;

        this._setBoneTarget(b, "leftUpperArm", RX * 0.10 + armSwingL, F * 0.08, D * 1.14 + armSwingL * 0.15);
        this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * (0.34 + elbowLagL), 0);
        this._setBoneTarget(b, "leftHand", wristFlopL, F * 0.05, D * 0.08);

        this._setBoneTarget(b, "rightUpperArm", RX * 0.10 + armSwingR, -F * 0.08, -D * 1.14 - armSwingR * 0.15);
        this._setBoneTarget(b, "rightLowerArm", RX * 0.08, -F * (0.34 + elbowLagR), 0);
        this._setBoneTarget(b, "rightHand", wristFlopR, -F * 0.05, -D * 0.08);

        // 9. EXPRESIÓN FACIAL VIVA Y ALEGRE AL PASEAR
        exprTargets.happy = Math.max(exprTargets.happy, 0.35 * walkEnvelope);
        exprTargets.relaxed = Math.max(exprTargets.relaxed, 0.28 * walkEnvelope);
      }
    } else if (state === "escuchando") {
      const nod = asymmetricPulse(tHead * 3.1, 0.4) * 0.065;
      hipsX = -0.015 + coreSwayX * 0.01;
      hipsY = 0.010 + Math.sin(tCore * 2.1) * 0.007;
      hipsZ = 0.022;

      this._setBoneTarget(b, "hips", 0.035, -0.06, 0.025);
      this._setBoneTarget(b, "spine", 0.055 + chestRise, -0.03, -0.02);
      this._setBoneTarget(b, "chest", 0.04 + chestRise, -0.02, -0.01);
      this._setBoneTarget(b, "neck", 0.02 + nod * 0.35, -0.04, -0.03);
      this._setBoneTarget(b, "head", 0.03 + nod * 0.75, -0.07 + headDriftY * 0.5, -0.11);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.05, -D * 0.06);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.05, D * 0.06);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.18, -F * 0.18, -D * 1.06);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.14, -F * 0.68, 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.14, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.10, F * 0.48, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.36;
      exprTargets.relaxed = 0.28;
    } else if (state === "pensando" || state === "pensando_arquitectura") {
      const thinkTap = expressiveWave(tHands * 2.6, 1.1) * 0.04;
      const torsoBreath = organicNoise(tTorso * 0.8, 3.3) * 0.035;
      hipsX = 0.028;
      hipsY = -0.012;

      this._setBoneTarget(b, "hips", -0.02, 0.11, -0.055);
      this._setBoneTarget(b, "spine", -0.03 + chestRise, 0.05, 0.04);
      this._setBoneTarget(b, "chest", -0.02 + chestRise, 0.03, 0.025);
      this._setBoneTarget(b, "neck", -0.04, 0.05, 0.05);
      this._setBoneTarget(b, "head", -0.09 + torsoBreath, 0.14, 0.15 + torsoBreath * 0.5);

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.10, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.34, -F * 0.48, -D * 0.58);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * 2.08, 0);
      this._setBoneTarget(b, "rightHand", 0.18 + thinkTap, F * 0.18, 0);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.16, F * 0.34, D * 1.04);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.15, F * 1.05, 0);

      this._setBoneTarget(b, "leftUpperLeg", 0.05, -0.05, 0.035);
      this._setBoneTarget(b, "leftLowerLeg", 0.12, 0, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "shy_point";
      exprTargets.relaxed = 0.38;
      exprTargets.surprised = 0.12;
      exprTargets.happy = 0.0;
    } else if (state === "confundido" || state === "confundida") {
      const shrugWave = expressiveWave(tTorso * 2.2, 0.5) * 0.045;
      hipsX = -0.020;
      hipsY = -0.010;

      this._setBoneTarget(b, "hips", 0, -0.08, 0.035);
      this._setBoneTarget(b, "spine", 0.02, -0.04, -0.025 + shrugWave * 0.3);
      this._setBoneTarget(b, "chest", 0.02 + chestRise, 0, -0.02);
      this._setBoneTarget(b, "neck", 0.02, -0.04, -0.08);
      this._setBoneTarget(b, "head", 0.04, -0.08, -0.22 + shrugWave);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * (0.14 + Math.max(0, shrugWave)));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * (0.14 + Math.max(0, shrugWave)));

      this._setBoneTarget(b, "leftUpperArm", RX * 0.20, F * 0.24, D * 0.88);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.25, F * (1.28 + shrugWave), 0);
      this._setBoneTarget(b, "leftHand", 0.24, F * 0.35, -D * 0.12);

      this._setBoneTarget(b, "rightUpperArm", RX * 0.20, -F * 0.24, -D * 0.88);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.25, -F * (1.28 + shrugWave), 0);
      this._setBoneTarget(b, "rightHand", 0.24, -F * 0.35, D * 0.12);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 0.65;
      exprTargets.sad = 0.18;
      exprTargets.relaxed = 0.08;
    } else if (state === "celebrando" || state === "alegre" || state === "victoria") {
      const hopPhase = tCore * 4.4;
      const hop = Math.pow(Math.max(0, Math.sin(hopPhase)), 1.6) * 0.042;
      const sway = expressiveWave(tCore * 2.2, 0.2);
      const armCheer = expressiveWave(tHands * 4.4, 0.8) * 0.12;

      hipsX = sway * 0.028;
      hipsY = hop - 0.008;

      this._setBoneTarget(b, "hips", 0.02, sway * 0.09, -sway * 0.06);
      this._setBoneTarget(b, "spine", -0.045, -sway * 0.05, sway * 0.045);
      this._setBoneTarget(b, "chest", 0.065 + chestRise, 0, sway * 0.03);
      this._setBoneTarget(b, "neck", -0.04, sway * 0.04, sway * 0.03);
      this._setBoneTarget(b, "head", -0.06 + hop * 0.6, sway * 0.08, sway * 0.09);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * (0.12 + hop * 1.5));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * (0.12 + hop * 1.5));

      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.28, D * (0.48 - armCheer));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.62 + armCheer), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.28, -D * (0.48 + armCheer));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.62 - armCheer), 0);

      const kneeSquash = Math.max(0, 0.025 - hop) * 3.2;
      this._setBoneTarget(b, "leftUpperLeg", -0.05 - kneeSquash, -0.04, sway * 0.04);
      this._setBoneTarget(b, "rightUpperLeg", -0.05 - kneeSquash, 0.04, sway * 0.04);
      this._setBoneTarget(b, "leftLowerLeg", 0.10 + kneeSquash * 1.8, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", 0.10 + kneeSquash * 1.8, 0, 0);

      leftHandPreset = "peace";
      rightHandPreset = "peace";
      exprTargets.happy = 1.0;
      exprTargets.relaxed = 0.42;
      exprTargets.blush = 0.65;
    } else if (state === "timida" || state === "apenada") {
      const shySway = expressiveWave(tCore * 1.5, 0.3);
      const fidget = expressiveWave(tHands * 4.2, 1.4) * 0.045;

      hipsX = shySway * 0.020;
      hipsY = -0.014 + breathWave * 0.005;
      hipsZ = -0.015;

      this._setBoneTarget(b, "hips", 0.03, shySway * 0.06, -shySway * 0.04);
      this._setBoneTarget(b, "spine", 0.055, -shySway * 0.04, shySway * 0.03);
      this._setBoneTarget(b, "chest", 0.04, 0, 0);
      this._setBoneTarget(b, "neck", 0.05, 0.04, -0.04);
      this._setBoneTarget(b, "head", 0.13, 0.08 + shySway * 0.05, -0.10 + shySway * 0.04);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.12, -D * 0.11);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.12, D * 0.11);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.22, F * 0.32, D * 1.06);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.20, F * (1.42 + fidget), 0);
      this._setBoneTarget(b, "leftHand", 0.10, F * 0.22, -D * 0.12);

      this._setBoneTarget(b, "rightUpperArm", RX * 0.22, -F * 0.32, -D * 1.06);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * (1.42 - fidget), 0);
      this._setBoneTarget(b, "rightHand", 0.10, -F * 0.22, D * 0.12);

      this._setBoneTarget(b, "leftUpperLeg", 0.04, 0.12, -0.03);
      this._setBoneTarget(b, "rightUpperLeg", 0.04, -0.12, 0.03);
      this._setBoneTarget(b, "leftLowerLeg", 0.10, 0, 0);
      this._setBoneTarget(b, "rightLowerLeg", 0.10, 0, 0);

      leftHandPreset = "shy_point";
      rightHandPreset = "shy_point";
      exprTargets.blush = 1.0;
      exprTargets.happy = 0.45;
      exprTargets.relaxed = 0.65;
    } else if (state === "tsundere" || state === "puchero") {
      // Tsundere: postura clÃ¡sica anime "Â¡Hmph! Â¡Baka!" con cabeza ladeada y brazos firmes
      hipsX = -0.025;
      hipsY = 0.005;
      this._setBoneTarget(b, "hips", 0.02, -0.08, 0.04);
      this._setBoneTarget(b, "spine", -0.06, 0.08, -0.03);
      this._setBoneTarget(b, "chest", 0.08 + chestRise, 0.06, 0.02);
      this._setBoneTarget(b, "neck", -0.06, -0.15, -0.08);
      this._setBoneTarget(b, "head", -0.14, -0.25, -0.12); // Cabeza levantada con desdÃ©n hacia un lado

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * 0.08);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.08);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.18, F * 0.16, D * 0.88);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.14, F * 0.85, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.18, -F * 0.16, -D * 0.88);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.14, -F * 0.85, 0);

      leftHandPreset = "hold_skirt";
      rightHandPreset = "fist";
      exprTargets.angry = 0.85;
      exprTargets.blush = 0.90;
    } else if (state === "tehepero") {
      // Tehepero (ã¦ã¸ãºã‚): pose maestra de anime (Kyoto Animation / Hololive standard)
      // LÃ­nea de acciÃ³n asimÃ©trica: cadera desplazada, pecho alegre, cabeza ladeada 14Â°
      hipsX = -0.032;
      hipsY = -0.012;
      this._setBoneTarget(b, "hips", 0.02, -0.04, 0.04);
      this._setBoneTarget(b, "spine", 0.03, 0.03, -0.035);
      this._setBoneTarget(b, "chest", 0.05 + chestRise, 0.02, -0.02);
      this._setBoneTarget(b, "neck", -0.03, -0.04, 0.08);
      this._setBoneTarget(b, "head", -0.05, -0.05, 0.24); // InclinaciÃ³n dulce de cabeza hacia el signo de paz

      // Brazo derecho: signo de paz âœŒï¸ posicionado nÃ­tidamente al lado de la sien
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.32, -F * 0.35, -D * 0.42);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.15, -F * 2.15, 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.20, D * 0.15);

      // Brazo izquierdo: reposo natural sobre la cadera/falda
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.02, -D * 0.02);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.08, F * 0.08, D * 1.18);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.35, 0);
      this._setBoneTarget(b, "leftHand", -0.04, F * 0.06, D * 0.04);

      // Piernas: peso sobre pierna izquierda, rodilla derecha ligeramente flexionada
      this._setBoneTarget(b, "leftUpperLeg", -0.02, -0.04, -0.03);
      this._setBoneTarget(b, "rightUpperLeg", 0.04, 0.08, 0.05);
      this._setBoneTarget(b, "rightLowerLeg", 0.12, 0, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "peace";
      exprTargets.blush = 0.65;
    } else if (state === "smug" || state === "niyari") {
      // Smug / Niyari (ã«ã‚„ã‚Š): postura de superioridad presumida anime con barbilla alzada
      hipsX = 0.025;
      this._setBoneTarget(b, "hips", 0.02, 0.06, -0.04);
      this._setBoneTarget(b, "spine", -0.04, -0.04, 0.03);
      this._setBoneTarget(b, "chest", 0.06, 0.02, 0.02);
      this._setBoneTarget(b, "neck", -0.05, 0.08, -0.04);
      this._setBoneTarget(b, "head", -0.12, 0.14, -0.06); // Barbilla alzada con orgullo

      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.08);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.22, -F * 0.28, -D * 0.68);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * 1.45, 0);
      this._setBoneTarget(b, "rightHand", 0.10, -F * 0.12, 0);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.10, F * 0.12, D * 1.15);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.08, F * 0.45, 0);

      leftHandPreset = "hold_skirt";
      rightHandPreset = "shy_point";
      exprTargets.relaxed = 0.85;
      exprTargets.blush = 0.30;
    } else if (state === "deredere" || state === "enamorada") {
      // Deredere: enamorada, balanceo dulce con rubor ardiente
      const loveSway = Math.sin(tCore * 2.0) * 0.03;
      hipsX = loveSway;
      hipsY = Math.sin(tCore * 4.0) * 0.01;
      this._setBoneTarget(b, "hips", 0.02, loveSway * 0.06, 0);
      this._setBoneTarget(b, "spine", 0.03, 0, loveSway * 0.03);
      this._setBoneTarget(b, "chest", 0.05, 0, 0);
      this._setBoneTarget(b, "neck", 0.02, 0, loveSway * 0.04);
      this._setBoneTarget(b, "head", 0.04, 0, loveSway * 0.08 + 0.08);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.30, D * 0.76);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.20, F * 1.55, 0);
      this._setBoneTarget(b, "leftHand", 0.12, F * 0.18, -D * 0.10);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.30, -D * 0.76);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 1.55, 0);
      this._setBoneTarget(b, "rightHand", 0.12, -F * 0.18, D * 0.10);

      leftHandPreset = "shy_point";
      rightHandPreset = "shy_point";
      exprTargets.happy = 0.95;
      exprTargets.blush = 1.0;
    } else if (state === "shock_anime" || state === "nani") {
      // Shock Anime (Â¡NANI?!): retroceso cÃ³mico con micro-temblor de impacto
      const shockTremor = Math.sin(tCore * 24.0) * 0.008;
      hipsZ = -0.06;
      this._setBoneTarget(b, "hips", 0.06, 0, 0);
      this._setBoneTarget(b, "spine", -0.14, 0, shockTremor);
      this._setBoneTarget(b, "chest", -0.08, 0, 0);
      this._setBoneTarget(b, "neck", 0.08, 0, 0);
      this._setBoneTarget(b, "head", 0.10, shockTremor * 1.5, 0);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.14, -D * 0.18);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.14, D * 0.18);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.38, D * 0.65);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.22, F * 1.35, 0);
      this._setBoneTarget(b, "leftHand", -0.18, F * 0.10, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.38, -D * 0.65);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * 1.35, 0);
      this._setBoneTarget(b, "rightHand", -0.18, -F * 0.10, 0);

      leftHandPreset = "wave_open";
      rightHandPreset = "wave_open";
      exprTargets.surprised = 1.0;
    } else if (state === "nya_cat" || state === "nya") {
      // Nya Chibi (:3): manitos en garra de gato con muÃ±ecas flexionadas estilo Maneki-neko
      const catSway = Math.sin(tCore * 3.2) * 0.025;
      hipsX = catSway;
      this._setBoneTarget(b, "hips", 0, catSway * 0.05, 0);
      this._setBoneTarget(b, "spine", 0.03, 0, -catSway * 0.03);
      this._setBoneTarget(b, "head", 0.02, 0, catSway * 0.12 + 0.10);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.06, -D * 0.10);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.06, D * 0.10);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.34, D * 0.62);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.22, F * 1.72, 0);
      this._setBoneTarget(b, "leftHand", 0.48, F * 0.15, D * 0.12);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.34, -D * 0.62);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.22, -F * 1.72, 0);
      this._setBoneTarget(b, "rightHand", 0.48, -F * 0.15, -D * 0.12);

      leftHandPreset = "cat_paw";
      rightHandPreset = "cat_paw";
      exprTargets.happy = 0.85;
      exprTargets.blush = 0.60;
    } else if (state === "llorar" || state === "berrinche") {
      // Llorar Anime (Berrinche cÃ³mico): sollozo rÃ­tmico con puÃ±os secÃ¡ndose las lÃ¡grimas
      const sob = Math.sin(tCore * 8.0) * 0.015;
      hipsY = sob * 0.5;
      this._setBoneTarget(b, "spine", 0.08 + sob * 0.4, 0, 0);
      this._setBoneTarget(b, "neck", 0.06, 0, 0);
      this._setBoneTarget(b, "head", 0.14 + sob * 0.8, 0, 0);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.12, -D * (0.20 + sob));
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.12, D * (0.20 + sob));
      this._setBoneTarget(b, "leftUpperArm", RX * 0.30, F * 0.35, D * 0.52);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.25, F * 1.78, 0);
      this._setBoneTarget(b, "leftHand", -0.20, -F * 0.22, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.30, -F * 0.35, -D * 0.52);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.25, -F * 1.78, 0);
      this._setBoneTarget(b, "rightHand", -0.20, F * 0.22, 0);

      leftHandPreset = "fist";
      rightHandPreset = "fist";
      exprTargets.sad = 1.0;
      exprTargets.blush = 0.65;
    } else if (state === "explicando" || state === "senalar") {
      const phraseWaveR = expressiveWave(tHands * 2.4, 0.0);
      const phraseWaveL = expressiveWave(tHands * 1.9, 2.2);
      const liftR = Math.max(0, phraseWaveR);
      const liftL = Math.max(0, -phraseWaveL) * 0.65;

      hipsX = phraseWaveR * 0.018;
      hipsZ = 0.015;

      this._setBoneTarget(b, "hips", 0.02, 0.07 + phraseWaveR * 0.04, -0.03);
      this._setBoneTarget(b, "spine", 0.035 + chestRise, 0.04, 0.02);
      this._setBoneTarget(b, "chest", 0.03 + chestRise, 0.03, 0.01);
      this._setBoneTarget(b, "head", -0.03 + liftR * 0.05, 0.06 + phraseWaveR * 0.05, -0.04 + phraseWaveL * 0.04);

      this._setBoneTarget(b, "rightShoulder", 0, -F * (0.06 + liftR * 0.06), D * (0.04 + liftR * 0.06));
      this._setBoneTarget(
        b,
        "rightUpperArm",
        RX * (0.28 + liftR * 0.16),
        -F * (0.22 + liftR * 0.12),
        -D * (0.72 - liftR * 0.12)
      );
      this._setBoneTarget(b, "rightLowerArm", RX * (0.22 + liftR * 0.15), -F * (1.32 + liftR * 0.25), 0);
      this._setBoneTarget(b, "rightHand", 0.14 + liftR * 0.10, -F * 0.28, D * (phraseWaveR * 0.12));

      this._setBoneTarget(
        b,
        "leftUpperArm",
        RX * (0.14 + liftL * 0.12),
        F * (0.14 + liftL * 0.10),
        D * (1.08 - liftL * 0.10)
      );
      this._setBoneTarget(b, "leftLowerArm", RX * 0.14, F * (0.55 + liftL * 0.45), 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "wave_open";
      exprTargets.happy = 0.48;
      exprTargets.relaxed = 0.35;
    } else if (state === "asentir") {
      const nodPulse = asymmetricPulse(tHead * 4.4, 0.2);
      const downNod = Math.max(0, nodPulse) * 0.22;
      hipsY = 0.008 - downNod * 0.04;

      this._setBoneTarget(b, "spine", downNod * 0.24 + chestRise, 0, 0);
      this._setBoneTarget(b, "chest", downNod * 0.28 + chestRise, 0, 0);
      this._setBoneTarget(b, "neck", downNod * 0.42, 0, 0);
      this._setBoneTarget(b, "head", downNod * 0.72 - 0.03, 0, -0.03);

      this._setBoneTarget(b, "leftUpperArm", RX * 0.14, F * 0.16, D * 1.10);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.12, F * (0.52 + downNod * 0.4), 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.14, -F * 0.16, -D * 1.10);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.12, -F * (0.52 + downNod * 0.4), 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.92;
      exprTargets.relaxed = 0.50;
      exprTargets.blush = 0.35;
    } else if (state === "negar") {
      const shake = expressiveWave(tHead * 5.0, 0.0) * 0.22;
      const handWag = expressiveWave(tHands * 6.8, 0.6) * 0.28;

      this._setBoneTarget(b, "spine", 0.02, -shake * 0.16, 0);
      this._setBoneTarget(b, "neck", 0, shake * 0.38, 0);
      this._setBoneTarget(b, "head", -0.02, shake * 0.68, shake * 0.12);

      this._setBoneTarget(b, "rightUpperArm", RX * 0.26, -F * 0.28, -D * 0.68);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 1.48, 0);
      this._setBoneTarget(b, "rightHand", 0.08, -F * 0.15, handWag);

      leftHandPreset = "relaxed";
      rightHandPreset = "wave_open";
      exprTargets.sad = 0.18;
      exprTargets.surprised = 0.14;
      exprTargets.relaxed = 0.25;
    } else if (state === "programando" || state === "navegando_web") {
      const typeL = expressiveWave(tHands * 9.5, 0.0) * 0.11;
      const typeR = expressiveWave(tHands * 9.5, 1.9) * 0.11;
      const scanX = expressiveWave(tHead * 1.6, 0.5) * 0.12;
      hipsZ = 0.020;

      this._setBoneTarget(b, "hips", 0.04, 0, 0);
      this._setBoneTarget(b, "spine", 0.08 + chestRise, 0, 0);
      this._setBoneTarget(b, "chest", 0.05 + chestRise, 0, 0);
      this._setBoneTarget(b, "neck", 0.06, scanX * 0.35, 0);
      this._setBoneTarget(b, "head", 0.14, scanX, scanX * 0.2);

      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.05);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.05);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.28, F * 0.22, D * 0.92);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.18 + typeL), 0);
      this._setBoneTarget(b, "leftHand", 0.16, F * 0.10, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.28, -F * 0.22, -D * 0.92);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.18 + typeR), 0);
      this._setBoneTarget(b, "rightHand", 0.16, -F * 0.10, 0);

      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
    } else if (state === "alerta_sistema") {
      const alertWave = expressiveWave(tTorso * 5.8, 0.0) * 0.06;
      hipsY = 0.015;
      this._setBoneTarget(b, "spine", -0.04, 0, alertWave * 0.4);
      this._setBoneTarget(b, "head", -0.05, alertWave, alertWave * 0.5);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.48, -F * 0.15, -D * 0.72);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.20, -F * 1.18, 0);
      rightHandPreset = "fist";
      leftHandPreset = "relaxed";
      exprTargets.surprised = 0.65;
      exprTargets.angry = 0.20;
    } else if (state === "modo_gaming_dormida" || state === "dormida") {
      const sleepBreath = Math.sin(tCore * 1.15);
      hipsX = 0.015;
      hipsY = -0.022 + sleepBreath * 0.006;
      this._setBoneTarget(b, "hips", 0.02, 0.03, -0.03);
      this._setBoneTarget(b, "spine", 0.08 + sleepBreath * 0.03, 0, 0.02);
      this._setBoneTarget(b, "chest", 0.06 + sleepBreath * 0.025, 0, 0.01);
      this._setBoneTarget(b, "neck", 0.12, 0, 0.04);
      this._setBoneTarget(b, "head", 0.26 + sleepBreath * 0.035, 0.04, 0.09);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.06, F * 0.06, D * 1.22);
      this._setBoneTarget(b, "leftLowerArm", RX * 0.06, F * 0.24, 0);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.06, -F * 0.06, -D * 1.22);
      this._setBoneTarget(b, "rightLowerArm", RX * 0.06, -F * 0.24, 0);
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = 0.55;
    }

    // --- CAPA 3: CAPA ADITIVA PROSÃ“DICA DE HABLA ---
    const isSpeakingActive = smoothLevel > 0.03 || state === "hablando";
    if (isSpeakingActive && !this.isDragging && state !== "modo_gaming_dormida" && state !== "dormida") {
      const voiceIntensity = clamp(smoothLevel * 1.9, state === "hablando" ? 0.28 : 0.0, 1.0);
      const cadenceA = expressiveWave(tTorso * 3.2, 0.4) * voiceIntensity;
      const cadenceB = asymmetricPulse(tHead * 3.8, 1.7) * voiceIntensity;
      const handBeatR = Math.max(0, expressiveWave(tHands * 3.4, 0.9)) * voiceIntensity;
      const handBeatL = Math.max(0, expressiveWave(tHands * 2.9, 3.1)) * voiceIntensity;

      hipsX += cadenceA * 0.016;
      hipsY += Math.abs(cadenceB) * 0.010;
      hipsZ += voiceIntensity * 0.012;

      this._addBoneTarget(b, "hips", 0.01 * voiceIntensity, cadenceA * 0.055, -cadenceA * 0.025);
      this._addBoneTarget(b, "spine", 0.025 * voiceIntensity + cadenceB * 0.02, cadenceA * 0.045, cadenceA * 0.02);
      this._addBoneTarget(b, "chest", 0.025 * voiceIntensity + Math.abs(cadenceB) * 0.025, cadenceA * 0.03, 0);
      this._addBoneTarget(b, "neck", cadenceB * 0.04, cadenceA * 0.04, -cadenceA * 0.03);
      this._addBoneTarget(
        b,
        "head",
        cadenceB * 0.075 - 0.02 * voiceIntensity,
        organicNoise(tHead * 1.6, 9.1) * 0.08 * voiceIntensity,
        cadenceA * 0.07
      );

      const armFreedom = (state === "hablando" || isIdle) ? 1.0 : 0.35;
      this._addBoneTarget(b, "rightShoulder", 0, -F * 0.05 * handBeatR * armFreedom, D * 0.05 * handBeatR * armFreedom);
      this._addBoneTarget(
        b,
        "rightUpperArm",
        RX * (0.16 + handBeatR * 0.18) * armFreedom,
        -F * (0.14 + handBeatR * 0.12) * armFreedom,
        -D * (-0.22 - handBeatR * 0.16) * armFreedom
      );
      this._addBoneTarget(
        b,
        "rightLowerArm",
        RX * 0.16 * handBeatR * armFreedom,
        -F * (0.48 + handBeatR * 0.38) * armFreedom,
        0
      );
      this._addBoneTarget(b, "rightHand", 0.12 * handBeatR * armFreedom, -F * 0.18 * handBeatR * armFreedom, 0);

      this._addBoneTarget(b, "leftShoulder", 0, F * 0.04 * handBeatL * armFreedom, -D * 0.04 * handBeatL * armFreedom);
      this._addBoneTarget(
        b,
        "leftUpperArm",
        RX * (0.10 + handBeatL * 0.14) * armFreedom,
        F * (0.10 + handBeatL * 0.10) * armFreedom,
        D * (-0.14 - handBeatL * 0.12) * armFreedom
      );
      this._addBoneTarget(
        b,
        "leftLowerArm",
        RX * 0.12 * handBeatL * armFreedom,
        F * (0.32 + handBeatL * 0.28) * armFreedom,
        0
      );

      exprTargets.happy = Math.max(exprTargets.happy, 0.32 + voiceIntensity * 0.22);
      exprTargets.surprised = Math.max(exprTargets.surprised, Math.max(0, voiceIntensity - 0.55) * 0.28);
    }

    if (this.headpatTimer > 0) {
      const p = Math.sin((this.headpatTimer / 1.65) * Math.PI);
      const purrSway = Math.sin(tHead * 6.5) * 0.05 * p;
      hipsY -= 0.012 * p;
      this._addBoneTarget(b, "spine", 0.03 * p, 0, purrSway * 0.4);
      this._addBoneTarget(b, "leftShoulder", 0, 0, -D * 0.08 * p);
      this._addBoneTarget(b, "rightShoulder", 0, 0, D * 0.08 * p);
      this._setBoneTarget(b, "neck", -0.02, purrSway * 0.5, 0.06 * p);
      this._setBoneTarget(b, "head", 0.04 * p, purrSway, (0.14 + purrSway) * p);
      leftHandPreset = "relaxed";
      rightHandPreset = "relaxed";
      exprTargets.relaxed = Math.max(exprTargets.relaxed, 0.88);
      exprTargets.happy = Math.max(exprTargets.happy, 0.92);
      exprTargets.blush = Math.max(exprTargets.blush, 0.95);
    }

    if (this.appearTimer > 0) {
      const t = 1 - this.appearTimer / 1.45;
      const wave = expressiveWave(tHands * 8.5, 0.0) * 0.26;
      const easeIntro = Math.sin(Math.min(1, t * 1.5) * Math.PI * 0.5);

      hipsY += Math.max(0, Math.sin(t * Math.PI)) * 0.022;
      this._setBoneTarget(b, "head", -0.04, 0.06, -0.11 * easeIntro);
      this._setBoneTarget(b, "neck", -0.02, 0.03, -0.04 * easeIntro);
      this._setBoneTarget(b, "rightShoulder", 0, -F * 0.08, D * 0.12 * easeIntro);
      this._setBoneTarget(b, "rightUpperArm", RX * 0.24, -F * 0.38, D * (0.06 * easeIntro));
      this._setBoneTarget(b, "rightLowerArm", RX * 0.18, -F * (1.82 * easeIntro), 0);
      this._setBoneTarget(b, "rightHand", 0.08, 0, -D * (wave * easeIntro * 0.90));

      rightHandPreset = "wave_open";
      leftHandPreset = "relaxed";
      exprTargets.happy = 0.95;
      exprTargets.relaxed = 0.45;
      exprTargets.blush = 0.45;
    }

    if (this.disappearTimer > 0) {
      hipsY -= 0.022;
      hipsZ -= 0.025;
      this._setBoneTarget(b, "spine", 0.18, 0, 0);
      this._setBoneTarget(b, "chest", 0.12, 0, 0);
      this._setBoneTarget(b, "head", 0.20, 0, 0);
      exprTargets.relaxed = 0.70;
    }

    if (this.tapTimer > 0) {
      const t = 1 - this.tapTimer / 1.15;
      const wave = expressiveWave(tHands * 9.0, 0.5) * 0.24;
      const easeIntro = Math.sin(Math.min(1, t * 1.8) * Math.PI * 0.5);

      hipsY += Math.sin(t * Math.PI) * 0.028;
      this._setBoneTarget(b, "head", -0.04, -0.05, 0.11 * easeIntro);
      this._setBoneTarget(b, "leftShoulder", 0, F * 0.08, -D * 0.12 * easeIntro);
      this._setBoneTarget(b, "leftUpperArm", RX * 0.24, F * 0.38, -D * (0.06 * easeIntro));
      this._setBoneTarget(b, "leftLowerArm", RX * 0.18, F * (1.82 * easeIntro), 0);
      this._setBoneTarget(b, "leftHand", 0.08, 0, D * (wave * easeIntro * 0.90));

      leftHandPreset = "wave_open";
      rightHandPreset = "relaxed";
      exprTargets.happy = 0.95;
      exprTargets.blush = 0.55;
    }

    // ------------------------------------------------------------------
    // CAPA DE VIDA (LifeDirector)
    // Todo es ADITIVO: se suma a la pose del estado sin pisarla, de modo que
    // el personaje nunca queda congelado en una pose rigida.
    // ------------------------------------------------------------------
    if (life) {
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
          this._addBoneTarget(b, "leftLowerLeg", kneeL, 0, 0);
          this._addBoneTarget(b, "rightLowerLeg", kneeR, 0, 0);
          this._addBoneTarget(b, "leftFoot", -Math.max(0, w) * 0.07, 0, 0);
          this._addBoneTarget(b, "rightFoot", -Math.max(0, -w) * 0.07, 0, 0);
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

      // --- Gesto de reposo en curso (con anticipacion) ---
      if (life.bones && Object.keys(life.bones).length) {
        for (const [boneName, d] of Object.entries(life.bones)) {
          const signs = this._lifeBoneSigns(boneName);
          if (!signs) continue;
          this._addBoneTarget(b, boneName, d.x * signs[0], d.y * signs[1], d.z * signs[2]);
        }
      }
    }

    return { boneTargets: b, exprTargets, hipsX, hipsY, hipsZ, leftHandPreset, rightHandPreset };
  }

  /**
   * Signos de convencion por hueso para las deltas del LifeDirector, de modo
   * que un gesto se escriba en terminos naturales y se aplique igual en los
   * dos lados (y en modelos con distinta convencion de ejes).
   */
  _lifeBoneSigns(boneName) {
    const { armDownSign: D, armForwardSign: F, armRaiseXSign: RX } = this.signs;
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
      case "hips":
      case "spine":
      case "chest":
      case "neck":
      case "head":
        return [1, 1, 1];
      default:
        return null;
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
    if (audioFrame) this.audioFrame = audioFrame;
    if (this.appearTimer > 0) this.appearTimer = Math.max(0, this.appearTimer - dt);
    if (this.disappearTimer > 0) this.disappearTimer = Math.max(0, this.disappearTimer - dt);
    if (this.tapTimer > 0) this.tapTimer = Math.max(0, this.tapTimer - dt);
    if (this.headpatTimer > 0) this.headpatTimer = Math.max(0, this.headpatTimer - dt);
    if (this.dizzyTimer > 0) this.dizzyTimer = Math.max(0, this.dizzyTimer - dt);
    if (this.specialAnimTimer > 0) this.specialAnimTimer = Math.max(0, this.specialAnimTimer - dt);

    let effectiveState = state;
    if (this.dizzyTimer > 0) {
      effectiveState = "mareado";
    } else if (this.specialAnimTimer > 0 && this.currentSpecialAnim) {
      effectiveState = this.currentSpecialAnim;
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

    // 1. Ciclos automÃ¡ticos de postura en reposo (Contrapposto orgÃ¡nico).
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

    // 3. CoordinaciÃ³n Ojo-Cabeza Cognitiva (Fijaciones SacÃ¡dicas Anime y Eye-Lead VOR)
    this.saccadeTimer += dt;
    this.gazeFixation.timer += dt;

    if (this.pointerLook.active) {
      // Seguimiento atento del cursor con microsacadas biolÃ³gicas
      if (this.saccadeTimer >= this.nextSaccadeAt) {
        this.saccadeTimer = 0;
        this.nextSaccadeAt = 0.8 + Math.random() * 1.2;
        this.saccadeOffset.x = (Math.random() - 0.5) * 0.035;
        this.saccadeOffset.y = (Math.random() - 0.5) * 0.03;
      }
      this.gazeFixation.targetX = this.pointerLook.x * 0.78 + this.saccadeOffset.x;
      this.gazeFixation.targetY = this.pointerLook.y * 0.48 + this.saccadeOffset.y;
    } else {
      // En reposo: Fijaciones discretas (anime gaze 1.8-3.5s) en vez de barridos sinusoidales mecÃ¡nicos
      if (this.gazeFixation.timer >= this.gazeFixation.nextFixationAt) {
        this.gazeFixation.timer = 0;
        this.gazeFixation.nextFixationAt = 1.8 + Math.random() * 2.2;
        const roll = Math.random();
        if (roll < 0.60) {
          // Mirada al usuario / pantalla con sutil variaciÃ³n natural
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

    // AmortiguaciÃ³n de impacto de aterrizaje al soltar
    if (this.landingFlexTimer > 0) {
      this.landingFlexTimer = Math.max(0, this.landingFlexTimer - dt);
      this.landingFlexAmount = Math.max(0, this.landingFlexAmount - dt * 0.12);
    }

    // Micro-movilidad autónoma en el espacio (Deambulación y pasos libres en el suelo)
    if (isIdle && !this.isDragging && !this.isAnimationClipPlaying && !this.pointerLook.active) {
      this.roamTimer += dt;
      if (this.roamTimer >= this.nextRoamAt) {
        this.roamTimer = 0;
        this.nextRoamAt = 4.8 + Math.random() * 5.2; // Intervalos más vivos entre 4.8 y 10s
        this.isRoamMoving = true;
        this.roamProgress = 0;
        this.roamStartX = this.roamCurrentX;
        
        // Destino físico con desplazamiento claro (mínimo 14 cm de distancia para dar pasos reales)
        const minMove = 0.14;
        let targetX = (Math.random() - 0.5) * 0.42;
        if (Math.abs(targetX - this.roamStartX) < minMove) {
          const dir = targetX >= this.roamStartX ? 1 : -1;
          targetX = this.roamStartX + dir * (minMove + Math.random() * 0.12);
        }
        this.roamTargetX = THREE.MathUtils.clamp(targetX, -0.22, 0.22);
        
        const dist = Math.abs(this.roamTargetX - this.roamStartX);
        const stepDist = 0.085; // longitud de paso
        const steps = Math.max(2, Math.round(dist / stepDist));
        this.roamTotalSteps = steps;
        const secondsPerStep = 0.44; // cadencia alegre anime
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
          // Curva suave de traslación
          const s = t * t * (3 - 2 * t);
          this.roamCurrentX = this.roamStartX + (this.roamTargetX - this.roamStartX) * s;
          
          // Giro tridimensional hacia la dirección de la marcha (perspectiva 3/4 isométrica anime ~55°)
          // Para avanzar hacia la derecha (+X en world), el avatar debe rotar hacia -Y
          const dir = Math.sign(this.roamTargetX - this.roamStartX) || 1;
          const turnEnvelope = Math.sin(t * Math.PI);
          this.roamFacingAngle = -dir * 0.96 * turnEnvelope;
        }
      }
    } else if (this.pointerLook.active || this.isDragging || this.isAnimationClipPlaying) {
      this.isRoamMoving = false;
      this.roamFacingAngle = 0;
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

    avatarRoot.position.x = damp(avatarRoot.position.x || 0, finalRootX, this.isRoamMoving ? 14 : 8, dt);
    avatarRoot.position.y = damp(avatarRoot.position.y || 0, finalRootY, 14, dt);
    avatarRoot.rotation.y = damp(avatarRoot.rotation.y || 0, finalRootRotY, 14, dt);

    if (!vrm) return;

    this.lastState = effectiveState;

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

    // NÃºmero de pasos de simulaciÃ³n de este frame (paso fijo de 120 Hz).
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

    const softnessMult = this.stanceTransitionTimer > 0 ? 0.68 : 1.0;

    if (vrm?.lookAt) {
      // El seguimiento ocular se mantiene activo incluso durante bailes y poses
      // para que el personaje conserve la mirada viva hacia el usuario/cámara.
      vrm.lookAt.autoUpdate = true;
    }

    if (this.isAnimationClipPlaying) {
      // Si hay una animaciÃ³n FBX/VRMA activa, preservamos los huesos del clip y realineamos los resortes
      for (const boneName of Object.keys(boneTargets)) {
        const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
        if (node && this.springs[boneName]) {
          this.springs[boneName].reset(node.rotation.x, node.rotation.y, node.rotation.z);
        }
      }
    } else {
      // CinemÃ¡tica procedural fÃ­sica normal.
      // Se integra con paso fijo (120 Hz) para que la inercia, el rebote y el
      // retardo por hueso sean idÃ©nticos a 30, 60 o 144 fps.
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

      // Si no hubo ningÃºn sub-paso (frame muy rÃ¡pido) se registra igualmente el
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

      // ArticulaciÃ³n completa de los 30 huesos falÃ¡ngicos de las manos acopladas a la respiraciÃ³n y prosodia
      applyHandPoseSmooth(vrm.humanoid, "left", leftHandPreset, dt, this.fingerState, this.breathWave, 0);
      applyHandPoseSmooth(vrm.humanoid, "right", rightHandPreset, dt, this.fingerState, this.breathWave, smoothLevel);
    }

    // 5. Motor de ExpresiÃ³n Facial Universal Multi-Modelo (4 Canales AnatÃ³micos Ortogonales: Cejas, Ojos, Boca/Colmillo, FX)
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
    const exprMouthScale = clamp(1.0 - speechTotal * 1.15, 0, 1);

    // Receta canÃ³nica de las 4 zonas faciales independientes (sin colisiones entre zonas)
    const zones = {
      brow: { type: "neutral", w: 0 },
      eye: { mode: "open", w: 0 },
      mouth: { shape: "neutral", w: 0, fang: "none", fangW: 0 },
      fx: { blush: clamp(faceOut.blush || 0, 0, 1), tears: 0, gloom: 0 },
    };

    if (effectiveState === "tsundere" || effectiveState === "puchero") {
      zones.brow = { type: "angry", w: 0.88 };
      zones.eye = { mode: "jitome", w: 0.82 };
      zones.mouth = { shape: "pout", w: 0.90, fang: "none", fangW: 0 };
      zones.fx.blush = 0.90;
    } else if (effectiveState === "tehepero") {
      zones.brow = { type: "fun", w: 0.85 };
      zones.eye = { mode: "wink_right_joy", w: 1.0 };
      zones.mouth = { shape: "tehepero", w: 0.92, fang: "single", fangW: 0.68 };
      zones.fx.blush = 0.65;
    } else if (effectiveState === "smug" || effectiveState === "niyari") {
      zones.brow = { type: "fun", w: 0.88 };
      zones.eye = { mode: "smug", w: 0.85 };
      zones.mouth = { shape: "smug", w: 0.90, fang: "right", fangW: 0.92 };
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
      zones.eye = { mode: "fun_open", w: 0.90 };
      zones.mouth = { shape: "cat_omega", w: 0.95, fang: "both", fangW: 0.92 };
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
      zones.eye = { mode: "wink_right_joy", w: 1.0 };
      zones.mouth = { shape: "smile_open", w: 0.85, fang: "single", fangW: 0.50 };
      zones.fx.blush = 0.85;
    } else if (this.headpatTimer > 0) {
      zones.brow = { type: "joy", w: 0.90 };
      zones.eye = { mode: "closed_joy", w: 1.0 };
      zones.mouth = { shape: "cat_omega", w: 0.80, fang: "single", fangW: 0.45 };
      zones.fx.blush = 0.95;
    } else if (
      effectiveState === "celebrando" ||
      effectiveState === "alegre" ||
      effectiveState === "victoria" ||
      effectiveState === "festejo_paz" ||
      effectiveState === "asentir"
    ) {
      zones.brow = { type: "joy", w: 0.90 };
      zones.eye = { mode: "closed_joy", w: 1.0 };
      zones.mouth = { shape: "smile_open", w: 0.85, fang: "single", fangW: 0.40 };
    } else if (effectiveState === "timida" || effectiveState === "apenada") {
      zones.brow = { type: "sorrow", w: 0.68 };
      zones.eye = { mode: "fun_open", w: 0.72 };
      zones.mouth = { shape: "pout", w: 0.55, fang: "none", fangW: 0 };
      zones.fx.blush = 1.0;
    } else if (effectiveState === "pensando" || effectiveState === "pensando_arquitectura") {
      zones.brow = { type: "fun", w: 0.45 };
      zones.eye = { mode: "wink_left_soft", w: 0.32 };
      zones.mouth = { shape: "pout", w: 0.32, fang: "none", fangW: 0 };
    } else if (effectiveState === "confundido" || effectiveState === "confundida") {
      zones.brow = { type: "sorrow", w: 0.78 };
      zones.eye = { mode: "shock", w: 0.55 };
      zones.mouth = { shape: "pout", w: 0.55, fang: "none", fangW: 0 };
    } else {
      // Estados estÃ¡ndar / reposo / habla / saludo: mantener ojos abiertos y expresivos sin sobrecierre
      const joyLevel = Math.max(faceOut.happy || 0, faceOut.relaxed || 0);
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
      } else if (joyLevel > 0.08) {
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
      // PERFIL 1: VRoid AtÃ³mico (Hatsune Miku, Alice Chan, 4638934083462534908)
      // Se anulan al 100% los presets Fcl_ALL_* compuestos para evitar colisiones de pÃ¡rpados y boca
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

      // 2. Canal Ojos y PÃ¡rpados (Fcl_EYE_*) con presupuesto estricto <= 1.0 por pÃ¡rpado
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      const openScale = clamp(1.0 - blinkVal, 0, 1);
      if (em === "closed_sleep") {
        directTargets.Fcl_EYE_Close = 1.0;
      } else if (em === "closed_joy") {
        directTargets.Fcl_EYE_Joy = 1.0;
      } else if (em === "wink_right_joy") {
        directTargets.Fcl_EYE_Joy_R = 1.0; // Ojo derecho en arco feliz exacto 1.0, ojo izquierdo 100% abierto
      } else if (em === "wink_left_joy") {
        directTargets.Fcl_EYE_Joy_L = 1.0;
      } else if (em === "wink_left_soft") {
        directTargets.Fcl_EYE_Close_L = ew;
        directTargets.Fcl_EYE_Fun = clamp(0.45, 0, 1.0 - ew);
      } else if (em === "jitome") {
        directTargets.Fcl_EYE_Angry = ew * openScale;
        directTargets.Fcl_EYE_Spread = ew * 0.40;
        if (blinkVal > 0.05) directTargets.Fcl_EYE_Close = blinkVal;
      } else if (em === "smug") {
        const leftWink = 0.18 * openScale;
        directTargets.Fcl_EYE_Close_L = leftWink;
        directTargets.Fcl_EYE_Fun = Math.min(ew, 0.98 - leftWink) * openScale;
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
        directTargets.Fcl_MTH_Fun = mw;
      } else if (ms === "smug") {
        directTargets.Fcl_MTH_Fun = mw;
      } else if (ms === "pout") {
        directTargets.Fcl_MTH_Up = mw * 0.82;
        directTargets.Fcl_MTH_Angry = mw * 0.18;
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

      // NormalizaciÃ³n estricta del presupuesto de apertura de boca en VRoid (<= 1.0)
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
      // PERFIL 2: MMD / VTuber JaponÃ©s Nativo (ej. rakkun.vrm)
      if (exp) {
        for (const k of ["happy", "sad", "angry", "relaxed", "surprised", "blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh"]) {
          this._applyExpression(exp, k, 0, 24, dt);
        }
      }

      // 1. Cejas (anulando ä¸Š/ä¸‹ que algunos modelos MMD vinculan por error a lookUp/lookDown)
      directTargets["ä¸Š"] = 0;
      directTargets["ä¸‹"] = 0;
      if (zones.brow.type === "angry") directTargets["æ€’ã‚Š"] = zones.brow.w;
      else if (zones.brow.type === "sorrow" || zones.brow.type === "surprised") directTargets["å›°ã‚‹"] = zones.brow.w * (zones.brow.type === "surprised" ? 0.45 : 1.0);
      else if (zones.brow.type === "joy" || zones.brow.type === "fun") directTargets["ã«ã“ã‚Š"] = zones.brow.w;

      // 2. Ojos (mÃ¡ximo 1 morph de cierre por ojo)
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      if (em === "closed_sleep") {
        directTargets["ã¾ã°ãŸã"] = 1.0;
      } else if (em === "closed_joy") {
        directTargets["ç¬‘ã„"] = 1.0;
      } else if (em === "wink_right_joy") {
        directTargets["ã‚¦ã‚£ãƒ³ã‚¯å³"] = 1.0;
      } else if (em === "wink_left_joy") {
        directTargets["ã‚¦ã‚£ãƒ³ã‚¯"] = 1.0;
      } else if (em === "wink_left_soft") {
        directTargets["ã˜ã¨ç›®"] = ew;
      } else if (em === "jitome") {
        directTargets["ã˜ã¨ç›®"] = ew;
      } else if (em === "smug") {
        directTargets["ã˜ã¨ç›®"] = ew * 0.65;
        directTargets["ï½·ï¾˜ï½¯"] = ew * 0.45;
      } else if (em === "heart") {
        directTargets["ã¯ãã¨"] = 1.0;
        directTargets["æ˜Ÿç›®"] = 0.70;
        if (blinkVal > 0.05) directTargets["ç¬‘ã„"] = blinkVal;
      } else if (em === "shock") {
        directTargets["ã³ã£ãã‚Š"] = ew;
        if (ew > 0.75) {
          directTargets["æã‚ã—ã„å­ï¼"] = ew;
          directTargets["çž³å°"] = ew * 0.85;
          directTargets["å…‰ä¸‹"] = ew;
        }
      } else if (em === "cry") {
        directTargets["ãªã”ã¿"] = ew * 0.85;
      } else if (em === "fun_open") {
        if (blinkVal > 0.05) directTargets["ç¬‘ã„"] = blinkVal;
      } else {
        if (blinkVal > 0.01) directTargets["ã¾ã°ãŸã"] = blinkVal;
      }

      // 3. Boca y Colmillos
      const ms = zones.mouth.shape;
      const mw = zones.mouth.w * exprMouthScale;
      if (ms === "tehepero") {
        directTargets["ã¦ã¸ãºã‚"] = mw;
      } else if (ms === "smug") {
        directTargets["ã«ã‚„ã‚Š"] = mw;
      } else if (ms === "pout") {
        directTargets["â–²"] = mw * 0.80;
        directTargets["å£è§’ä¸‹ã’"] = mw * 0.35;
      } else if (ms === "cat_omega") {
        directTargets["Ï‰"] = mw;
      } else if (ms === "smile_open") {
        directTargets["ãƒ¯"] = mw;
      } else if (ms === "smile_closed") {
        directTargets["å£è§’ä¸Šã’"] = mw;
      } else if (ms === "shock") {
        directTargets["â–²"] = mw * 0.85;
      } else if (ms === "cry") {
        directTargets["â–¡"] = mw * 0.65;
        directTargets["å£è§’ä¸‹ã’"] = mw * 0.45;
      } else if (ms === "sleep_breath") {
        directTargets["ã‚ï¼’"] = (0.25 + 0.12 * Math.sin(elapsed * 1.5)) * exprMouthScale;
      }

      if (zones.mouth.fang !== "none") {
        directTargets["çŠ¬æ­¯"] = zones.mouth.fangW;
      }

      if (speechTotal > 0.01) {
        directTargets["ã‚"] = aa;
        directTargets["ã„"] = ih;
        directTargets["ã†"] = ou;
        directTargets["ãˆ"] = ee;
        directTargets["ãŠ"] = oh;
      }

      // 4. Mejillas y FX nativos
      directTargets["ç…§ã‚Œ"] = zones.fx.blush;
      directTargets["æ¶™"] = zones.fx.tears;
      directTargets["ãŒãƒ¼ã‚“"] = zones.fx.gloom;
    } else if (profile.archetype === "CUSTOM_ROMAJI") {
      // PERFIL 3: Custom Romaji / VRChat Booth (ej. 1387880372248538184.vrm - YoiFace / CMayuD)
      // Se desactivan los presets VRM base porque en este modelo comparten el Ã­ndice 0 (pÃ¡rpado) entre Blink, Angry y Sorrow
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

      // 2. Ojos (YoiFace) con presupuesto estricto <= 1.0 por pÃ¡rpado
      const em = zones.eye.mode;
      const ew = zones.eye.w;
      if (em === "closed_sleep") {
        directTargets.blink_left = 1.0;
        directTargets.blink_right = 1.0;
      } else if (em === "closed_joy") {
        directTargets.Nico_L = 1.0;
        directTargets.Nico_R = 1.0;
      } else if (em === "wink_right_joy") {
        directTargets.Nico_R = 1.0;
        directTargets.lowerlid_left = 0.55;
      } else if (em === "wink_left_joy") {
        directTargets.Nico_L = 1.0;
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
      if (em === "closed_sleep" || em === "closed_joy") {
        directTargets.eyeBlinkLeft = 1.0;
        directTargets.eyeBlinkRight = 1.0;
      } else if (em === "wink_right_joy") {
        directTargets.eyeBlinkRight = 1.0;
        directTargets.Cute_Eyes = 0.85;
      } else if (em === "wink_left_joy") {
        directTargets.eyeBlinkLeft = 1.0;
        directTargets.Cute_Eyes = 0.85;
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
          // Modulación normal de parpadeo y miradas
          if (zones.eye.mode === "closed_sleep") {
            safeBlink = 1.0;
          } else if (zones.eye.mode === "closed_joy") {
            safeEmotions.happy = 0.85;
            safeBlink = 0.90;
          } else if (zones.eye.mode === "wink_right_joy") {
            safeBlinkR = 1.0;
            safeEmotions.happy = 0.65;
          } else if (zones.eye.mode === "wink_left_joy" || zones.eye.mode === "wink_left_soft") {
            safeBlinkL = zones.eye.w;
            safeEmotions.happy = 0.65;
          } else if (zones.eye.mode === "jitome") {
            safeEmotions.angry = zones.eye.w * 0.75;
            safeBlink = 0.22;
          } else if (zones.eye.mode === "smug" || zones.eye.mode === "fun_open" || zones.eye.mode === "heart") {
            safeEmotions.relaxed = zones.eye.w * 0.85;
          } else if (zones.eye.mode === "shock") {
            safeEmotions.surprised = zones.eye.w;
          } else if (zones.eye.mode === "cry") {
            safeEmotions.sad = zones.eye.w;
          } else {
            safeBlink = blinkVal;
          }
        }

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
      // Si el modelo ya tiene un blendshape nativo de rubor (ej. ç…§ã‚Œ en rakkun), no duplicar con planos 3D
      const planeOpacity = profile.hasNativeBlushMorph ? 0.0 : clamp(zones.fx.blush * 0.78, 0, 0.85);
      this.blushMat.opacity = damp(this.blushMat.opacity || 0, planeOpacity, 14, dt);
    }

    // FÃ­sica de pelo, ropa y contenido suelto (anim/cloth.js).
    // AquÃ­ se activan la gravedad y la caÃ­da de rigidez por cadena, y se
    // generan las rÃ¡fagas: el pelo cuelga, oscila y puede "posarse".
    this.cloth.apply(vrm, {
      elapsed,
      dt,
      dragging: this.isDragging,
      dragVelocity: this.isDragging ? this.dragVel : null,
    });

    // ActualizaciÃ³n del nÃºcleo VRM (cinemÃ¡tica humanoide, lookAt y expresiones base)
    vrm.update(dt);

    // AplicaciÃ³n amortiguada de canales atÃ³micos directos post-vrm.update con recorte matemÃ¡tico [0.0, 1.0]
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

      // GarantÃ­a universal: ningÃºn morphTargetInfluence en ninguna malla puede exceder [0.0, 1.0]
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
