import * as THREE from "three";
import { clamp, damp } from "./easing.js";

const _plane = new THREE.Plane();
const _ray = new THREE.Ray();
const _camDir = new THREE.Vector3();
const _hitPos = new THREE.Vector3();
const _anchorPos = new THREE.Vector3();
const _ndc = new THREE.Vector2();
const _torsoQuatInv = new THREE.Quaternion();
const _dirVec = new THREE.Vector3();
const _leftRefPos = new THREE.Vector3();
const _rightRefPos = new THREE.Vector3();

const LIMB_ZONE_TO_SIDE_TYPE = {
  hand_left: { side: "left", kind: "arm" },
  arm_left: { side: "left", kind: "arm" },
  hand_right: { side: "right", kind: "arm" },
  arm_right: { side: "right", kind: "arm" },
  foot_left: { side: "left", kind: "leg" },
  leg_left: { side: "left", kind: "leg" },
  foot_right: { side: "right", kind: "leg" },
  leg_right: { side: "right", kind: "leg" },
};

export function isDollLimbZone(zone) {
  return Boolean(LIMB_ZONE_TO_SIDE_TYPE[zone]);
}

/**
 * Controlador tipo Doll 3D para agarrar, mover y posar brazos, manos, piernas y pies
 * directamente con el ratón sobre los huesos humanoides del VRM usando sus signos calibrados.
 */
export class DollLimbController {
  constructor() {
    this.activeDrag = null; // { key, side, kind, zone, plane, startWorld, targetWorld, upperBone }
    this.overrides = new Map(); // key ("leftArm" | "rightArm" | "leftLeg" | "rightLeg") -> state
    this.keepPose = false;
  }

  setKeepPose(keep) {
    this.keepPose = Boolean(keep);
  }

  clearAll() {
    this.activeDrag = null;
    this.overrides.clear();
  }

  hasActivePoses() {
    return Boolean(this.activeDrag) || this.overrides.size > 0;
  }

  areBothLegsLifted() {
    const left = this.overrides.get("left_leg");
    const right = this.overrides.get("right_leg");
    if (!left || !right) return false;
    const isUp = (e) =>
      e.weight > 0.32 &&
      ((e.liftHeight || 0) > 0.12 || (e.thighRaise || 0) > 0.22 || (e.kneeFlex || 0) > 0.58);
    return isUp(left) && isUp(right);
  }

  clearLegs() {
    if (this.activeDrag?.kind === "leg") {
      this.activeDrag = null;
    }
    this.overrides.delete("left_leg");
    this.overrides.delete("right_leg");
  }

  startDrag(zone, hitWorldPoint, vrm, camera) {
    const info = LIMB_ZONE_TO_SIDE_TYPE[zone];
    if (!info || !vrm?.humanoid || !camera || !hitWorldPoint) return false;

    const anchorName =
      info.kind === "arm"
        ? (info.side === "left" ? "leftUpperArm" : "rightUpperArm")
        : (info.side === "left" ? "leftUpperLeg" : "rightUpperLeg");
    const anchorBone = vrm.humanoid.getNormalizedBoneNode(anchorName);
    if (!anchorBone) return false;

    camera.getWorldDirection(_camDir);
    // El plano paralelo a la cámara pasa por el punto exacto donde el usuario agarró la extremidad
    _plane.setFromNormalAndCoplanarPoint(_camDir.clone().negate(), hitWorldPoint);

    const key = `${info.side}_${info.kind}`;
    this.activeDrag = {
      key,
      zone,
      side: info.side,
      kind: info.kind,
      anchorBone,
      plane: _plane.clone(),
      startPoint: hitWorldPoint.clone(),
      currentPoint: hitWorldPoint.clone(),
    };
    return true;
  }

  updateDrag(ndcX, ndcY, camera, vrm, signs, scaleInfo = null) {
    if (!this.activeDrag || !camera || !vrm?.humanoid) return;

    _ndc.set(ndcX, ndcY);
    _ray.origin.setFromMatrixPosition(camera.matrixWorld);
    _ray.direction.set(_ndc.x, _ndc.y, 0.5).unproject(camera).sub(_ray.origin).normalize();

    if (_ray.intersectPlane(this.activeDrag.plane, _hitPos)) {
      this.activeDrag.currentPoint.copy(_hitPos);
    }

    const { key, side, kind, anchorBone, currentPoint } = this.activeDrag;
    anchorBone.getWorldPosition(_anchorPos);

    // Convertir el vector hacia la mano/pie deseado al espacio local del torso/cadera del avatar
    const refBone =
      vrm.humanoid.getNormalizedBoneNode(kind === "arm" ? "chest" : "hips") ||
      vrm.humanoid.getNormalizedBoneNode("hips") ||
      vrm.scene;
    refBone.getWorldQuaternion(_torsoQuatInv).invert();

    _dirVec.subVectors(currentPoint, _anchorPos);
    const dist = Math.max(0.05, _dirVec.length());
    _dirVec.normalize().applyQuaternion(_torsoQuatInv);

    // En VRM 0.0 tras VRMUtils.rotateVRM0, vrm.scene gira 180° en Y y refBone.local +X queda apuntando
    // al lado derecho en lugar del izquierdo (+Z hacia atrás). Detectarlo geométricamente y normalizar a +X=izq, +Z=frente.
    const lPair = vrm.humanoid.getNormalizedBoneNode(kind === "arm" ? "leftUpperArm" : "leftUpperLeg");
    const rPair = vrm.humanoid.getNormalizedBoneNode(kind === "arm" ? "rightUpperArm" : "rightUpperLeg");
    if (lPair && rPair) {
      lPair.getWorldPosition(_leftRefPos);
      rPair.getWorldPosition(_rightRefPos);
      _leftRefPos.sub(_rightRefPos).applyQuaternion(_torsoQuatInv);
      if (_leftRefPos.x < 0) {
        _dirVec.x = -_dirVec.x;
        _dirVec.z = -_dirVec.z;
      }
    }

    const {
      armDownSign: D = -1,
      armForwardSign: F = -1,
      armRaiseXSign: RX = -1,
      legForwardSign: LF = -1,
      kneeBendSign: KB = 1,
      ankleToeUpSign: FT = -1,
      legOutSign: LO = 1,
    } = signs || {};

    if (kind === "arm") {
      const sideSign = side === "left" ? 1 : -1;
      // Vector hacia fuera del lado del cuerpo (+X es izquierda en local torso, -X derecha)
      const outward = clamp(_dirVec.x * sideSign, -0.55, 1.0);
      const up = clamp(_dirVec.y, -1.0, 1.0);
      const forward = clamp(_dirVec.z, -0.65, 1.0);

      // Ángulo desde caída vertical (-Y = 0 rad, horizontal = PI/2, arriba = ~2.6 rad)
      const elevAngle = Math.atan2(Math.max(0.05, Math.hypot(outward, forward)), -up);
      // En VRM D*1.23 es brazo abajo; subir el brazo reduce el multiplicador o lo invierte
      const targetZNorm = clamp(1.32 - elevAngle * 0.92, -1.25, 1.38);
      const upperZ = sideSign * D * targetZNorm;

      // Rotación frontal / profundidad
      const upperX = RX * clamp(forward * 1.15 + Math.max(0, up) * 0.35, -0.55, 1.35);
      const upperY = sideSign * F * clamp(forward * 0.45 - outward * 0.25, -0.45, 0.75);

      const maxArmDist = Math.max(0.24, scaleInfo?.armLenWorld || 0.43);
      const minArmDist = maxArmDist * 0.30;
      const stretchRatio = clamp((dist - minArmDist) / Math.max(0.12, maxArmDist - minArmDist), 0, 1);
      const elbowBend = clamp((1.0 - stretchRatio) * 1.85 + Math.max(0, forward) * 0.45, 0.12, 2.15);

      this.overrides.set(key, {
        kind: "arm",
        side,
        upper: { x: upperX, y: upperY, z: upperZ },
        lower: { x: RX * 0.15, y: sideSign * F * elbowBend, z: 0 },
        end: { x: 0.08 * forward, y: sideSign * F * 0.12, z: sideSign * D * 0.08 },
        weight: 1.0,
        holdTimer: this.keepPose ? Infinity : 4.2,
      });
    } else {
      const sideSign = side === "left" ? 1 : -1;
      const outward = clamp(_dirVec.x * sideSign, -0.10, 0.85);
      const forward = clamp(_dirVec.z, -0.45, 0.95);
      const liftY = clamp(_dirVec.y + 0.88, 0.0, 1.25);

      const thighRaise = clamp(forward * 0.85 + Math.max(0, liftY) * 0.60, -0.45, 1.25);
      // Nunca cruzar la pierna hacia el lado opuesto (mínimo -0.06 rad hacia adentro, hasta 0.75 rad afuera)
      const thighOut = clamp(outward * 0.72, -0.06, 0.75);
      const maxLegDist = Math.max(0.32, scaleInfo?.legLenWorld || 0.86);
      const minLegDist = maxLegDist * 0.28;
      const stretchRatio = clamp((dist - minLegDist) / Math.max(0.18, maxLegDist - minLegDist), 0, 1);
      const kneeFlex = clamp((1.0 - stretchRatio) * 1.45 + Math.max(0, thighRaise) * 0.32, 0.06, 1.65);
      const liftHeight = Math.max(0, (currentPoint.y - this.activeDrag.startPoint.y) / Math.max(0.35, maxLegDist / 0.86));

      this.overrides.set(key, {
        kind: "leg",
        side,
        thighRaise,
        kneeFlex,
        liftHeight,
        upper: {
          x: LF * thighRaise,
          y: sideSign * -0.04,
          z: sideSign * LO * thighOut,
        },
        lower: { x: KB * kneeFlex, y: 0, z: 0 },
        end: { x: FT * (-thighRaise * 0.22 + kneeFlex * 0.16), y: 0, z: 0 },
        weight: 1.0,
        holdTimer: this.keepPose ? Infinity : 4.2,
      });
    }
  }

  endDrag() {
    if (!this.activeDrag) return;
    const { key } = this.activeDrag;
    const entry = this.overrides.get(key);
    if (entry) {
      entry.holdTimer = this.keepPose ? Infinity : 4.2;
    }
    this.activeDrag = null;
  }

  stepTimers(dt) {
    for (const [key, entry] of this.overrides.entries()) {
      const isDraggingThis = this.activeDrag?.key === key;
      if (isDraggingThis) {
        entry.weight = damp(entry.weight, 1.0, 18, dt);
        continue;
      }
      if (this.keepPose) {
        entry.weight = damp(entry.weight, 1.0, 10, dt);
        continue;
      }
      if (entry.holdTimer > 0) {
        entry.holdTimer = Math.max(0, entry.holdTimer - dt);
      } else {
        entry.weight = damp(entry.weight, 0.0, 3.2, dt);
        if (entry.weight < 0.015) {
          this.overrides.delete(key);
        }
      }
    }
  }

  /**
   * Mezcla suave sobre las rotaciones objetivo de los huesos antes del resorte SpringRot3.
   */
  applyToBoneTargets(boneTargets) {
    if (this.overrides.size === 0) return null;

    let gazeLead = null;
    for (const entry of this.overrides.values()) {
      const w = clamp(entry.weight, 0, 1);
      if (w <= 0.005) continue;

      const names =
        entry.kind === "arm"
          ? {
              upper: `${entry.side}UpperArm`,
              lower: `${entry.side}LowerArm`,
              end: `${entry.side}Hand`,
            }
          : {
              upper: `${entry.side}UpperLeg`,
              lower: `${entry.side}LowerLeg`,
              end: `${entry.side}Foot`,
            };

      const blendBone = (boneName, tgt) => {
        const cur = boneTargets[boneName];
        if (!cur) return;
        cur.x = cur.x + (tgt.x - cur.x) * w;
        cur.y = cur.y + (tgt.y - cur.y) * w;
        cur.z = cur.z + (tgt.z - cur.z) * w;
      };

      blendBone(names.upper, entry.upper);
      blendBone(names.lower, entry.lower);
      blendBone(names.end, entry.end);

      // Reacción orgánica de inclinación en torso/cabeza hacia el lado manipulado
      const sideDir = entry.side === "left" ? 1 : -1;
      if (boneTargets.spine) {
        boneTargets.spine.y += sideDir * 0.06 * w;
        boneTargets.spine.z -= sideDir * 0.03 * w;
      }
      if (boneTargets.head) {
        boneTargets.head.y += sideDir * 0.10 * w;
        boneTargets.head.x += (entry.kind === "leg" ? 0.12 : 0.03) * w;
      }
      gazeLead = { x: sideDir * 0.22 * w, y: entry.kind === "leg" ? -0.18 * w : 0.04 * w };
    }

    return gazeLead;
  }
}
