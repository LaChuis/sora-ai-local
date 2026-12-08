import * as THREE from "three";
import { clamp, damp } from "./easing.js";

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();

/**
 * Construye el cuaternión que alinea el par ortogonal aproximado `(fromMain, fromSec)`
 * con `(toMain, toSec)` evitando gimbal lock y giros bruscos de eje longitudinal.
 */
export function quatAlignFrame(fromMain, toMain, fromSec, toSec, out = new THREE.Quaternion()) {
  const f1 = _v0.copy(fromMain).normalize();
  const t1 = _v1.copy(toMain).normalize();
  const qAlign = _q0.setFromUnitVectors(f1, t1);

  if (!fromSec || !toSec) {
    return out.copy(qAlign);
  }

  // Proyectar eje secundario al plano perpendicular a t1 y girar por torsión mínima
  const f2Rot = _v2.copy(fromSec).applyQuaternion(qAlign);
  f2Rot.addScaledVector(t1, -f2Rot.dot(t1));
  const t2Perp = _v3.copy(toSec);
  t2Perp.addScaledVector(t1, -t2Perp.dot(t1));

  if (f2Rot.lengthSq() > 1e-6 && t2Perp.lengthSq() > 1e-6) {
    f2Rot.normalize();
    t2Perp.normalize();
    const dot = clamp(f2Rot.dot(t2Perp), -1, 1);
    const cross = _v4.crossVectors(f2Rot, t2Perp);
    const sinA = cross.dot(t1);
    const angle = Math.atan2(sinA, dot);
    _q1.setFromAxisAngle(t1, angle);
    return out.copy(_q1).multiply(qAlign);
  }

  return out.copy(qAlign);
}

/**
 * Solucionador IK 3D analítico 2-huesos (hombro -> codo -> muñeca) + orientación de palma/dedos
 * en espacio de cuaterniones, con suavizado de trayectoria en arco en coordenadas locales al torso.
 */
export class ArmIKSolver {
  constructor() {
    this.sides = { left: null, right: null };
    this.blend = {
      left: { active: false, curLocal: new THREE.Vector3(), weight: 0, curDir: new THREE.Vector3(), curPalm: new THREE.Vector3() },
      right: { active: false, curLocal: new THREE.Vector3(), weight: 0, curDir: new THREE.Vector3(), curPalm: new THREE.Vector3() },
    };
  }

  calibrate(vrm) {
    this.sides = { left: null, right: null };
    this.resetBlending();
    const h = vrm?.humanoid;
    if (!h) return;

    // Reset temporal del torso y brazos a rest pose para medir ejes exactos en espacio mundial del modelo
    for (const rBone of ["hips", "spine", "chest", "neck", "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm", "leftHand", "rightHand"]) {
      const n = h.getNormalizedBoneNode(rBone);
      if (n) n.rotation.set(0, 0, 0);
    }
    vrm.scene.updateMatrixWorld(true);
    const rootQuat = new THREE.Quaternion();
    vrm.scene.getWorldQuaternion(rootQuat);
    const rootQuatInv = rootQuat.clone().invert();

    const pShL = new THREE.Vector3();
    const pShR = new THREE.Vector3();
    const nShL = h.getNormalizedBoneNode("leftUpperArm");
    const nShR = h.getNormalizedBoneNode("rightUpperArm");
    let avatarLeft = new THREE.Vector3(1, 0, 0);
    if (nShL && nShR) {
      nShL.getWorldPosition(pShL);
      nShR.getWorldPosition(pShR);
      if (pShL.distanceToSquared(pShR) > 1e-5) {
        avatarLeft.subVectors(pShL, pShR).normalize();
      }
    }
    const avatarUp = new THREE.Vector3(0, 1, 0);
    const avatarFwd = new THREE.Vector3().crossVectors(avatarLeft, avatarUp).normalize();
    const avatarDown = avatarUp.clone().negate();

    for (const side of ["left", "right"]) {
      const upper = h.getNormalizedBoneNode(`${side}UpperArm`);
      const lower = h.getNormalizedBoneNode(`${side}LowerArm`);
      const hand = h.getNormalizedBoneNode(`${side}Hand`);
      const fingerRef =
        h.getNormalizedBoneNode(`${side}MiddleProximal`) ||
        h.getNormalizedBoneNode(`${side}IndexProximal`) ||
        null;
      if (!upper || !lower || !hand) continue;

      const pUp = new THREE.Vector3();
      const pLo = new THREE.Vector3();
      const pHa = new THREE.Vector3();
      const pFi = new THREE.Vector3();
      upper.getWorldPosition(pUp);
      lower.getWorldPosition(pLo);
      hand.getWorldPosition(pHa);

      const scaleY = Math.max(0.01, vrm.scene.parent?.scale?.y || 1.0);
      const L1 = Math.max(0.08, pUp.distanceTo(pLo) / scaleY);
      const L2 = Math.max(0.08, pLo.distanceTo(pHa) / scaleY);

      const upQ = new THREE.Quaternion();
      const loQ = new THREE.Quaternion();
      const haQ = new THREE.Quaternion();
      upper.getWorldQuaternion(upQ);
      lower.getWorldQuaternion(loQ);
      hand.getWorldQuaternion(haQ);

      const sideSign = pLo.x >= pUp.x ? 1 : -1;

      const uRestWorld = new THREE.Vector3().subVectors(pLo, pUp).normalize();
      const lRestWorld = new THREE.Vector3().subVectors(pHa, pLo).normalize();
      let hRestWorld;
      if (fingerRef) {
        fingerRef.getWorldPosition(pFi);
        hRestWorld = pFi.distanceToSquared(pHa) > 1e-6
          ? new THREE.Vector3().subVectors(pFi, pHa).normalize()
          : lRestWorld.clone();
      } else {
        hRestWorld = lRestWorld.clone();
      }

      const isAdapter = Boolean(vrm.isUniversalAdapter);
      const getAxisInNormSpace = (worldVec, boneNormWorldQuat) => {
        if (isAdapter) {
          return worldVec.clone().applyQuaternion(rootQuatInv).normalize();
        }
        return worldVec.clone().applyQuaternion(boneNormWorldQuat.clone().invert()).normalize();
      };

      this.sides[side] = {
        upper,
        lower,
        hand,
        L1,
        L2,
        sideSign,
        upperAxis: getAxisInNormSpace(uRestWorld, upQ),
        upperFwd: getAxisInNormSpace(avatarFwd, upQ),
        lowerAxis: getAxisInNormSpace(lRestWorld, loQ),
        lowerPalmDown: getAxisInNormSpace(avatarDown, loQ),
        handAxis: getAxisInNormSpace(hRestWorld, haQ),
        handPalmDown: getAxisInNormSpace(avatarDown, haQ),
      };
    }
  }

  resetBlending() {
    for (const s of ["left", "right"]) {
      this.blend[s].active = false;
      this.blend[s].weight = 0;
    }
  }

  /**
   * Resuelve una postura IK 3D para un brazo y mezcla suavemente hacia ella.
   * Todos los vectores de entrada están en coordenadas MUNDIALES actuales de la escena.
   */
  applyArmIK(vrm, side, targetWorld, poleWorld, fingerAimWorld = null, palmNormalWorld = null, targetWeight = 1.0, dt = 0.016, blendSpeed = 12, arcOutward = 0.05) {
    const info = this.sides[side];
    const h = vrm?.humanoid;
    if (!info || !h || !targetWorld) return false;

    const bState = this.blend[side];
    const chest = h.getNormalizedBoneNode("chest") || h.getNormalizedBoneNode("hips") || vrm.scene;
    const chestQ = new THREE.Quaternion();
    const chestPos = new THREE.Vector3();
    chest.updateMatrixWorld?.(true);
    chest.getWorldPosition(chestPos);
    chest.getWorldQuaternion(chestQ);
    const chestQInv = chestQ.clone().invert();
    const scaleY = Math.max(0.01, vrm.scene.parent?.scale?.y || 1.0);

    // Convertir target deseado a espacio local del pecho para hacer transición suave en arco sin atravesar torso
    const desiredChestLocal = targetWorld.clone().sub(chestPos).applyQuaternion(chestQInv).divideScalar(scaleY);

    if (!bState.active) {
      // Sembrar desde la posición actual de la muñeca para que nunca salte en el primer frame
      const curHandW = new THREE.Vector3();
      info.hand.getWorldPosition(curHandW);
      bState.curLocal.copy(curHandW.sub(chestPos).applyQuaternion(chestQInv).divideScalar(scaleY));
      if (fingerAimWorld) bState.curDir.copy(fingerAimWorld).normalize();
      if (palmNormalWorld) bState.curPalm.copy(palmNormalWorld).normalize();
      bState.active = true;
    }

    bState.weight = damp(bState.weight, clamp(targetWeight, 0, 1), blendSpeed, dt);
    if (bState.weight < 0.005) {
      bState.active = false;
      return false;
    }

    // Trayectoria suave hacia target; el arco se suma solo al vector temporal (sin acumular en curLocal)
    const distDelta = bState.curLocal.distanceTo(desiredChestLocal);
    bState.curLocal.x = damp(bState.curLocal.x, desiredChestLocal.x, blendSpeed, dt);
    bState.curLocal.y = damp(bState.curLocal.y, desiredChestLocal.y, blendSpeed, dt);
    bState.curLocal.z = damp(bState.curLocal.z, desiredChestLocal.z, blendSpeed, dt);

    const smoothedTargetW = bState.curLocal.clone().multiplyScalar(scaleY).applyQuaternion(chestQ).add(chestPos);
    if (distDelta > 0.12 && arcOutward > 0) {
      const arcBoost = Math.min(arcOutward, distDelta * 0.22) * scaleY;
      // Empujar el punto intermedio ligeramente hacia el hombro/frente en mundo, nunca de forma acumulativa
      const outDir = _v0.subVectors(smoothedTargetW, chestPos);
      outDir.y = 0;
      if (outDir.lengthSq() > 1e-5) {
        smoothedTargetW.addScaledVector(outDir.normalize(), arcBoost);
      }
    }

    // --- Solver 2-Huesos en Espacio Mundial ---
    const shPos = new THREE.Vector3();
    info.upper.getWorldPosition(shPos);

    const L1 = info.L1 * scaleY;
    const L2 = info.L2 * scaleY;
    const toTarget = new THREE.Vector3().subVectors(smoothedTargetW, shPos);
    const maxReach = (L1 + L2) * 0.992;
    const minReach = Math.abs(L1 - L2) + 0.018 * scaleY;
    const rawDist = toTarget.length();
    const d = clamp(rawDist, minReach, maxReach);
    const dHat = rawDist > 1e-5 ? toTarget.clone().divideScalar(rawDist) : new THREE.Vector3(0, -1, 0);

    const cosAlpha = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -0.995, 0.995);
    const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

    // Vector polar del codo perpendicular a dHat
    const poleDir = poleWorld ? new THREE.Vector3().subVectors(poleWorld, shPos) : new THREE.Vector3(info.sideSign * 0.5, -0.5, -0.5);
    poleDir.addScaledVector(dHat, -poleDir.dot(dHat));
    if (poleDir.lengthSq() < 1e-6) poleDir.set(info.sideSign, -0.6, -0.5).addScaledVector(dHat, -poleDir.dot(dHat));
    poleDir.normalize();

    const u1World = new THREE.Vector3()
      .addScaledVector(dHat, cosAlpha)
      .addScaledVector(poleDir, sinAlpha)
      .normalize();
    const elbowPosW = shPos.clone().addScaledVector(u1World, L1);
    const clampedTargetW = shPos.clone().addScaledVector(dHat, d);
    const u2World = new THREE.Vector3().subVectors(clampedTargetW, elbowPosW).normalize();

    // Dirección de referencia que mantiene la torsión del bíceps alineada al plano de flexión del codo:
    // en reposo normalizado, doblar el codo mueve la muñeca hacia forward (+Z = upperFwd)
    const bendFwdHintW = new THREE.Vector3().subVectors(u2World, u1World.clone().multiplyScalar(u2World.dot(u1World)));
    if (bendFwdHintW.lengthSq() < 1e-6) bendFwdHintW.set(0, 0, 1);
    bendFwdHintW.normalize();

    // Obtener rotación mundial del padre del brazo superior
    const isAdapter = Boolean(vrm.isUniversalAdapter);
    if (isAdapter) {
      // En UniversalHumanoidAdapter, el padre en espacio normalizado es vrm.scene * torso acumulado!
      // Como each VirtualNormalizedBone compone respecto a T-pose, la transformación mundial del padre normalizado es:
      // avatarRootWorldQuat * (torso accumulated normalized rot) = shoulderParentQ!
      const shBone = h.getNormalizedBoneNode(`${side}Shoulder`) || chest;
      const rootQuat = new THREE.Quaternion();
      vrm.scene.getWorldQuaternion(rootQuat);
      // Reconstruir rotación normalizada acumulada hasta shoulder
      const hipsN = h.getNormalizedBoneNode("hips");
      const spineN = h.getNormalizedBoneNode("spine");
      const chestN = h.getNormalizedBoneNode("chest");
      const shN = h.getNormalizedBoneNode(`${side}Shoulder`);
      _qParent.copy(rootQuat);
      for (const bn of [hipsN, spineN, chestN, shN]) {
        if (bn) _qParent.multiply(bn.quaternion);
      }
    } else {
      const parentObj = info.upper.parent;
      if (parentObj) parentObj.getWorldQuaternion(_qParent);
      else vrm.scene.getWorldQuaternion(_qParent);
    }
    _qParentInv.copy(_qParent).invert();

    const u1InParent = u1World.clone().applyQuaternion(_qParentInv).normalize();
    const bendHintInParent = bendFwdHintW.clone().applyQuaternion(_qParentInv).normalize();
    const targetUpperQ = quatAlignFrame(info.upperAxis, u1InParent, info.upperFwd, bendHintInParent, new THREE.Quaternion());

    // Calcular rotación del antebrazo en espacio de upperArm
    const upperWorldQ = _qParent.clone().multiply(targetUpperQ);
    const upperWorldQInv = upperWorldQ.clone().invert();
    const u2InUpper = u2World.clone().applyQuaternion(upperWorldQInv).normalize();

    let targetLowerQ;
    if (palmNormalWorld) {
      bState.curPalm.lerp(palmNormalWorld.clone().normalize(), 1 - Math.exp(-blendSpeed * dt)).normalize();
      const palmInUpper = bState.curPalm.clone().applyQuaternion(upperWorldQInv).normalize();
      targetLowerQ = quatAlignFrame(info.lowerAxis, u2InUpper, info.lowerPalmDown, palmInUpper, new THREE.Quaternion());
    } else {
      targetLowerQ = quatAlignFrame(info.lowerAxis, u2InUpper, null, null, new THREE.Quaternion());
    }

    // Orientar muñeca / palma
    let targetHandQ = null;
    if (fingerAimWorld) {
      bState.curDir.lerp(fingerAimWorld.clone().normalize(), 1 - Math.exp(-blendSpeed * dt)).normalize();
      const lowerWorldQ = upperWorldQ.clone().multiply(targetLowerQ);
      const lowerWorldQInv = lowerWorldQ.clone().invert();
      const aimInLower = bState.curDir.clone().applyQuaternion(lowerWorldQInv).normalize();
      const palmInLower = palmNormalWorld
        ? bState.curPalm.clone().applyQuaternion(lowerWorldQInv).normalize()
        : null;
      targetHandQ = quatAlignFrame(info.handAxis, aimInLower, palmInLower ? info.handPalmDown : null, palmInLower, new THREE.Quaternion());
    }

    // Mezclar suavemente desde la pose base/resorte con `bState.weight`
    const slerpBack = (node, tgtQ, w) => {
      if (!node || !tgtQ) return;
      _q2.setFromEuler(node.rotation);
      _q2.slerp(tgtQ, w);
      node.rotation.setFromQuaternion(_q2);
    };

    slerpBack(info.upper, targetUpperQ, bState.weight);
    slerpBack(info.lower, targetLowerQ, bState.weight);
    if (targetHandQ) slerpBack(info.hand, targetHandQ, bState.weight);

    return true;
  }
}
