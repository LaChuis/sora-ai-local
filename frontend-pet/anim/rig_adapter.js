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

// Generar patrones para las 30 falanges manuales (Thumb..Little/Pinky) en FBX/Mixamo/Unity/MMD
for (const [side, sidePrefix, sideSuffix] of [
  ["left", "(left|l)[_\\s.]*", "[_\\s.]*(l|left)\\b"],
  ["right", "(right|r)[_\\s.]*", "[_\\s.]*(r|right)\\b"],
]) {
  const fingers = [
    ["Thumb", "(thumb|親指)", [
      ["Metacarpal", "(metacarpal|proximal|1)"],
      ["Proximal", "(intermediate|2|proximal)"],
      ["Distal", "(distal|3)"],
    ]],
    ["Index", "(index|人指)", [
      ["Proximal", "(proximal|1)"],
      ["Intermediate", "(intermediate|2)"],
      ["Distal", "(distal|3)"],
    ]],
    ["Middle", "(middle|中指)", [
      ["Proximal", "(proximal|1)"],
      ["Intermediate", "(intermediate|2)"],
      ["Distal", "(distal|3)"],
    ]],
    ["Ring", "(ring|薬指)", [
      ["Proximal", "(proximal|1)"],
      ["Intermediate", "(intermediate|2)"],
      ["Distal", "(distal|3)"],
    ]],
    ["Little", "(little|pinky|小指)", [
      ["Proximal", "(proximal|1)"],
      ["Intermediate", "(intermediate|2)"],
      ["Distal", "(distal|3)"],
    ]],
  ];
  for (const [fName, fAlias, phalanges] of fingers) {
    for (const [pName, pAlias] of phalanges) {
      BONE_PATTERNS.push([
        `${side}${fName}${pName}`,
        [new RegExp(`(${sidePrefix}${fAlias}[_\\s.]*${pAlias}|${fAlias}[_\\s.]*${pAlias}${sideSuffix})`, "i")],
      ]);
    }
  }
}

const _deltaQuat = new THREE.Quaternion();
const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpV3 = new THREE.Vector3();
const _tmpV4 = new THREE.Vector3();
const _tmpV5 = new THREE.Vector3();
const _tmpQ1 = new THREE.Quaternion();
const _tmpQ2 = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();

function computeNodeDepth(node) {
  let d = 0;
  let cur = node?.parent;
  while (cur) {
    d++;
    cur = cur.parent;
  }
  return d;
}

class UniversalSpringBoneManager {
  constructor(joints) {
    this.joints = new Set(joints);
    this.colliders = [];
    this._sortedJoints = [...joints].sort((a, b) => a.depth - b.depth);
    this._isSortedJointsDirty = false;
  }

  update(dt) {
    if (this._sortedJoints.length === 0) return;
    if (this._isSortedJointsDirty) {
      this._sortedJoints = [...this.joints].sort((a, b) => a.depth - b.depth);
      this._isSortedJointsDirty = false;
    }

    const stepDt = Math.min(Math.max(dt || 0.016, 0.001), 0.033);

    for (const joint of this._sortedJoints) {
      const bone = joint.bone;
      const parent = bone?.parent;
      if (!bone || !parent) continue;

      // Resetear al rest pose antes de resolver la nueva orientación física
      bone.quaternion.copy(joint.restQuat);
      bone.updateMatrixWorld(true);

      const headWorld = _tmpV1.setFromMatrixPosition(bone.matrixWorld);
      const restTipWorld = _tmpV2.copy(joint.restLocalTip).applyMatrix4(bone.matrixWorld);
      const restDirWorld = _tmpV3.subVectors(restTipWorld, headWorld);
      const boneLenWorld = restDirWorld.length();
      if (boneLenWorld < 1e-5) continue;

      if (!joint.initialized) {
        joint.prevTip.copy(restTipWorld);
        joint.currTip.copy(restTipWorld);
        joint.initialized = true;
        continue;
      }

      const s = joint.settings;
      const drag = Math.min(0.92, Math.max(0.05, s.dragForce ?? 0.5));
      const stiff = Math.min(1.5, Math.max(0.05, s.stiffness ?? 0.55));
      const gravPow = s.gravityPower ?? 0.3;
      // No reutilizar el vector de gravedad como destino de la simulacion.
      // Algunos rigs no traen gravityDir y compartirlo con nextTip corromperia
      // la fuerza aplicada en ese frame.
      const gravDir = s.gravityDir || _tmpV5.set(0, -1, 0);

      // Inercia Verlet + fuerza de restauración elástica + gravedad/viento/jalón de cursor
      const nextTip = _tmpV4
        .subVectors(joint.currTip, joint.prevTip)
        .multiplyScalar(1 - drag)
        .add(joint.currTip);

      const stiffAlpha = Math.min(0.75, Math.max(0.04, stiff * stepDt * 18.0));
      nextTip.lerp(restTipWorld, stiffAlpha);
      nextTip.addScaledVector(gravDir, gravPow * boneLenWorld * stepDt * 4.2);

      // Colisión contra esferas del cuerpo (AutoSynthSkirtBodyColliders) y cursor
      if (Array.isArray(joint.colliderGroups)) {
        for (const group of joint.colliderGroups) {
          if (!group || !Array.isArray(group.colliders)) continue;
          for (const col of group.colliders) {
            const shape = col?.shape;
            if (!shape || typeof shape.radius !== "number" || shape.radius <= 0) continue;
            col.updateMatrixWorld?.(false);
            const colScale = col.matrixWorld ? _tmpScale.setFromMatrixScale(col.matrixWorld).y : 1.0;
            const colR = shape.radius * Math.max(0.01, colScale) + (s.hitRadius || 0.018);

            const colCenter = _tmpV3.copy(shape.offset || _tmpScale.set(0, 0, 0));
            if (col.matrixWorld) colCenter.applyMatrix4(col.matrixWorld);

            const diffX = nextTip.x - colCenter.x;
            const diffY = nextTip.y - colCenter.y;
            const diffZ = nextTip.z - colCenter.z;
            const distSq = diffX * diffX + diffY * diffY + diffZ * diffZ;
            if (distSq < colR * colR && distSq > 1e-8) {
              const dist = Math.sqrt(distSq);
              const push = colR / dist;
              nextTip.set(colCenter.x + diffX * push, colCenter.y + diffY * push, colCenter.z + diffZ * push);
            }
          }
        }
      }

      // Mantener distancia exacta del segmento desde la raíz del hueso
      const dirToTarget = _tmpV3.subVectors(nextTip, headWorld);
      if (dirToTarget.lengthSq() < 1e-8) continue;
      dirToTarget.normalize();
      nextTip.copy(headWorld).addScaledVector(dirToTarget, boneLenWorld);

      // Convertir dirección deseada al espacio local del padre y rotar suavemente
      parent.getWorldQuaternion(_tmpQ1).invert();
      const targetInParent = _tmpV2.copy(dirToTarget).applyQuaternion(_tmpQ1).normalize();
      const restInParent = _tmpScale.copy(joint.restLocalAxis).applyQuaternion(joint.restQuat).normalize();

      const dot = Math.max(-1, Math.min(1, restInParent.dot(targetInParent)));
      _tmpQ2.setFromUnitVectors(restInParent, targetInParent);
      // Limitar deformación máxima (~37 grados) para evitar inversión en poses extremas
      const maxAngle = 0.65;
      if (dot < Math.cos(maxAngle)) {
        _tmpQ1.identity().slerp(_tmpQ2, maxAngle / Math.max(0.001, Math.acos(dot)));
        bone.quaternion.copy(_tmpQ1).multiply(joint.restQuat);
      } else {
        bone.quaternion.copy(_tmpQ2).multiply(joint.restQuat);
      }
      bone.updateMatrixWorld(true);

      joint.prevTip.copy(joint.currTip);
      joint.currTip.copy(nextTip);
    }
  }
}

/**
 * Envuelve un hueso real FBX/GLB/Unity con una interfaz compatible con
 * VRMHumanoid (`rotation`, `position`, `getWorldPosition`, `worldToLocal`, `add`)
 * componiendo las rotaciones respecto a su bind-pose original.
 */
class VirtualNormalizedBone {
  constructor(realBone, restWorldQuat, hipsConvertMat3 = null) {
    this.realBone = realBone;
    this.name = realBone.name;
    this.restQuat = realBone.quaternion.clone();
    this.restWorldQuat = restWorldQuat.clone();
    this.restWorldQuatInv = restWorldQuat.clone().invert();
    this.restPos = realBone.position.clone();
    this.hipsConvertMat3 = hipsConvertMat3;
    this.rotation = new THREE.Euler(0, 0, 0, "XYZ");
    this.quaternion = new THREE.Quaternion();
    this.position = realBone.position.clone();
    this._syncing = false;

    this.rotation._onChange(() => {
      if (this._syncing) return;
      this._syncing = true;
      this.quaternion.setFromEuler(this.rotation, false);
      this._syncing = false;
      this.syncToRealBone();
    });
    this.quaternion._onChange(() => {
      if (this._syncing) return;
      this._syncing = true;
      this.rotation.setFromQuaternion(this.quaternion, undefined, false);
      this._syncing = false;
      this.syncToRealBone();
    });
  }

  syncToRealBone() {
    // Conjugación exacta: deltaRaw = W0^-1 * deltaAvatar * W0
    _tmpQ1.copy(this.restWorldQuatInv).multiply(this.quaternion).multiply(this.restWorldQuat);
    this.realBone.quaternion.copy(this.restQuat).multiply(_tmpQ1);
    if (this.hipsConvertMat3) {
      _tmpV1.subVectors(this.position, this.restPos).applyMatrix3(this.hipsConvertMat3);
      this.realBone.position.copy(this.restPos).add(_tmpV1);
    } else {
      this.realBone.position.copy(this.position);
    }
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
  const rawMatches = new Map();

  root.traverse((obj) => {
    if (!obj.isBone) return;
    const bname = obj.name || "";
    if (/_end$/i.test(bname)) return;
    for (const [role, patterns] of BONE_PATTERNS) {
      if (rawMatches.has(role)) continue;
      if (patterns.some((rx) => rx.test(bname))) {
        rawMatches.set(role, obj);
        break;
      }
    }
  });

  if (!rawMatches.has("hips") || (!rawMatches.has("spine") && !rawMatches.has("head"))) {
    return null;
  }

  // Asegurar que modelos exportados mirando hacia -Z queden orientados hacia +Z (+X izquierda)
  const lArmRaw = rawMatches.get("leftUpperArm");
  const rArmRaw = rawMatches.get("rightUpperArm");
  if (lArmRaw && rArmRaw) {
    const pL = lArmRaw.getWorldPosition(_tmpV1);
    const pR = rArmRaw.getWorldPosition(_tmpV2);
    if (pL.x < pR.x) {
      root.rotation.y += Math.PI;
      root.updateMatrixWorld(true);
    }
  }

  const rootWorldQuat = new THREE.Quaternion();
  root.getWorldQuaternion(rootWorldQuat);
  const rootWorldQuatInv = rootWorldQuat.clone().invert();
  const rootWorldScale = new THREE.Vector3();
  root.getWorldScale(rootWorldScale);

  const bonesByRole = new Map();
  const allVirtualBones = [];
  const objWorldQuat = new THREE.Quaternion();
  for (const [role, obj] of rawMatches.entries()) {
    obj.getWorldQuaternion(objWorldQuat);
    const restAvatarWorldQuat = rootWorldQuatInv.clone().multiply(objWorldQuat);

    let hipsConvertMat3 = null;
    if (role === "hips" && obj.parent) {
      const pQuat = new THREE.Quaternion();
      const pScale = new THREE.Vector3();
      obj.parent.getWorldQuaternion(pQuat);
      obj.parent.getWorldScale(pScale);
      const qAvatarToParent = pQuat.clone().invert().multiply(rootWorldQuat);
      const sFactor = (root.parent?.scale?.y || 1.0) / Math.max(1e-5, pScale.y);
      const mat4 = new THREE.Matrix4().makeRotationFromQuaternion(qAvatarToParent).scale(new THREE.Vector3(sFactor, sFactor, sFactor));
      hipsConvertMat3 = new THREE.Matrix3().setFromMatrix4(mat4);
    }

    const vb = new VirtualNormalizedBone(obj, restAvatarWorldQuat, hipsConvertMat3);
    bonesByRole.set(role, vb);
    allVirtualBones.push(vb);
  }

  const mappedBoneObjs = new Set(allVirtualBones.map((vb) => vb.realBone));

  // Detectar cadenas colgantes (falda / pelo / cintas / orejas / lazos) y construir física SpringBone ligera
  const pseudoJoints = [];
  const visitedSpringBones = new Set();
  root.traverse((obj) => {
    if (!obj.isBone || visitedSpringBones.has(obj) || mappedBoneObjs.has(obj)) return;
    const n = (obj.name || "").toLowerCase();
    if (/_end$/i.test(n)) return;
    if (/skirt|hem|dress|frill|apron|pleat|coatskirt|hair|twin|ponytail|bang|ribbon|ear|tail|tie|bow|cape|cloak/i.test(n)) {
      visitedSpringBones.add(obj);
      const childBone = obj.children?.find((c) => c.isBone) || null;
      const rawAxis = childBone && childBone.position.lengthSq() > 1e-6
        ? childBone.position.clone()
        : new THREE.Vector3(0, -0.07, 0);
      const boneLen = Math.min(0.28, Math.max(0.035, rawAxis.length()));
      const restLocalAxis = rawAxis.clone().normalize();
      const restLocalTip = restLocalAxis.clone().multiplyScalar(boneLen);
      const isSkirt = /skirt|hem|dress|frill|apron|pleat|coatskirt/i.test(n);

      pseudoJoints.push({
        bone: obj,
        child: childBone,
        depth: computeNodeDepth(obj),
        restQuat: obj.quaternion.clone(),
        restLocalAxis,
        restLocalTip,
        prevTip: new THREE.Vector3(),
        currTip: new THREE.Vector3(),
        initialized: false,
        settings: {
          gravityDir: new THREE.Vector3(0, -1, 0),
          gravityPower: isSkirt ? 0.22 : 0.36,
          stiffness: isSkirt ? 0.72 : 0.48,
          dragForce: isSkirt ? 0.56 : 0.48,
          dampingRatio: isSkirt ? 0.68 : 0.45,
          hitRadius: 0.018,
        },
        colliderGroups: [],
      });
    }
  });

  const springManager = pseudoJoints.length > 0 ? new UniversalSpringBoneManager(pseudoJoints) : null;

  return {
    scene: root,
    meta: { metaVersion: "generic" },
    isUniversalAdapter: true,
    humanoid: {
      getNormalizedBoneNode: (role) => bonesByRole.get(role) || null,
      getRawBoneNode: (role) => bonesByRole.get(role)?.realBone || null,
    },
    springBoneManager: springManager,
    lookAt: null,
    expressionManager: null,
    update: (dt = 0.016) => {
      for (const vb of allVirtualBones) {
        vb.syncToRealBone();
      }
      root.updateMatrixWorld(true);
      if (springManager) {
        springManager.update(dt);
        root.updateMatrixWorld(true);
      }
    },
  };
}
