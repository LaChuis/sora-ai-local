import * as THREE from "three";

const BONE_PATTERNS = [
  ["hips", [/\bhips?\b/i, /\bpelvis\b/i, /bip01[_\s]?pelvis/i, /センター|腰/]],
  ["spine", [/\bspine\b(?!.*(1|2|3|upper))/i, /\bspine0?1\b/i, /bip01[_\s]?spine$/i, /上半身$/]],
  ["chest", [/\b(upper_?chest|chest|spine0?2|spine0?3)\b/i, /bip01[_\s]?spine1/i, /上半身2/]],
  ["neck", [/\bneck\b/i, /bip01[_\s]?neck/i, /首/]],
  ["head", [/\bhead\b/i, /bip01[_\s]?head/i, /頭/]],

  ["leftShoulder", [/(left|l)[_\s.]*shoulder|shoulder[_\s.]*(l|left)|clavicle[_\s.]*(l|left)|左肩/i]],
  ["rightShoulder", [/(right|r)[_\s.]*shoulder|shoulder[_\s.]*(r|right)|clavicle[_\s.]*(r|right)|右肩/i]],
  ["leftUpperArm", [/left[_\s.]*upper[_\s.]*arm|upper[_\s.]*arm[_\s.]*l\b|leftarm|l[_\s.]*upperarm|左腕/i]],
  ["rightUpperArm", [/right[_\s.]*upper[_\s.]*arm|upper[_\s.]*arm[_\s.]*r\b|rightarm|r[_\s.]*upperarm|右腕/i]],
  ["leftLowerArm", [/left[_\s.]*(lower[_\s.]*arm|forearm)|forearm[_\s.]*l\b|lower[_\s.]*arm[_\s.]*l\b|l[_\s.]*forearm|左ひじ|左肘/i]],
  ["rightLowerArm", [/right[_\s.]*(lower[_\s.]*arm|forearm)|forearm[_\s.]*r\b|lower[_\s.]*arm[_\s.]*r\b|r[_\s.]*forearm|右ひじ|右肘/i]],
  ["leftHand", [/left[_\s.]*hand|hand[_\s.]*l\b|l[_\s.]*hand|leftwrist|左手首|左手/i]],
  ["rightHand", [/right[_\s.]*hand|hand[_\s.]*r\b|r[_\s.]*hand|rightwrist|右手首|右手/i]],

  ["leftUpperLeg", [/left[_\s.]*(upper[_\s.]*leg|upleg|thigh)|(upper[_\s.]*leg|upleg|thigh)[_\s.]*l\b|leftupleg|左足$/i]],
  ["rightUpperLeg", [/right[_\s.]*(upper[_\s.]*leg|upleg|thigh)|(upper[_\s.]*leg|upleg|thigh)[_\s.]*r\b|rightupleg|右足$/i]],
  ["leftLowerLeg", [/left[_\s.]*(lower[_\s.]*leg|leg|shin|calf)|(lower[_\s.]*leg|shin|calf)[_\s.]*l\b|leftleg|左ひざ|左膝/i]],
  ["rightLowerLeg", [/right[_\s.]*(lower[_\s.]*leg|leg|shin|calf)|(lower[_\s.]*leg|shin|calf)[_\s.]*r\b|rightleg|右ひざ|右膝/i]],
  ["leftFoot", [/left[_\s.]*foot|foot[_\s.]*l\b|l[_\s.]*foot|leftankle|左足首/i]],
  ["rightFoot", [/right[_\s.]*foot|foot[_\s.]*r\b|r[_\s.]*foot|rightankle|右足首/i]],
  ["leftToes", [/left[_\s.]*toe|toe[_\s.]*l\b|左つま先/i]],
  ["rightToes", [/right[_\s.]*toe|toe[_\s.]*r\b|右つま先/i]],
  ["leftEye", [/left[_\s.]*eye|eye[_\s.]*l\b|左目/i]],
  ["rightEye", [/right[_\s.]*eye|eye[_\s.]*r\b|右目/i]],
];

const _deltaQuat = new THREE.Quaternion();

/**
 * Envuelve un hueso real FBX/GLB/Unity con una interfaz compatible con
 * VRMHumanoid (`rotation`, `position`, `getWorldPosition`, `worldToLocal`, `add`)
 * componiendo las rotaciones respecto a su bind-pose original.
 */
class VirtualNormalizedBone {
  constructor(realBone) {
    this.realBone = realBone;
    this.name = realBone.name;
    this.restQuat = realBone.quaternion.clone();
    this.restPos = realBone.position.clone();
    this.rotation = new THREE.Euler(0, 0, 0, "XYZ");
    this.position = realBone.position.clone();
  }

  syncToRealBone() {
    _deltaQuat.setFromEuler(this.rotation);
    this.realBone.quaternion.copy(this.restQuat).multiply(_deltaQuat);
    this.realBone.position.copy(this.position);
  }

  getWorldPosition(target) {
    this.syncToRealBone();
    this.realBone.updateMatrixWorld(true);
    return this.realBone.getWorldPosition(target);
  }

  getWorldQuaternion(target) {
    this.syncToRealBone();
    this.realBone.updateMatrixWorld(true);
    return this.realBone.getWorldQuaternion(target);
  }

  worldToLocal(vec) {
    this.realBone.updateMatrixWorld(true);
    return this.realBone.worldToLocal(vec);
  }

  add(child) {
    this.realBone.add(child);
  }
}

/**
 * Crea un adaptador compatible con `VrmPoseAnimator` a partir de cualquier modelo
 * 3D genérico (`.fbx`, `.glb`, `.unitypackage` o `.blend` exportado).
 */
export function createUniversalVrmAdapter(root) {
  if (!root) return null;

  root.updateMatrixWorld(true);
  const bonesByRole = new Map();
  const allVirtualBones = [];

  root.traverse((obj) => {
    if (!obj.isBone) return;
    const bname = obj.name || "";
    for (const [role, patterns] of BONE_PATTERNS) {
      if (bonesByRole.has(role)) continue;
      if (patterns.some((rx) => rx.test(bname))) {
        const vb = new VirtualNormalizedBone(obj);
        bonesByRole.set(role, vb);
        allVirtualBones.push(vb);
        break;
      }
    }
  });

  if (!bonesByRole.has("hips") || (!bonesByRole.has("spine") && !bonesByRole.has("head"))) {
    return null;
  }

  // Detectar cadenas colgantes (falda / pelo / cintas / orejas) por nombre de hueso
  const pseudoJoints = [];
  root.traverse((obj) => {
    if (!obj.isBone) return;
    const n = (obj.name || "").toLowerCase();
    if (/skirt|hem|dress|frill|apron|pleat|coatskirt|hair|twin|ponytail|bang|ribbon|ear|tail/i.test(n)) {
      pseudoJoints.push({ bone: obj, settings: null, colliderGroups: [] });
    }
  });

  return {
    scene: root,
    meta: { metaVersion: "generic" },
    isUniversalAdapter: true,
    humanoid: {
      getNormalizedBoneNode: (role) => bonesByRole.get(role) || null,
      getRawBoneNode: (role) => bonesByRole.get(role)?.realBone || null,
    },
    springBoneManager: pseudoJoints.length > 0 ? { joints: new Set(pseudoJoints), colliders: [] } : null,
    lookAt: null,
    expressionManager: null,
    update: () => {
      for (const vb of allVirtualBones) {
        vb.syncToRealBone();
      }
      root.updateMatrixWorld(true);
    },
  };
}
