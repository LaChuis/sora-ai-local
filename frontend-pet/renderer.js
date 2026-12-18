import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from "@pixiv/three-vrm-animation";
import { VrmPoseAnimator } from "./vrm_animator.js";
import { AudioEnvelope } from "./anim/audio.js";
import { Avatar2DRenderer } from "./anim/avatar2d.js";
import { Live2DRenderer } from "./anim/live2d.js";
import { MorphExpressionController } from "./anim/morph_expressions.js";
import { loadPmxOrPmdModel } from "./anim/pmx_loader.js";
import { createUniversalVrmAdapter } from "./anim/rig_adapter.js";
import { isDollLimbZone } from "./anim/doll_ik.js";

const canvas = document.getElementById("petCanvas");
const canvas2d = document.getElementById("pet2dCanvas");
const canvasLive2d = document.getElementById("petLive2dCanvas");
const avatar2d = new Avatar2DRenderer(canvas2d);
const live2d = new Live2DRenderer(canvasLive2d);
const morphController = new MorphExpressionController();
const stage = document.getElementById("stage");
const stateBadge = document.getElementById("stateBadge");
const dialogBubble = document.getElementById("dialogBubble");
const dialogText = document.getElementById("dialogText");
const quickChatBar = document.getElementById("quickChatBar");
const quickTextInput = document.getElementById("quickTextInput");
const btnToggleChat = document.getElementById("btnToggleChat");
const btnSendText = document.getElementById("btnSendText");
const debugHud = document.getElementById("debugHud");
const debugContent = document.getElementById("debugContent");
let isDebugVisible = false;
let debugFrameCounter = 0;
let smoothedFps = 60;

let dialogFadeTimer = null;
let isChatBarActive = false;

function showDialog(text, durationMs = 8000) {
  if (!dialogBubble || !dialogText) return;
  showSora();
  dialogText.textContent = text;
  dialogBubble.classList.remove("hidden");
  if (dialogFadeTimer) clearTimeout(dialogFadeTimer);
  dialogFadeTimer = setTimeout(() => {
    dialogBubble.classList.add("hidden");
  }, durationMs);
}

// MODO SALA DESACTIVADO POR EL MOMENTO (RESERVADO A FUTURO)
// const petParams = new URLSearchParams(window.location.search);
// const PET_SORA_ID = petParams.get("soraId") || "";
// const IS_PRIMARY_PET = petParams.get("primary") !== "0";
// let PET_SORA_NAME = petParams.get("soraName") || "";

let WS_URL = "ws://127.0.0.1:8765";
const IDLE_HIDE_DELAY_MS = 6000;

let backendState = "idle";
let customBadgeText = "";
let wsConnected = false;
let activeWs = null;
let audioLevel = 0;
let smoothLevel = 0;
let ttsActive = false;
const audioEnvelope = new AudioEnvelope();
const userEnvelope = new AudioEnvelope({
  attack: 0.03,
  release: 0.1,
  onsetThreshold: 0.05,
  refractory: 0.15,
});
let pendingAudioOnset = false;
let userLevel = 0;
let lastUserAudioPacketAt = 0;
let lastAudioPacketAt = 0;
let isTestVoiceActive = false;
let isRendering = true;
let isHiddenInRest = false;
let idleHideTimer = null;

// Estados emocionales expresivos que NO deben ser pisados por los paquetes de volumen de voz ("hablando")
const EXPRESSIVE_EMOTION_STATES = new Set([
  "celebrando",
  "alegre",
  "timida",
  "apenada",
  "explicando",
  "senalar",
  "pensando",
  "pensando_arquitectura",
  "confundido",
  "confundida",
  "asentir",
  "negar",
  "tsundere",
  "puchero",
  "tehepero",
  "smug",
  "niyari",
  "deredere",
  "enamorada",
  "shock_anime",
  "nani",
  "nya_cat",
  "nya",
  "llorar",
  "berrinche",
  "dormida",
  "festejo_paz",
  "saludo",
  "bostezo",
  "estirarse",
]);

let style = {
  hairColor: "#2dd4bf",
  eyeColor: "#0d9488",
  accentColor: "#ec4899",
  scale: 1.0,
  offsetY: 0.0,
  zoom: 1.0,
  autoHide: false,
  cameraMode: "full",
  vrmPath: "",
};

// --- Escena Three.js con encuadre amplio de alta definición ---
const VIEW_WIDTH = 800;
const VIEW_HEIGHT = 760;

const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  premultipliedAlpha: false,
  powerPreference: "low-power",
  precision: "mediump",
});
renderer.setSize(VIEW_WIDTH, VIEW_HEIGHT, false);
// Limitamos el Pixel Ratio a 1.25 máx (en pantallas 2K/4K o escaladas, reduce más del 55% de pixeles renderizados sin pérdida visual)
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, VIEW_WIDTH / VIEW_HEIGHT, 0.1, 20);
camera.position.set(0, 1.32, 2.85);

function updateRendererSize() {
  const w = window.innerWidth || VIEW_WIDTH;
  const h = window.innerHeight || VIEW_HEIGHT;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", () => {
  updateRendererSize();
  updateCameraAndFraming();
});

// --- Iluminación Anime Pro de 3 Puntos ---
// 1. Key Light: Luz direccional principal cálida suave que resalta tonos de piel y facciones
const keyLight = new THREE.DirectionalLight(0xfff5e6, 1.1);
keyLight.position.set(1.5, 2.0, 2.5);
scene.add(keyLight);

// 2. Hemisphere Light: Relleno suave con tinte cielo/tierra (evita sombras duras o quemadas)
const hemiLight = new THREE.HemisphereLight(0xddeeff, 0x332244, 0.65);
hemiLight.position.set(0, 3.0, 0);
scene.add(hemiLight);

// 3. Rim Light (Contraluz Anime): SpotLight posterior cian apuntando a la espalda/nuca del modelo
const rimLight = new THREE.SpotLight(0x00e5ff, 1.8);
rimLight.position.set(0, 1.8, -1.8);
rimLight.target.position.set(0, 1.25, 0);
scene.add(rimLight);
scene.add(rimLight.target);

// --- Sombra de Contacto Flotante (Drop Shadow Radial) ---
function createContactShadowTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(0, 0, 0, 0.70)");
  gradient.addColorStop(0.35, "rgba(0, 0, 0, 0.35)");
  gradient.addColorStop(0.7, "rgba(0, 0, 0, 0.10)");
  gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(c);
  return texture;
}

const shadowGeo = new THREE.PlaneGeometry(0.9, 0.9);
const shadowMat = new THREE.MeshBasicMaterial({
  map: createContactShadowTexture(),
  transparent: true,
  opacity: 0.40,
  depthWrite: false,
});
const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
contactShadow.rotation.x = -Math.PI / 2;
contactShadow.position.set(0, 0.01, 0);
scene.add(contactShadow);

// --- Contenedor del avatar actual ---
const avatarRoot = new THREE.Group();
scene.add(avatarRoot);

// Cápsula invisible de Hitbox para Raycasting ultrarrápido (<0.02ms vs 30,000 polígonos del VRM)
const hitboxMesh = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.28, 1.10, 8, 16),
  new THREE.MeshBasicMaterial({ visible: false })
);
hitboxMesh.position.set(0, 0.95, 0);
avatarRoot.add(hitboxMesh);

let currentVrm = null;
let loadedVrmPath = "";
let avatarLoadSeq = 0;
let fallbackRig = null;
let genericBoneRig = null;
const vrmAnimator = new VrmPoseAnimator();

function clearAvatarRoot() {
  morphController.clear();
  genericBoneRig = null;
  if (currentVrm) {
    try { VRMUtils.deepDispose(currentVrm.scene); } catch {}
    currentVrm = null;
  }
  while (avatarRoot.children.length > 0) {
    avatarRoot.remove(avatarRoot.children[0]);
  }
  fallbackRig = null;
  avatarRoot.add(hitboxMesh); // Re-anclar la hitbox ligera
}

function buildFallback3DAvatar() {
  clearAvatarRoot();
  const group = new THREE.Group();
  group.position.set(0, 1.15, 0);

  const skinMat = new THREE.MeshStandardMaterial({ color: 0xffe4d4, roughness: 0.65 });
  const hairMat = new THREE.MeshStandardMaterial({ color: style.hairColor, roughness: 0.45 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: style.eyeColor, roughness: 0.25 });
  const accentMat = new THREE.MeshStandardMaterial({
    color: style.accentColor,
    emissive: style.accentColor,
    emissiveIntensity: 0.35,
  });
  const outfitMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.7 });

  // Torso superior
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.34, 24), shirtMat);
  torso.position.y = -0.26;
  group.add(torso);

  const tie = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.18, 8), hairMat);
  tie.rotation.x = Math.PI;
  tie.position.set(0, -0.22, 0.11);
  group.add(tie);

  const armPivotL = new THREE.Group();
  armPivotL.position.set(-0.15, -0.15, 0);
  const armMeshL = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.20, 6, 12), outfitMat);
  armMeshL.position.y = -0.11;
  armPivotL.add(armMeshL);
  group.add(armPivotL);

  const armPivotR = new THREE.Group();
  armPivotR.position.set(0.15, -0.15, 0);
  const armMeshR = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.20, 6, 12), outfitMat);
  armMeshR.position.y = -0.11;
  armPivotR.add(armMeshR);
  group.add(armPivotR);

  // Cabeza
  const headGroup = new THREE.Group();
  headGroup.position.y = 0.06;
  group.add(headGroup);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.165, 32, 32), skinMat);
  head.scale.set(1.0, 1.04, 0.94);
  headGroup.add(head);

  // Cabello superior y flequillo
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.175, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat
  );
  hairCap.position.set(0, 0.015, -0.01);
  headGroup.add(hairCap);

  // Coletas 3D estilo anime
  const tailGeo = new THREE.ConeGeometry(0.055, 0.44, 16);
  const tailL = new THREE.Mesh(tailGeo, hairMat);
  tailL.position.set(-0.21, -0.14, -0.03);
  tailL.rotation.set(0.08, 0, 0.25);
  headGroup.add(tailL);

  const tailR = new THREE.Mesh(tailGeo, hairMat);
  tailR.position.set(0.21, -0.14, -0.03);
  tailR.rotation.set(0.08, 0, -0.25);
  headGroup.add(tailR);

  // Audífonos + LED de estado
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.014, 12, 32, Math.PI), outfitMat);
  band.position.y = 0.02;
  headGroup.add(band);

  const cupL = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.028, 18), outfitMat);
  cupL.rotation.z = Math.PI / 2;
  cupL.position.set(-0.175, 0.0, 0);
  headGroup.add(cupL);

  const cupR = cupL.clone();
  cupR.position.x = 0.175;
  headGroup.add(cupR);

  const ledL = new THREE.Mesh(new THREE.RingGeometry(0.018, 0.026, 18), accentMat);
  ledL.rotation.y = -Math.PI / 2;
  ledL.position.set(-0.19, 0.0, 0);
  headGroup.add(ledL);

  const ledR = ledL.clone();
  ledR.rotation.y = Math.PI / 2;
  ledR.position.x = 0.19;
  headGroup.add(ledR);

  // Ojos 3D
  const eyeGeo = new THREE.SphereGeometry(0.024, 16, 16);
  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  eyeL.scale.set(0.85, 1.25, 0.5);
  eyeL.position.set(-0.058, -0.01, 0.142);
  headGroup.add(eyeL);

  const eyeR = eyeL.clone();
  eyeR.position.x = 0.058;
  headGroup.add(eyeR);

  // Boca 3D para Lip-Sync
  const mouth = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xe11d48 })
  );
  mouth.scale.set(1.2, 0.25, 0.4);
  mouth.position.set(0, -0.075, 0.145);
  headGroup.add(mouth);

  avatarRoot.add(group);
  fallbackRig = { group, headGroup, armPivotL, armPivotR, tailL, tailR, eyeL, eyeR, mouth, hairMat, eyeMat, accentMat };
  updateCameraAndFraming();
}

/**
 * Encuadre inteligente y dinámico de la cámara 3D:
 * Calcula el punto superior real de la cabeza/cabello y la envergadura horizontal (coletas, brazos),
 * garantizando un margen superior (headroom) y lateral para que jamás se corte el rostro, el cabello ni los brazos,
 * adaptándose a cualquier escala, desplazamiento vertical (offsetY) y zoom.
 */
function updateCameraAndFraming() {
  const scale = typeof style.scale === "number" ? style.scale : 1.0;
  const rawOffsetY = typeof style.offsetY === "number" ? style.offsetY : 0.0;
  const offsetY = THREE.MathUtils.clamp(rawOffsetY, -0.60, 0.60);
  const rawZoom = typeof style.zoom === "number" ? style.zoom : 1.0;
  const zoom = THREE.MathUtils.clamp(rawZoom, 0.65, 2.4);
  const cameraMode = style.cameraMode || "full"; // "full" (suelo), "medium" (busto), "portrait" (rostro)

  avatarRoot.scale.setScalar(scale);
  avatarRoot.updateMatrixWorld(true);
  vrmAnimator?.setRuntimeScale?.(scale);

  const aspect = camera.aspect || (VIEW_WIDTH / VIEW_HEIGHT);
  const vFovRad = THREE.MathUtils.degToRad(camera.fov);

  // Ajustar desplazamiento lateral permitido de la caminata según el modo de cámara y zoom
  let roamLimit = 0.14;
  if (cameraMode === "portrait" || zoom > 1.35) {
    roamLimit = 0.0;
  } else if (cameraMode === "medium") {
    roamLimit = 0.045;
  } else {
    roamLimit = Math.max(0.03, 0.14 / Math.max(1.0, zoom));
  }
  vrmAnimator?.setRoamBounds?.(roamLimit);

  if (currentVrm) {
    currentVrm.scene.updateMatrixWorld(true);

    const headNode = currentVrm.humanoid?.getNormalizedBoneNode("head") || currentVrm.humanoid?.getRawBoneNode("head");
    const hipsNode = currentVrm.humanoid?.getNormalizedBoneNode("hips") || currentVrm.humanoid?.getRawBoneNode("hips");
    const lFoot = currentVrm.humanoid?.getNormalizedBoneNode("leftFoot") || currentVrm.humanoid?.getRawBoneNode("leftFoot");
    const rFoot = currentVrm.humanoid?.getNormalizedBoneNode("rightFoot") || currentVrm.humanoid?.getRawBoneNode("rightFoot");

    // Medición robusta en espacio local del VRM (inmune a traslaciones de appearTimer o flexión)
    let localHeadY = 1.38;
    if (headNode) {
      const p = new THREE.Vector3();
      headNode.getWorldPosition(p);
      localHeadY = (p.y - avatarRoot.position.y) / (avatarRoot.scale.y || 1.0);
    }

    let localFeetY = 0.0;
    if (lFoot && rFoot) {
      const lp = new THREE.Vector3();
      const rp = new THREE.Vector3();
      lFoot.getWorldPosition(lp);
      rFoot.getWorldPosition(rp);
      const minAnkleY = Math.min(lp.y, rp.y);
      localFeetY = Math.max(0, (minAnkleY - avatarRoot.position.y) / (avatarRoot.scale.y || 1.0) - 0.10);
    }

    let localHipsY = 0.70;
    if (hipsNode) {
      const hp = new THREE.Vector3();
      hipsNode.getWorldPosition(hp);
      localHipsY = (hp.y - avatarRoot.position.y) / (avatarRoot.scale.y || 1.0);
    }

    const restHalfWidth = currentVrm.scene.userData.restHalfWidth || 0.46;

    // Coordenadas absolutas escaladas
    const headWorldY = localHeadY * scale;
    const headTop = (localHeadY + 0.24) * scale; // Coronilla y peinado superior
    const feetWorldY = localFeetY * scale;
    const hipsWorldY = localHipsY * scale;

    let targetBottom, targetTop, baseDist, centerY;

    if (cameraMode === "portrait") {
      // Modo Retrato / Primer Plano: Enfocado al rostro y hombros con margen lateral amplio
      targetBottom = headWorldY - 0.30 * scale;
      targetTop = headTop + 0.10 * scale;
      const neededHeight = targetTop - targetBottom;
      const neededWidth = Math.max(0.78 * scale, neededHeight * 0.95);
      const distH = (neededHeight / 2) / Math.tan(vFovRad / 2);
      const distW = (neededWidth / 2) / (Math.tan(vFovRad / 2) * aspect);
      baseDist = Math.max(distH, distW);
      const finalDist = baseDist / zoom;
      const halfH = finalDist * Math.tan(vFovRad / 2);
      centerY = targetBottom + halfH + offsetY;
      camera.position.set(0, centerY, finalDist);
      camera.lookAt(0, centerY, 0);
    } else if (cameraMode === "medium") {
      // Modo Plano Medio / Busto: Cintura hacia arriba sin recortar hombros ni coletas
      targetBottom = hipsWorldY - 0.14 * scale;
      targetTop = headTop + 0.10 * scale;
      const neededHeight = targetTop - targetBottom;
      const neededWidth = Math.max(1.06 * scale, restHalfWidth * 2.10 * scale, neededHeight * 0.85);
      const distH = (neededHeight / 2) / Math.tan(vFovRad / 2);
      const distW = (neededWidth / 2) / (Math.tan(vFovRad / 2) * aspect);
      baseDist = Math.max(distH, distW);
      const finalDist = baseDist / zoom;
      const halfH = finalDist * Math.tan(vFovRad / 2);
      centerY = targetBottom + halfH + offsetY;
      camera.position.set(0, centerY, finalDist);
      camera.lookAt(0, centerY, 0);
    } else {
      // Modo Cuerpo Completo (Default): Suelo apoyado exactamente en la barra de tareas
      // Calculamos ancho real del avatar + margen para coletas/brazos para evitar cortes contra los bordes
      const restTopY = currentVrm.scene?.userData?.restTopY;
      const topBoundY = Number.isFinite(restTopY) && restTopY > 0.45
        ? Math.max(localHeadY + 0.16, restTopY + 0.08)
        : (localHeadY + 0.38);
      const nominalHeight = Math.max(0.88, topBoundY - localFeetY);
      const nominalWidth = Math.max(0.72, restHalfWidth * 2.25, nominalHeight * 0.64);

      const distH = (nominalHeight / 2) / Math.tan(vFovRad / 2);
      const distW = (nominalWidth / 2) / (Math.tan(vFovRad / 2) * aspect);
      baseDist = Math.max(distH, distW);

      const finalDist = baseDist / zoom;
      const halfH = finalDist * Math.tan(vFovRad / 2);

      // Suelo fijado en los pies escalados (borde inferior de la ventana = barra de tareas)
      const floorLevel = feetWorldY - 0.02 * scale;
      const groundCenterY = floorLevel + halfH;
      const chestFocusY = hipsWorldY + 0.28 * scale;
      const zoomRatio = Math.max(0, zoom - 1.0);
      const zoomedCenterY = THREE.MathUtils.lerp(groundCenterY, chestFocusY, Math.min(1.0, zoomRatio * 0.75));
      centerY = (zoom > 1.0 ? zoomedCenterY : groundCenterY) + offsetY;

      camera.position.set(0, centerY, finalDist);
      camera.lookAt(0, centerY, 0);
    }

    if (vrmAnimator) {
      vrmAnimator.headWorldY = headWorldY;
    }
  } else {
    // Avatar 3D integrado
    const baseDist = (cameraMode === "portrait" ? 1.4 : cameraMode === "medium" ? 2.0 : 2.85) / zoom;
    const halfH = baseDist * Math.tan(vFovRad / 2);
    const floorLevel = -0.02 * scale;
    const centerY = (cameraMode === "full" ? (floorLevel + halfH) : (cameraMode === "portrait" ? 1.35 * scale : 1.20 * scale)) + offsetY;
    camera.position.set(0, centerY, baseDist);
    camera.lookAt(0, centerY, 0);

    if (vrmAnimator) {
      vrmAnimator.headWorldY = 1.25 * scale;
    }
  }
    }
  


// --- Sistema de Clips de Animación VRMA / GLB / FBX Mixamo (Retargeting Automático Estilo Fortnite) ---
const vrmAnimationLoader = new GLTFLoader();
vrmAnimationLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));
const fbxLoader = new FBXLoader();

let currentAnimationMixer = null;
let currentPlayingAction = null;
let currentPlayingClipName = "";
const vrmaClips = new Map();

// Diccionario de traducción universal: Huesos Mixamo -> VRM Humanoid
const MIXAMO_TO_VRM_MAP = {
  Hips: "hips",
  Spine: "spine",
  Spine1: "chest",
  Spine2: "upperChest",
  Neck: "neck",
  Head: "head",
  LeftShoulder: "leftShoulder",
  LeftArm: "leftUpperArm",
  LeftForeArm: "leftLowerArm",
  LeftHand: "leftHand",
  LeftHandThumb1: "leftThumbMetacarpal",
  LeftHandThumb2: "leftThumbProximal",
  LeftHandThumb3: "leftThumbDistal",
  LeftHandIndex1: "leftIndexProximal",
  LeftHandIndex2: "leftIndexIntermediate",
  LeftHandIndex3: "leftIndexDistal",
  LeftHandMiddle1: "leftMiddleProximal",
  LeftHandMiddle2: "leftMiddleIntermediate",
  LeftHandMiddle3: "leftMiddleDistal",
  LeftHandRing1: "leftRingProximal",
  LeftHandRing2: "leftRingIntermediate",
  LeftHandRing3: "leftRingDistal",
  LeftHandPinky1: "leftLittleProximal",
  LeftHandPinky2: "leftLittleIntermediate",
  LeftHandPinky3: "leftLittleDistal",
  RightShoulder: "rightShoulder",
  RightArm: "rightUpperArm",
  RightForeArm: "rightLowerArm",
  RightHand: "rightHand",
  RightHandThumb1: "rightThumbMetacarpal",
  RightHandThumb2: "rightThumbProximal",
  RightHandThumb3: "rightThumbDistal",
  RightHandIndex1: "rightIndexProximal",
  RightHandIndex2: "rightIndexIntermediate",
  RightHandIndex3: "rightIndexDistal",
  RightHandMiddle1: "rightMiddleProximal",
  RightHandMiddle2: "rightMiddleIntermediate",
  RightHandMiddle3: "rightMiddleDistal",
  RightHandRing1: "rightRingProximal",
  RightHandRing2: "rightRingIntermediate",
  RightHandRing3: "rightRingDistal",
  RightHandPinky1: "rightLittleProximal",
  RightHandPinky2: "rightLittleIntermediate",
  RightHandPinky3: "rightLittleDistal",
  LeftUpLeg: "leftUpperLeg",
  LeftLeg: "leftLowerLeg",
  LeftFoot: "leftFoot",
  LeftToeBase: "leftToes",
  RightUpLeg: "rightUpperLeg",
  RightLeg: "rightLowerLeg",
  RightFoot: "rightFoot",
  RightToeBase: "rightToes",
};

function cleanMixamoBoneName(name) {
  return (name || "")
    .replace(/^[^:|]*:/, "")
    .replace(/^mixamorig[:_]?/i, "")
    .replace(/^armature[:_]?/i, "");
}

function retargetMixamoClip(fbxAsset, vrm) {
  if (!fbxAsset || !vrm) return null;
  const fbxClip = fbxAsset.animations ? fbxAsset.animations[0] : fbxAsset;
  const fbxGroup = (fbxAsset.isGroup || fbxAsset.traverse) ? fbxAsset : null;
  if (!fbxClip) return null;

  const isVRM0 = (vrm.meta?.metaVersion === "0");
  const retargetedTracks = [];

  // Precomputar bind-pose local inversa y rotación mundial del padre para conjugar
  // los ejes locales propios de Mixamo (ej. UpLeg a 180° en Z, Arm a 90°) al espacio Y-up de VRM.
  const restQuatInverses = new Map();
  const parentWorldRests = new Map();
  if (fbxGroup) {
    fbxGroup.updateMatrixWorld(true);
    fbxGroup.traverse((obj) => {
      if (obj.isBone) {
        const cleanName = cleanMixamoBoneName(obj.name);
        if (!restQuatInverses.has(cleanName)) {
          restQuatInverses.set(cleanName, obj.quaternion.clone().invert());
          const pWorld = new THREE.Quaternion();
          if (obj.parent) obj.parent.getWorldQuaternion(pWorld);
          parentWorldRests.set(cleanName, pWorld);
        }
      }
    });
  }

  const vrmHipsY = vrm.humanoid?.normalizedRestPose?.hips?.position?.[1] ||
    vrm.scene?.userData?.restHipsPosition?.y ||
    vrm.humanoid?.getNormalizedBoneNode("hips")?.position.y ||
    0.70;

  let fbxFirstHipsY = 100.0;
  for (const track of fbxClip.tracks) {
    if (track.name.endsWith(".position") && /hips/i.test(track.name)) {
      fbxFirstHipsY = track.values[1] || 100.0;
      break;
    }
  }

  // Las coordenadas de posición de Mixamo siempre vienen en centímetros.
  const fbxHipsYMeters = Math.abs(fbxFirstHipsY) * 0.01;
  const motionHeightScale = fbxHipsYMeters > 0.35 ? (vrmHipsY / fbxHipsYMeters) : (vrmHipsY / 1.0);

  const q = new THREE.Quaternion();
  const pWorldInv = new THREE.Quaternion();

  for (const track of fbxClip.tracks) {
    const rawBone = cleanMixamoBoneName(track.name.split(".")[0]);
    let vrmBoneName = MIXAMO_TO_VRM_MAP[rawBone];
    if (!vrmBoneName) continue;

    let boneNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
    if (!boneNode && vrmBoneName === "upperChest") {
      vrmBoneName = "chest";
      boneNode = vrm.humanoid?.getNormalizedBoneNode("chest");
    }
    if (!boneNode) continue;

    const isAdapter = Boolean(vrm.isUniversalAdapter);
    const targetNode = isAdapter ? boneNode.realBone : boneNode;
    const prop = track.name.split(".").pop();
    if (prop === "quaternion") {
      const restInv = restQuatInverses.get(rawBone);
      const pWorld = parentWorldRests.get(rawBone);
      if (pWorld) pWorldInv.copy(pWorld).invert();
      const values = new Float32Array(track.values.length);
      const tmpConj = new THREE.Quaternion();

      for (let i = 0; i < track.values.length; i += 4) {
        q.set(track.values[i], track.values[i + 1], track.values[i + 2], track.values[i + 3]);
        if (restInv) {
          q.multiply(restInv);
        }
        if (pWorld) {
          q.premultiply(pWorld).multiply(pWorldInv);
        }
        if (isVRM0) {
          q.x = -q.x;
          q.z = -q.z;
        }
        if (isAdapter && boneNode.restWorldQuatInv && boneNode.restWorldQuat && boneNode.restQuat) {
          tmpConj.copy(boneNode.restWorldQuatInv).multiply(q).multiply(boneNode.restWorldQuat);
          q.copy(boneNode.restQuat).multiply(tmpConj);
        }
        values[i] = q.x;
        values[i + 1] = q.y;
        values[i + 2] = q.z;
        values[i + 3] = q.w;
      }

      retargetedTracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${targetNode.name}.quaternion`,
          track.times,
          values
        )
      );
    } else if (prop === "position" && vrmBoneName === "hips") {
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 3) {
        const x = track.values[i] * 0.01 * motionHeightScale;
        const y = track.values[i + 1] * 0.01 * motionHeightScale;
        const z = track.values[i + 2] * 0.01 * motionHeightScale;

        values[i] = isVRM0 ? -x : x;
        values[i + 1] = y;
        values[i + 2] = isVRM0 ? -z : z;
      }
      retargetedTracks.push(
        new THREE.VectorKeyframeTrack(
          `${boneNode.name}.position`,
          track.times,
          values,
          track.getInterpolation()
        )
      );
    }
  }

  return new THREE.AnimationClip(
    fbxClip.name || "Mixamo_Retargeted",
    fbxClip.duration,
    retargetedTracks
  );
}

function findClipKey(name) {
  if (!name) return null;
  const key = name.toLowerCase().trim();
  if (vrmaClips.has(key)) return key;

  // Aliases flexibles para animaciones y bailes
  const aliasMap = {
    breakdance: "breakdance uprock var 2",
    uprock: "breakdance uprock var 2",
    "breakdance uprock var 2": "breakdance uprock var 2",
    dynamic_pose: "female dynamic pose",
    pose_dinamica: "female dynamic pose",
    "female dynamic pose": "female dynamic pose",
    laying_pose: "female laying pose",
    pose_acostada: "female laying pose",
    "female laying pose": "female laying pose",
    acostada: "female laying pose",
    dormir: "female laying pose",
    loser: "loser",
    baile_loser: "loser",
  };
  if (aliasMap[key] && vrmaClips.has(aliasMap[key])) {
    return aliasMap[key];
  }

  for (const clipKey of vrmaClips.keys()) {
    if (clipKey.includes(key) || key.includes(clipKey)) {
      return clipKey;
    }
  }
  return null;
}

async function reloadAnimationsForModel(vrm) {
  if (!vrm) return;
  if (!window.petAPI?.listAnimations) return;

  const animList = await window.petAPI.listAnimations();
  if (!animList || animList.length === 0) {
    console.log("[VRMA/FBX] No hay animaciones en frontend-pet/animations/ (usando cinemática procedural por defecto).");
    return;
  }

  currentAnimationMixer = new THREE.AnimationMixer(vrm.scene);
  vrmaClips.clear();

  for (const item of animList) {
    try {
      const buffer = await window.petAPI.readAnimationFile(item.path);
      if (!buffer) continue;
      const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

      const isFbx = (item.ext === ".fbx" || item.path.toLowerCase().endsWith(".fbx"));

      if (isFbx) {
        // Carga y retargeting directo de archivo .fbx de Mixamo
        const fbxGroup = fbxLoader.parse(arrayBuffer, "");
        if (fbxGroup.animations && fbxGroup.animations.length > 0) {
          const clip = retargetMixamoClip(fbxGroup, vrm);
          if (clip) {
            clip.name = item.name;
            vrmaClips.set(item.name, clip);
            console.log(`[FBX Directo] Animación Mixamo "${item.name}.fbx" retargeteada a la skin con éxito.`);

            if (item.name === "idle" && backendState === "idle") {
              playVrmaAnimation("idle", true);
            }
          }
        }
      } else {
        // Carga estándar de archivo .vrma o .glb
        vrmAnimationLoader.parse(arrayBuffer, "", (gltf) => {
          const vrmAnimations = gltf.userData.vrmAnimations;
          let clip = null;
          if (vrmAnimations && vrmAnimations.length > 0) {
            clip = createVRMAnimationClip(vrmAnimations[0], vrm);
          } else if (gltf.animations && gltf.animations.length > 0) {
            clip = gltf.animations[0];
          }

          if (clip) {
            clip.name = item.name;
            vrmaClips.set(item.name, clip);
            console.log(`[VRMA] Animación "${item.name}" adaptada automáticamente al modelo.`);

            if (item.name === "idle" && backendState === "idle") {
              playVrmaAnimation("idle", true);
            }
          }
        });
      }
    } catch (err) {
      console.warn(`[VRMA/FBX] Error cargando animación ${item.name}:`, err);
    }
  }
}

function playVrmaAnimation(animName, loop = true, crossFadeDuration = 0.35) {
  if (!currentAnimationMixer) return false;
  const key = findClipKey(animName);
  if (!key) return false;
  const clip = vrmaClips.get(key);
  if (!clip) return false;

  const isStaticPose = clip.duration <= 0.1;
  const nextAction = currentAnimationMixer.clipAction(clip);

  if (isStaticPose) {
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = true;
  } else if (loop) {
    nextAction.setLoop(THREE.LoopRepeat);
    nextAction.clampWhenFinished = false;
  } else {
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = true;
  }

  if (currentPlayingAction && currentPlayingAction !== nextAction) {
    currentPlayingAction.crossFadeTo(nextAction, crossFadeDuration, true);
    nextAction.reset().play();
  } else if (!currentPlayingAction || !currentPlayingAction.isRunning()) {
    nextAction.reset().play();
  }

  currentPlayingAction = nextAction;
  currentPlayingClipName = key;
  if (vrmAnimator) {
    vrmAnimator.isAnimationClipPlaying = true;
  }
  return true;
}

function stopVrmaAnimation(crossFadeDuration = 0.3) {
  if (currentPlayingAction) {
    currentPlayingAction.fadeOut(crossFadeDuration);
    setTimeout(() => {
      if (currentPlayingAction && !currentPlayingAction.isRunning()) {
        currentPlayingAction.stop();
        currentPlayingAction = null;
        currentPlayingClipName = "";
        if (vrmAnimator) {
          vrmAnimator.isAnimationClipPlaying = false;
          if (currentVrm) vrmAnimator.syncSpringsFromPose(currentVrm);
        }
      }
    }, crossFadeDuration * 1000);
  } else if (vrmAnimator) {
    vrmAnimator.isAnimationClipPlaying = false;
  }
}

function syncAnimationWithState(state) {
  const matchedKey = findClipKey(state);
  if (matchedKey) {
    const shouldLoop = state === "idle" || state === "hablando" || !matchedKey.includes("pose");
    playVrmaAnimation(matchedKey, shouldLoop);
  } else if (state === "idle" && vrmaClips.has("idle")) {
    playVrmaAnimation("idle", true);
  } else if (currentPlayingAction && !matchedKey && state !== "idle") {
    stopVrmaAnimation(0.25);
  }
}

function isLive2dModelPath(filePath) {
  return Boolean(filePath && filePath.toLowerCase().endsWith(".model3.json"));
}

function isGeneric3dModelPath(filePath) {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".fbx") ||
    lower.endsWith(".glb") ||
    lower.endsWith(".gltf") ||
    lower.endsWith(".blend") ||
    lower.endsWith(".pmx") ||
    lower.endsWith(".pmd") ||
    lower.endsWith(".dae") ||
    lower.endsWith(".obj")
  );
}

function is2dAvatarPath(filePath) {
  if (!filePath || isLive2dModelPath(filePath) || isGeneric3dModelPath(filePath)) return false;
  const lower = filePath.toLowerCase();
  if (/\.(png|webp|gif|jpg|jpeg|json)$/i.test(lower)) return true;
  if (!lower.endsWith(".vrm")) return true;
  return false;
}

async function loadVrmFromPath(filePath) {
  const loadSeq = ++avatarLoadSeq;
  if (!filePath) {
    avatar2d.clear();
    live2d.clear();
    if (canvas2d) canvas2d.style.display = "none";
    if (canvasLive2d) canvasLive2d.style.display = "none";
    loadedVrmPath = "";
    buildFallback3DAvatar();
    showSora();
    return;
  }

  if (isLive2dModelPath(filePath)) {
    try {
      const desc = await window.petAPI?.loadLive2dModel?.(filePath);
      if (loadSeq !== avatarLoadSeq) return;
      const res = await live2d.loadModel(desc);
      if (loadSeq !== avatarLoadSeq || res?.cancelled) return;
      if (res?.ok) {
        avatar2d.clear();
        clearAvatarRoot();
        renderer.clear();
        if (canvas2d) canvas2d.style.display = "none";
        if (canvasLive2d) canvasLive2d.style.display = "block";
        loadedVrmPath = filePath;
        showSora();
        console.log(`[PET] Modelo Live2D cargado exitosamente: ${filePath.split(/[\\/]/).pop()}`);
        return;
      }
      if (res?.missingCore) {
        showDialog("Falta live2dcubismcore.min.js para modelos Live2D (.moc3). Instálalo desde el Panel de Control.", 6500);
      } else {
        showDialog(`No se pudo cargar Live2D: ${res?.error || "error desconocido"}`, 5000);
      }
    } catch (err) {
      if (loadSeq !== avatarLoadSeq) return;
      console.warn("No se pudo cargar modelo Live2D:", err);
    }
    if (loadSeq !== avatarLoadSeq) return;
    if (!avatarRoot && !avatar2d.active) buildFallback3DAvatar();
    showSora();
    return;
  }

  if (is2dAvatarPath(filePath)) {
    try {
      const desc = await window.petAPI?.load2dAvatar?.(filePath);
      if (loadSeq !== avatarLoadSeq) return;
      const ok = await avatar2d.loadFromDescriptor(desc);
      if (loadSeq !== avatarLoadSeq) return;
      if (ok) {
        live2d.clear();
        clearAvatarRoot();
        renderer.clear();
        if (canvasLive2d) canvasLive2d.style.display = "none";
        if (canvas2d) canvas2d.style.display = "block";
        loadedVrmPath = filePath;
        showSora();
        console.log(`[PET] Avatar 2D cargado exitosamente: ${filePath.split(/[\\/]/).pop()}`);
        return;
      }
    } catch (err) {
      if (loadSeq !== avatarLoadSeq) return;
      console.warn("No se pudo cargar como avatar 2D:", err);
    }
    if (loadSeq !== avatarLoadSeq) return;
    buildFallback3DAvatar();
    showSora();
    return;
  }

  avatar2d.clear();
  live2d.clear();
  if (canvas2d) canvas2d.style.display = "none";
  if (canvasLive2d) canvasLive2d.style.display = "none";

  if (isGeneric3dModelPath(filePath)) {
    try {
      const info = await window.petAPI?.load3dAssetInfo?.(filePath);
      if (!info?.url) throw new Error(info?.error || "No se pudo resolver el archivo 3D.");

      const manager = new THREE.LoadingManager();
      const texMap = info.textureMap || {};
      const texRelMap = info.textureRelMap || {};
      manager.setURLModifier((reqUrl) => {
        if (!reqUrl || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:") || reqUrl.startsWith("file:")) {
          return reqUrl;
        }
        const cleanRel = reqUrl.replace(/\\/g, "/").replace(/^\.\//, "").split("?")[0].toLowerCase();
        if (cleanRel && texRelMap[cleanRel]) return texRelMap[cleanRel];
        const cleanBase = cleanRel.split("/").pop();
        if (cleanBase && texMap[cleanBase]) return texMap[cleanBase];
        return reqUrl;
      });

      let root = null;
      const isMmd = info.ext === ".pmx" || info.ext === ".pmd";
      if (isMmd) {
        root = await loadPmxOrPmdModel(info.url, info);
      } else if (info.ext === ".fbx") {
        root = await new FBXLoader(manager).loadAsync(info.url);
      } else if (info.ext === ".dae") {
        const dae = await new ColladaLoader(manager).loadAsync(info.url);
        root = dae.scene;
      } else if (info.ext === ".obj") {
        const objLoader = new OBJLoader(manager);
        if (info.mtlUrl) {
          try {
            const mtl = await new MTLLoader(manager).loadAsync(info.mtlUrl);
            mtl.preload();
            objLoader.setMaterials(mtl);
          } catch {}
        }
        root = await objLoader.loadAsync(info.url);
      } else {
        const gltf = await new GLTFLoader(manager).loadAsync(info.url);
        root = gltf.scene;
      }
      if (loadSeq !== avatarLoadSeq) return;

      clearAvatarRoot();
      const matMap = info.materialMap || {};
      const texLoader = new THREE.TextureLoader(manager);
      const texCache = new Map();
      const getTex = (url) => {
        if (!url) return null;
        if (!texCache.has(url)) {
          const t = texLoader.load(url);
          t.colorSpace = THREE.SRGBColorSpace;
          texCache.set(url, t);
        }
        return texCache.get(url);
      };

      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const targetHeight = 1.55;
      const scaleFactor = size.y > 0.001 ? targetHeight / size.y : 1.0;
      root.scale.multiplyScalar(scaleFactor);
      root.position.set(-center.x * scaleFactor, -box.min.y * scaleFactor, -center.z * scaleFactor);

      const bonesFound = { hips: null, spine: null, chest: null, neck: null, head: null, armL: null, armR: null };
      root.traverse((obj) => {
        obj.frustumCulled = false;

        if (obj.isBone) {
          const bname = (obj.name || "").toLowerCase();
          if (/(left_?upper_?arm|upperarm_?l|leftarm|arm_?l|l_?upperarm|shoulder\.l|upper_arm\.l)/i.test(bname)) {
            if (!bonesFound.armL) bonesFound.armL = obj;
          } else if (/(right_?upper_?arm|upperarm_?r|rightarm|arm_?r|r_?upperarm|shoulder\.r|upper_arm\.r)/i.test(bname)) {
            if (!bonesFound.armR) bonesFound.armR = obj;
          } else if (!bonesFound.hips && /\bhips?\b|pelvis/i.test(bname)) {
            bonesFound.hips = obj;
          } else if (!bonesFound.spine && /\bspine\b/i.test(bname)) {
            bonesFound.spine = obj;
          } else if (!bonesFound.chest && /chest|upper_?chest|spine2/i.test(bname)) {
            bonesFound.chest = obj;
          } else if (!bonesFound.neck && /\bneck\b/i.test(bname)) {
            bonesFound.neck = obj;
          } else if (!bonesFound.head && /\bhead\b/i.test(bname)) {
            bonesFound.head = obj;
          }
        }

        if (!isMmd && obj.isMesh && obj.material) {
          const origMats = Array.isArray(obj.material) ? obj.material : [obj.material];
          const fixedMats = origMats.map((m) => {
            const key = (m.name || "").trim().toLowerCase();
            const unityMat = matMap[key];
            const map = (unityMat?.texUrl ? getTex(unityMat.texUrl) : null) || m.map || null;
            const col = unityMat?.color
              ? new THREE.Color(unityMat.color[0], unityMat.color[1], unityMat.color[2])
              : (map ? new THREE.Color(1, 1, 1) : (m.color ? m.color.clone() : new THREE.Color(0.85, 0.85, 0.85)));
            if (!map && col.r < 0.05 && col.g < 0.05 && col.b < 0.05) {
              col.setRGB(0.82, 0.82, 0.85);
            }
            return new THREE.MeshStandardMaterial({
              name: m.name,
              map,
              color: col,
              roughness: 0.88,
              metalness: 0.0,
              transparent: Boolean(m.transparent || map),
              alphaTest: map ? 0.15 : 0.0,
              side: THREE.DoubleSide,
            });
          });
          obj.material = Array.isArray(obj.material) ? fixedMats : fixedMats[0];
        }
      });

      const snapshotBaseRot = (bone) => (bone ? bone.rotation.clone() : null);
      genericBoneRig = {
        root,
        bones: bonesFound,
        baseRot: {
          hips: snapshotBaseRot(bonesFound.hips),
          spine: snapshotBaseRot(bonesFound.spine),
          chest: snapshotBaseRot(bonesFound.chest),
          neck: snapshotBaseRot(bonesFound.neck),
          head: snapshotBaseRot(bonesFound.head),
          armL: snapshotBaseRot(bonesFound.armL),
          armR: snapshotBaseRot(bonesFound.armR),
        },
      };

      avatarRoot.add(root);
      loadedVrmPath = filePath;
      const boundCount = morphController.bind(root);

      // Conectar al adaptador humanoide universal para heredar todas las poses, caminata, Doll IK y caída
      const adapter = createUniversalVrmAdapter(root);
      if (adapter) {
        currentVrm = adapter;
        genericBoneRig = null;
        try {
          root.updateMatrixWorld(true);
          const rawBox = new THREE.Box3().setFromObject(root);
          root.userData.restHalfWidth = THREE.MathUtils.clamp((rawBox.max.x - rawBox.min.x) * 0.42, 0.44, 0.68);
        } catch {
          root.userData.restHalfWidth = 0.48;
        }
        vrmAnimator.attachVrm(adapter, scene, camera, typeof style.scale === "number" ? style.scale : 1.0);
        vrmAnimator.setModelFacePresets?.(info.facePresets || []);
        vrmAnimator.triggerAppear();
        reloadAnimationsForModel(adapter);
        const detectedMorphCount = vrmAnimator.facialRigProfile?.allMorphs?.size ?? boundCount;
        const facialProfile = vrmAnimator.facialRigProfile?.archetype || "procedural";
        const facePresetCount = Array.isArray(info.facePresets) ? info.facePresets.length : 0;
        console.log(
          `[PET] Modelo ${info.ext.toUpperCase()} conectado al animador humanoide universal ` +
          `(${detectedMorphCount} blendshapes detectados; perfil ${facialProfile}; ` +
          `${facePresetCount} poses faciales nativas).`
        );
      } else {
        if (bonesFound.armL) {
          bonesFound.armL.rotation.z += 1.16;
          genericBoneRig.baseRot.armL = bonesFound.armL.rotation.clone();
        }
        if (bonesFound.armR) {
          bonesFound.armR.rotation.z -= 1.16;
          genericBoneRig.baseRot.armR = bonesFound.armR.rotation.clone();
        }
        console.log(`[PET] Modelo ${info.ext.toUpperCase()} cargado en modo básico (${boundCount} blendshapes faciales).`);
      }

      updateCameraAndFraming();
      showSora();
      return;
    } catch (err) {
      console.warn("Error cargando modelo FBX/GLB:", err);
      buildFallback3DAvatar();
      showSora();
      return;
    }
  }

  if (loadedVrmPath === filePath && currentVrm) {
    updateCameraAndFraming();
    showSora();
    return;
  }

  try {
    const bytes = await window.petAPI.readVrmFile(filePath);
    if (!bytes || (!bytes.byteLength && !bytes.length)) {
      console.warn("No se pudieron leer bytes del modelo:", filePath);
      buildFallback3DAvatar();
      showSora();
      return;
    }

    const loader = new GLTFLoader();
    // Restaura targetNames y sanea exportadores VRM 0.x antiguos (VRoid 0.12, UniVRM 0.44, Playbox)
    loader.register((parser) => ({
      name: "VRMTargetNamesRestorer",
      beforeRoot() {
        const meshes = parser.json?.meshes;
        if (Array.isArray(meshes)) {
          for (const m of meshes) {
            if (!m.extras) m.extras = {};
            if (!m.extras.targetNames && m.primitives?.[0]?.extras?.targetNames) {
              m.extras.targetNames = m.primitives[0].extras.targetNames;
            }
          }
        }
        const v0 = parser.json?.extensions?.VRM;
        if (v0) {
          if (!v0.specVersion) v0.specVersion = "0.0";
          const groups = v0.blendShapeMaster?.blendShapeGroups;
          if (Array.isArray(groups)) {
            const seenPresets = new Map();
            const deduped = [];
            for (const g of groups) {
              const pKey = String(g?.presetName || "").trim().toLowerCase();
              if (!pKey || pKey === "unknown") {
                deduped.push(g);
                continue;
              }
              if (!seenPresets.has(pKey)) {
                seenPresets.set(pKey, g);
                deduped.push(g);
              } else {
                const prev = seenPresets.get(pKey);
                const seenBinds = new Set((prev.binds || []).map((b) => `${b.mesh}:${b.index}`));
                for (const bd of (g.binds || [])) {
                  const bk = `${bd.mesh}:${bd.index}`;
                  if (!seenBinds.has(bk)) {
                    (prev.binds = prev.binds || []).push(bd);
                    seenBinds.add(bk);
                  }
                }
                const seenMats = new Set((prev.materialValues || []).map((mv) => `${mv.materialName}:${mv.propertyName}`));
                for (const mv of (g.materialValues || [])) {
                  const mk = `${mv.materialName}:${mv.propertyName}`;
                  if (!seenMats.has(mk)) {
                    (prev.materialValues = prev.materialValues || []).push(mv);
                    seenMats.add(mk);
                  }
                }
              }
            }
            v0.blendShapeMaster.blendShapeGroups = deduped;
          }
        }
        return null;
      },
    }));
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const buffer = bytes instanceof ArrayBuffer 
      ? bytes 
      : bytes.buffer 
      ? bytes.buffer.slice(bytes.byteOffset || 0, (bytes.byteOffset || 0) + (bytes.byteLength || bytes.length))
      : bytes;

    loader.parse(
      buffer,
      "",
      (gltf) => {
        try {
          clearAvatarRoot();
          const vrm = gltf.userData.vrm;
          if (!vrm) {
            console.warn("GLTF no contiene datos VRM válidos");
            buildFallback3DAvatar();
            showSora();
            return;
          }

          try { VRMUtils.removeUnnecessaryVertices?.(gltf.scene); } catch {}
          try { VRMUtils.combineSkeletons?.(gltf.scene); } catch {}
          let maxMorphCount = 0;
          vrm.scene.traverse((o) => {
            if (o.isMesh && o.geometry?.morphAttributes?.position) {
              maxMorphCount = Math.max(maxMorphCount, o.geometry.morphAttributes.position.length);
            }
          });
          if (maxMorphCount > 64 && typeof VRMUtils?.combineMorphs === "function") {
            try { VRMUtils.combineMorphs(vrm); } catch {}
          }

          if (vrm.scene && Array.isArray(gltf.parser?.json?.meshes)) {
            vrm.scene.userData.gltfMeshes = gltf.parser.json.meshes;
          }

          // Solo rotar si es VRM 0.x (VRM 1.0 ya viene orientado hacia +Z)
          const isVrm0 = gltf.parser?.json?.extensions?.VRM !== undefined || vrm.meta?.metaVersion === "0";
          if (isVrm0 && typeof VRMUtils?.rotateVRM0 === "function") {
            try { VRMUtils.rotateVRM0(vrm); } catch {}
          }

          const restHips = vrm.humanoid?.getNormalizedBoneNode("hips");
          vrm.scene.userData.restHipsPosition = restHips ? restHips.position.clone() : new THREE.Vector3(0, 0.70, 0);
          vrm.scene.traverse((obj) => {
            obj.frustumCulled = false;
            if (obj.isMesh && obj.material) {
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m.outlineWidthMultiply !== undefined) {
                  m.outlineWidthMultiply = 0.80; // Trazo de contorno fino y estilizado
                }
              }
            }
          });

          avatarRoot.add(vrm.scene);
          currentVrm = vrm;
          loadedVrmPath = filePath;
          try {
            vrm.scene.updateMatrixWorld(true);
            const rawBox = new THREE.Box3().setFromObject(vrm.scene);
            if (Number.isFinite(rawBox.min.y) && Math.abs(rawBox.min.y) > 0.02) {
              vrm.scene.position.y -= rawBox.min.y;
              vrm.scene.updateMatrixWorld(true);
            }
            const rawWidth = rawBox.max.x - rawBox.min.x;
            const rawHeight = rawBox.max.y - rawBox.min.y;
            // Excluimos el exceso de envergadura de brazos en T-pose (multiplicador 0.42), conservando ancho de coletas/faldas
            vrm.scene.userData.restHalfWidth = THREE.MathUtils.clamp(rawWidth * 0.42, 0.30, 0.68);
            if (Number.isFinite(rawHeight) && rawHeight > 0.45) {
              vrm.scene.userData.restTopY = rawHeight;
            }
          } catch {
            vrm.scene.userData.restHalfWidth = 0.48;
          }
          vrmAnimator.attachVrm(vrm, scene, camera, typeof style.scale === "number" ? style.scale : 1.0);
          vrmAnimator.triggerAppear();
          reloadAnimationsForModel(vrm);

          // Encuadre automático matemático según proporciones de este modelo específico
          updateCameraAndFraming();
          showSora();
          console.log(`[PET] Modelo VRM cargado exitosamente: ${filePath.split(/[\\/]/).pop()}`);
        } catch (parseErr) {
          console.error("Error inicializando escena VRM:", parseErr);
          buildFallback3DAvatar();
          showSora();
        }
      },
      (err) => {
        console.error("Error parseando archivo VRM:", err);
        buildFallback3DAvatar();
        showSora();
      }
    );
  } catch (err) {
    console.error("Fallo general al cargar VRM:", err);
    buildFallback3DAvatar();
    showSora();
  }
}

// --- Visibilidad automática en reposo ---
function showSora() {
  if (idleHideTimer) {
    clearTimeout(idleHideTimer);
    idleHideTimer = null;
  }
  const wakingUp = isHiddenInRest || stage.classList.contains("resting");
  if (isHiddenInRest) {
    isHiddenInRest = false;
    window.petAPI.setPetVisible(true);
  }
  stage.classList.remove("resting");
  stage.classList.add("visible");
  if (wakingUp) {
    vrmAnimator.triggerAppear();
  }
  if (!isRendering) {
    isRendering = true;
    clock.getDelta();
    requestAnimationFrame(animate);
  }
}

function scheduleHideInRest() {
  if (!style.autoHide) {
    showSora();
    return;
  }
  if (idleHideTimer) clearTimeout(idleHideTimer);
  idleHideTimer = setTimeout(() => {
    if (backendState !== "idle" || !style.autoHide) return;
    vrmAnimator.triggerDisappear();
    setTimeout(() => {
      if (backendState !== "idle" || !style.autoHide) return;
      stage.classList.remove("visible");
      stage.classList.add("resting");
    }, 320);
    setTimeout(() => {
      if (backendState === "idle" && style.autoHide) {
        isHiddenInRest = true;
        isRendering = false;
        window.petAPI.setPetVisible(false);
      }
    }, 740);
  }, IDLE_HIDE_DELAY_MS);
}

function updateStateUI() {
  const labels = {
    wake_detected: "Te escucho...",
    escuchando: "Escuchando...",
    pensando: "Pensando...",
    pensando_arquitectura: "Analizando arquitectura...",
    confundido: "¿Hmm...?",
    confundida: "¿Hmm...?",
    celebrando: "¡Genial!",
    alegre: "¡Con gusto!",
    timida: "Jeje...",
    apenada: "Disculpa...",
    explicando: "Explicando...",
    senalar: "Mira esto...",
    asentir: "¡De acuerdo!",
    negar: "No exactamente...",
    programando: "Programando...",
    navegando_web: "Navegando en web...",
    alerta_sistema: "Alerta del sistema",
    hablando: "Hablando...",
  };
  if (labels[backendState]) {
    stateBadge.textContent = customBadgeText || labels[backendState];
    stateBadge.classList.remove("hidden");
    showSora();
  } else {
    customBadgeText = "";
    stateBadge.classList.add("hidden");
    scheduleHideInRest();
  }
  syncAnimationWithState(backendState);
}

// --- WebSocket ---
function connectWebSocket() {
  const ws = new WebSocket(WS_URL);
  activeWs = ws;
  ws.addEventListener("open", () => {
    wsConnected = true;
  });
  ws.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(event.data);
      window.petAPI?.notifyWsEvent?.(data);

      const hasAudioLevel = typeof data.nivel === "number";
      if (typeof data.tts_active === "boolean") {
        ttsActive = data.tts_active;
        if (!ttsActive) audioLevel = 0;
      } else if (hasAudioLevel) {
        // Compatibilidad con paquetes de audio de versiones anteriores del backend.
        ttsActive = data.nivel > 0.01;
      }
      if (hasAudioLevel) {
        audioLevel = data.nivel;
        lastAudioPacketAt = performance.now();
        isTestVoiceActive = false;
        if (data.onset) pendingAudioOnset = true;
      }

      // Nivel de voz del usuario (paquete informativo que no cambia el estado)
      if (typeof data.nivel_usuario === "number") {
        userLevel = data.nivel_usuario;
        lastUserAudioPacketAt = performance.now();
      }

      if (data.estado === "idle" || data.estado === "escuchando") {
        audioLevel = 0;
        ttsActive = false;
      }

      if (data.estado === "companion_state" && typeof data.afecto === "number") {
        localStorage.setItem("sora_trust_level", data.afecto.toString());
      }

      if (data.estado === "chat_respuesta" && typeof data.texto === "string") {
        showDialog(data.texto, 8500);
      } else if (data.estado === "hablando" && typeof data.texto === "string" && data.texto) {
        showDialog(data.texto, 6500);
      }

      if (data.estado === "wake_detected") {
        showSora();
        if (avatar2d.active) {
          avatar2d.triggerTapReaction();
        } else if (live2d.active) {
          live2d.triggerTapReaction();
        } else {
          vrmAnimator?.triggerTapReaction?.();
          rimLight.intensity = 3.2;
          setTimeout(() => { rimLight.intensity = 1.8; }, 450);
        }
      }

      if (data.estado && data.estado !== "chat_respuesta") {
        // Si llega un paquete de nivel de voz ("hablando" sin texto) mientras el avatar
        // está en una postura emocional expresiva (ej. celebrando, timida, explicando),
        // preservamos la postura emocional en Capa 2 para que Capa 3 (voz + lip-sync)
        // se sume aditivamente sin aplastar la emoción.
        const isPureAudioLevelPacket =
          data.estado === "hablando" && hasAudioLevel && !data.texto;

        if (isPureAudioLevelPacket && EXPRESSIVE_EMOTION_STATES.has(backendState)) {
          showSora();
        } else if (data.estado !== backendState) {
          backendState = data.estado;
          customBadgeText =
            typeof data.texto === "string" && data.estado === "escuchando" ? data.texto : "";
          updateStateUI();
        } else if (typeof data.texto === "string" && data.estado === "escuchando") {
          customBadgeText = data.texto;
          updateStateUI();
        }
      }
    } catch {}
  });
  ws.addEventListener("close", () => {
    wsConnected = false;
    backendState = "idle";
    audioLevel = 0;
    ttsActive = false;
    if (activeWs === ws) activeWs = null;
    updateStateUI();
    setTimeout(connectWebSocket, 2000);
  });
  ws.addEventListener("error", () => ws.close());
}

let testAnimTimer = null;

function applyTestAnimation(animName) {
  showSora();
  if (testAnimTimer) {
    clearTimeout(testAnimTimer);
    testAnimTimer = null;
  }

  const resetAfter = (delayMs) => {
    testAnimTimer = setTimeout(() => {
      backendState = "idle";
      audioLevel = 0;
      isTestVoiceActive = false;
      customBadgeText = "";
      stopVrmaAnimation(0.35);
      updateStateUI();
    }, delayMs);
  };

  const matchedClipKey = findClipKey(animName);
  if (matchedClipKey) {
    const niceNames = {
      "breakdance uprock var 2": "Breakdance 🕺",
      "female dynamic pose": "Pose Dinámica 💃",
      "female laying pose": "Pose Acostada 🛌",
      loser: "Baile Loser 😜",
    };
    const isPose = matchedClipKey.includes("pose");
    if (live2d.active || avatar2d.active) {
      const vtuberClipStateMap = {
        "breakdance uprock var 2": "dance_breakdance",
        "female dynamic pose": "pose_dinamica",
        "female laying pose": "pose_acostada",
        loser: "baile_loser",
      };
      backendState = vtuberClipStateMap[matchedClipKey] || "celebrando";
    } else {
      playVrmaAnimation(matchedClipKey, !isPose, 0.35);
    }
    customBadgeText = niceNames[matchedClipKey] || `Animación: ${matchedClipKey}`;
    updateStateUI();
    resetAfter(isPose ? 5000 : 7500);
    return;
  }

  if (animName === "saludo") {
    if (live2d.active) live2d.triggerAppear();
    else vrmAnimator.triggerAppear();
    backendState = "saludo";
    customBadgeText = "¡Hola!";
    updateStateUI();
    resetAfter(2600);
  } else if (animName === "celebrando") {
    backendState = "celebrando";
    customBadgeText = "¡Hurra!";
    updateStateUI();
    resetAfter(3600);
  } else if (animName === "pensando") {
    backendState = "pensando";
    customBadgeText = "Analizando...";
    updateStateUI();
    resetAfter(3800);
  } else if (animName === "confundido") {
    backendState = "confundido";
    customBadgeText = "¿Eh?";
    updateStateUI();
    resetAfter(3500);
  } else if (animName === "timida") {
    backendState = "timida";
    customBadgeText = "Jeje...";
    updateStateUI();
    resetAfter(3600);
  } else if (animName === "explicando") {
    backendState = "explicando";
    customBadgeText = "Mira, te explico...";
    updateStateUI();
    resetAfter(3800);
  } else if (animName === "asentir") {
    backendState = "asentir";
    customBadgeText = "¡Exacto!";
    updateStateUI();
    resetAfter(2800);
  } else if (animName === "negar") {
    backendState = "negar";
    customBadgeText = "No, no...";
    updateStateUI();
    resetAfter(3000);
  } else if (animName === "hablando") {
    backendState = "hablando";
    audioLevel = 0.65;
    isTestVoiceActive = true;
    customBadgeText = "Gesto de voz";
    updateStateUI();
    resetAfter(3500);
  } else if (animName === "estirarse") {
    backendState = "estirarse";
    customBadgeText = "Estirándose... ✨";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "cosquillas") {
    backendState = "cosquillas";
    customBadgeText = "¡Cosquillas! (*≧▽≦)";
    updateStateUI();
    resetAfter(3500);
  } else if (animName === "falda_baja_confianza") {
    backendState = "skirt_rejected_angry";
    customBadgeText = "¡B-Baka! (╬ Ò﹏Ó)";
    updateStateUI();
    resetAfter(4000);
  } else if (animName === "falda_media_confianza") {
    backendState = "skirt_shy_allow";
    customBadgeText = "Vergüenza... (//ω//)";
    updateStateUI();
    resetAfter(3800);
  } else if (animName === "falda_alta_confianza") {
    backendState = "skirt_full_allow";
    customBadgeText = "Confío en ti (⁄ ⁄•⁄ω⁄•⁄ ⁄)";
    updateStateUI();
    resetAfter(3800);
  } else if (animName === "mareado") {
    if (live2d.active) live2d.triggerDizzy(4.0);
    if (vrmAnimator?.triggerDizzy) vrmAnimator.triggerDizzy(4.0);
    backendState = "mareado";
    customBadgeText = "¡Mareada! @~@";
    updateStateUI();
    resetAfter(4200);
  } else if (animName === "bostezo") {
    backendState = "idle_sleepy_nod";
    customBadgeText = "Uaaah... *bostezo*";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "festejo_paz") {
    backendState = live2d.active || avatar2d.active ? "festejo_paz" : "celebrando";
    if (vrmAnimator) {
      vrmAnimator.leftHandPose = "peace";
      vrmAnimator.rightHandPose = "peace";
    }
    customBadgeText = "¡Paz y Victoria! ✌️";
    updateStateUI();
    resetAfter(4000);
  } else if (animName === "puchero") {
    backendState = "puchero";
    customBadgeText = "¡Puchero! ( >ε<)";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "tsundere") {
    backendState = "tsundere";
    customBadgeText = "¡Hmph! ¡Baka! 😤";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "tehepero") {
    backendState = "tehepero";
    customBadgeText = "Tehepero! 😜✨";
    updateStateUI();
    resetAfter(4000);
  } else if (animName === "smug" || animName === "niyari") {
    backendState = "smug";
    customBadgeText = "Heh, soy la mejor 😏";
    updateStateUI();
    resetAfter(4200);
  } else if (animName === "deredere" || animName === "enamorada") {
    backendState = "deredere";
    customBadgeText = "¡Te quiero! 💖";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "shock_anime" || animName === "nani") {
    backendState = "shock_anime";
    customBadgeText = "¡¿N-NANI?! 😱";
    updateStateUI();
    resetAfter(3800);
  } else if (animName === "nya_cat" || animName === "nya") {
    backendState = "nya_cat";
    customBadgeText = "Nyaaa~ :3 🐱";
    updateStateUI();
    resetAfter(4200);
  } else if (animName === "llorar" || animName === "berrinche") {
    backendState = "llorar";
    customBadgeText = "¡Uwaaah! 😭💔";
    updateStateUI();
    resetAfter(4500);
  } else if (animName === "dormida") {
    backendState = "dormida";
    customBadgeText = "Zzz... 💤";
    updateStateUI();
    resetAfter(5000);
  }
}

async function playBirthGreeting({ visualState = "saludo", texto = "", audioBase64 = "" } = {}) {
  showSora();
  backendState = visualState || "saludo";
  if (texto) showDialog(texto, 7500);
  updateStateUI();

  const finishSpeak = () => {
    audioLevel = 0;
    ttsActive = false;
    backendState = "idle";
    updateStateUI();
  };

  if (audioBase64) {
    try {
      const bin = atob(audioBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      const source = ctx.createBufferSource();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.buffer = buffer;
      source.connect(analyser);
      analyser.connect(ctx.destination);

      ttsActive = true;
      const dataArr = new Uint8Array(analyser.frequencyBinCount);
      let rafId = 0;
      const pump = () => {
        analyser.getByteTimeDomainData(dataArr);
        let sum = 0;
        for (let i = 0; i < dataArr.length; i++) {
          const v = (dataArr[i] - 128) / 128;
          sum += v * v;
        }
        audioLevel = Math.min(1, Math.sqrt(sum / dataArr.length) * 4.5);
        lastAudioPacketAt = performance.now();
        rafId = requestAnimationFrame(pump);
      };
      source.onended = () => {
        cancelAnimationFrame(rafId);
        ctx.close().catch(() => {});
        finishSpeak();
      };
      pump();
      source.start(0);
      return;
    } catch (err) {
      console.warn("No se pudo reproducir audio base64:", err);
    }
  }
  setTimeout(finishSpeak, 2400);
}

window.petAPI.onWsCommand((payload) => {
  if (payload?.accion === "test_animacion") {
    applyTestAnimation(payload.animacion);
    return;
  }
  if (payload?.accion === "sora_birth_greeting") {
    playBirthGreeting(payload);
    return;
  }
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify(payload));
  }
});

function applyPetThemeTokens(tokens) {
  const root = document.documentElement;
  if (!tokens) {
    root.style.removeProperty("--pet-surface");
    root.style.removeProperty("--pet-border");
    root.style.removeProperty("--pet-text");
    root.style.removeProperty("--pet-muted");
    root.style.removeProperty("--pet-accent");
    root.style.removeProperty("--pet-radius");
    return;
  }
  if (tokens.color_surface) root.style.setProperty("--pet-surface", tokens.color_surface);
  if (tokens.color_text) root.style.setProperty("--pet-text", tokens.color_text);
  if (tokens.color_text_muted) root.style.setProperty("--pet-muted", tokens.color_text_muted);
  if (tokens.color_accent || tokens.color_primary) {
    root.style.setProperty("--pet-accent", tokens.color_accent || tokens.color_primary);
  }
  if (typeof tokens.border_radius_px === "number") {
    root.style.setProperty("--pet-radius", `${tokens.border_radius_px}px`);
  }
}

window.petAPI.onStyleUpdate((nextStyle) => {
  if (nextStyle.themeTokens !== undefined) {
    applyPetThemeTokens(nextStyle.themeTokens);
  }
  if (nextStyle.toggleDebugHud !== undefined) {
    isDebugVisible = Boolean(nextStyle.toggleDebugHud);
    if (debugHud) debugHud.classList.toggle("hidden", !isDebugVisible);
  }
  if (nextStyle.triggerWalk) {
    if (vrmAnimator && vrmAnimator.triggerManualWalk) {
      vrmAnimator.triggerManualWalk();
    }
  }
  if (nextStyle.keepDollPose !== undefined) {
    vrmAnimator?.setKeepDollPose?.(Boolean(nextStyle.keepDollPose));
  }
  if (nextStyle.clearDollPose) {
    vrmAnimator?.clearDollPose?.();
  }
  const vrmPathChanged = nextStyle.vrmPath !== undefined && nextStyle.vrmPath !== style.vrmPath;
  style = { ...style, ...nextStyle };
  if (vrmPathChanged) {
    if (style.vrmPath) {
      loadVrmFromPath(style.vrmPath);
    } else {
      loadVrmFromPath("");
    }
  } else {
    updateCameraAndFraming();
    if (fallbackRig) {
      fallbackRig.hairMat.color.set(style.hairColor);
      fallbackRig.eyeMat.color.set(style.eyeColor);
      fallbackRig.accentMat.color.set(style.accentColor);
      fallbackRig.accentMat.emissive.set(style.accentColor);
    }
  }
  updateStateUI();
});

window.petAPI?.onPetLanded?.((data) => {
  const impact = (data && typeof data.impact === "number") ? data.impact : 1.0;
  if (avatar2d.active) {
    avatar2d.triggerDropLanding(impact);
  } else if (live2d.active) {
    live2d.triggerDropLanding(impact);
  } else if (vrmAnimator?.triggerDropLanding) {
    vrmAnimator.triggerDropLanding(impact);
  }
});

// --- Detección de Avatar, Hitboxes Espaciales y Click-Through ultrarrápido (<0.2ms) ---
const raycaster = new THREE.Raycaster();
const mouseVec = new THREE.Vector2();

function getInteractiveHitboxes() {
  if (currentVrm && vrmAnimator.hitboxes && vrmAnimator.hitboxes.length > 0) {
    return vrmAnimator.hitboxes;
  }
  return [hitboxMesh];
}

function checkAvatarIntersections(clientX, clientY) {
  if (avatar2d.active) {
    return avatar2d.hitTest(clientX, clientY)
      ? [{ object: { userData: { type: avatar2d.getZoneAt?.(clientX, clientY) || "body" } }, point: null }]
      : [];
  }
  if (live2d.active) {
    return live2d.hitTest(clientX, clientY)
      ? [{ object: { userData: { type: live2d.getZoneAt?.(clientX, clientY) || "body" } }, point: null }]
      : [];
  }
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return [];
  mouseVec.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  mouseVec.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouseVec, camera);
  const targets = getInteractiveHitboxes();
  return raycaster.intersectObjects(targets, false);
}

// Raycasting con estrangulamiento temporal (throttled a ~30Hz) para no saturar CPU en movimientos de ratón
let lastRaycastTime = 0;
let cachedRaycastHits = [];

function checkAvatarIntersectionsThrottled(clientX, clientY) {
  const now = performance.now();
  if (now - lastRaycastTime > 32) {
    lastRaycastTime = now;
    cachedRaycastHits = checkAvatarIntersections(clientX, clientY);
  }
  return cachedRaycastHits;
}

// Mecánica de Caricias (Headpats): detección de vaivén horizontal sobre la cabeza
let lastHeadpatX = 0;
let headpatDirectionChanges = [];
let lastHeadpatTriggerTime = 0;

function checkHeadpatGesture(screenX, hits) {
  const headHit = hits.find((h) => h.object?.userData?.type === "head");
  if (!headHit) {
    headpatDirectionChanges = [];
    lastHeadpatX = screenX;
    return false;
  }

  const dx = screenX - lastHeadpatX;
  lastHeadpatX = screenX;
  const now = performance.now();

  headpatDirectionChanges = headpatDirectionChanges.filter((item) => now - item.time < 1000);

  if (Math.abs(dx) > 1.8) {
    const currentSign = Math.sign(dx);
    const lastItem = headpatDirectionChanges[headpatDirectionChanges.length - 1];
    if (!lastItem || lastItem.sign !== currentSign) {
      headpatDirectionChanges.push({ time: now, sign: currentSign });
      if (headpatDirectionChanges.length >= 3) {
        if (now - lastHeadpatTriggerTime > 1500) {
          lastHeadpatTriggerTime = now;
          headpatDirectionChanges = [];
          return true;
        }
      }
    }
  }
  return false;
}

// Mecánica de arrastre físico (Ventana / Extremidades Doll / Ropa y Pelo) y Rotación 3D
let isPointerDown = false;
let isDraggingAvatar = false;
let isDraggingLimb = false;
let isDraggingCloth = false;
let clothDragZone = "";
let clothDragStartWorldY = 0;
const clothDragPlane = new THREE.Plane();
const clothDragRay = new THREE.Ray();
const clothCamDir = new THREE.Vector3();
const clothWorldPt = new THREE.Vector3();
let lastZoneDialogAt = 0;
let isRotatingAvatar = false;
let rotateStartX = 0;
let dragStartX = 0;
let dragStartY = 0;
let lastScreenX = 0;
let lastScreenY = 0;
let dragVelX = 0;
let dragVelY = 0;
let lastDragTime = 0;

canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const delta = -Math.sign(e.deltaY) * 0.06;
  const curZoom = typeof style.zoom === "number" ? style.zoom : 1.0;
  const nextZoom = THREE.MathUtils.clamp(curZoom + delta, 0.65, 2.4);
  style.zoom = nextZoom;
  updateCameraAndFraming();
  if (window.petAPI?.updateStyle) {
    window.petAPI.updateStyle({ zoom: nextZoom });
  }
}, { passive: false });

canvas.addEventListener("dblclick", (e) => {
  if (e.button === 2 || e.altKey) {
    if (vrmAnimator) vrmAnimator.userRotationY = 0;
  } else if (e.button === 0 && vrmAnimator?.doll?.hasActivePoses?.()) {
    vrmAnimator.clearDollPose();
    showDialog("Pose Doll restablecida", 1600);
  }
});

canvas.addEventListener("pointerdown", (e) => {
  if (isChatBarActive) return;

  const hits = checkAvatarIntersections(e.clientX, e.clientY);
  if (hits.length === 0) return;

  // Clic derecho (o Alt + Clic izquierdo): Girar Avatar 360 grados
  if (e.button === 2 || (e.button === 0 && e.altKey)) {
    isRotatingAvatar = true;
    rotateStartX = e.clientX;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    canvas.classList.add("grabbing");
    window.petAPI.setIgnoreMouse(false);
    return;
  }

  if (e.button !== 0) return;

  // Interacción anatómica proporcional para Live2D y Avatares 2D
  if ((live2d.active || avatar2d.active) && !e.ctrlKey) {
    const active2D = live2d.active ? live2d : avatar2d;
    const z2d = active2D.getZoneAt?.(e.clientX, e.clientY);
    if (z2d === "skirt") {
      clothDragZone = "skirt";
      clothDragStartWorldY = e.clientY;
      isDraggingCloth = true;
      try { canvas.setPointerCapture(e.pointerId); } catch {}
      canvas.classList.add("grabbing");
      window.petAPI.setIgnoreMouse(false);
      return;
    } else if (z2d === "belly") {
      const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
      const reac = trustLevel < 30 ? "belly_defend" : "belly_tickles";
      active2D.triggerZoneReaction?.(reac, 1.5);
      const now = performance.now();
      if (now - lastZoneDialogAt > 2500) {
        lastZoneDialogAt = now;
        showDialog(
          reac === "belly_defend" ? "¡Oye! ¡No me toques la pancita! ( >д<)" : "¡Kyahaha! ¡Cosquillas no! (*≧▽≦)",
          2400
        );
      }
    } else if (z2d === "head") {
      active2D.triggerTapReaction?.();
    }
  }

  const primaryHit = hits[0];
  const zone = primaryHit?.object?.userData?.type || "body";
  const allowDollDrag = currentVrm && !e.ctrlKey;

  // 1. Arrastre tipo Doll sobre brazos, manos, piernas o pies
  if (allowDollDrag && isDollLimbZone(zone) && primaryHit.point) {
    if (vrmAnimator.startLimbDrag(zone, primaryHit.point, camera)) {
      isDraggingLimb = true;
      dragStartX = e.screenX;
      dragStartY = e.screenY;
      try { canvas.setPointerCapture(e.pointerId); } catch {}
      canvas.classList.add("grabbing");
      window.petAPI.setIgnoreMouse(false);
      return;
    }
  }

  // 2. Arrastre físico directo sobre ropa (falda/cintas) o cabello largo/coletas
  if (allowDollDrag && (zone === "skirt" || zone === "hair" || zone === "cloth") && primaryHit.point) {
    camera.getWorldDirection(clothCamDir);
    clothDragPlane.setFromNormalAndCoplanarPoint(clothCamDir.clone().negate(), primaryHit.point);
    clothDragZone = zone;
    clothDragStartWorldY = primaryHit.point.y;
    isDraggingCloth = true;
    dragStartX = e.screenX;
    dragStartY = e.screenY;
    const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
    vrmAnimator.startClothDrag?.(zone, primaryHit.point);
    vrmAnimator.updateCursorPhysics(primaryHit.point, zone, trustLevel, false, true);
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    canvas.classList.add("grabbing");
    window.petAPI.setIgnoreMouse(false);
    return;
  }

  // 3. Arrastre del torso/cabeza (o Ctrl+Clic desde cualquier parte): mover ventana en escritorio
  isPointerDown = true;
  isDraggingAvatar = false;
  dragStartX = e.screenX;
  dragStartY = e.screenY;
  lastScreenX = e.screenX;
  lastScreenY = e.screenY;
  dragVelX = 0;
  dragVelY = 0;
  lastDragTime = performance.now();

  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {}

  canvas.classList.add("grabbing");
  window.petAPI.setIgnoreMouse(false);
});

canvas.addEventListener("pointermove", (e) => {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;

  if (isRotatingAvatar) {
    const dx = e.clientX - rotateStartX;
    rotateStartX = e.clientX;
    if (vrmAnimator) {
      vrmAnimator.userRotationY = (vrmAnimator.userRotationY || 0) + dx * 0.015;
    }
    return;
  }

  if (isDraggingLimb) {
    if (rect.width > 0 && rect.height > 0) {
      const ndcX = (mx / rect.width) * 2 - 1;
      const ndcY = -(my / rect.height) * 2 + 1;
      vrmAnimator.updateLimbDrag(ndcX, ndcY, camera);
      vrmAnimator.setPointerLook(((mx / rect.width) - 0.5) * 2, ((my / rect.height) - 0.5) * 2, true);
    }
    return;
  }

  if (isDraggingCloth) {
    if ((live2d.active || avatar2d.active) && !currentVrm) {
      const active2D = live2d.active ? live2d : avatar2d;
      const liftedPx = clothDragStartWorldY - e.clientY;
      if (liftedPx > 14 || (e.movementY || 0) < -2.0) {
        const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
        const reaction =
          trustLevel < 40 ? "skirt_rejected_angry" : trustLevel < 75 ? "skirt_shy_allow" : "skirt_full_allow";
        active2D.triggerZoneReaction?.(reaction, 1.8);
        const now = performance.now();
        if (now - lastZoneDialogAt > 3000) {
          lastZoneDialogAt = now;
          if (reaction === "skirt_rejected_angry") {
            showDialog("¡¡B-Baka!! ¿¡Qué estás intentando hacer!? (╬ Ò﹏Ó)", 3000);
          } else if (reaction === "skirt_shy_allow") {
            showDialog("E-Espera... Da vergüenza... (//ω//)", 2600);
          }
        }
      }
      return;
    }
    if (rect.width > 0 && rect.height > 0) {
      mouseVec.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
      clothDragRay.origin.setFromMatrixPosition(camera.matrixWorld);
      clothDragRay.direction.set(mouseVec.x, mouseVec.y, 0.5).unproject(camera).sub(clothDragRay.origin).normalize();
      if (clothDragRay.intersectPlane(clothDragPlane, clothWorldPt)) {
        const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
        const ws = vrmAnimator?.physicsSystem?.worldScale || (style.scale || 1.0);
        const liftedEnough = (clothWorldPt.y - clothDragStartWorldY) > 0.022 * ws;
        const isDraggingUp = (e.movementY || 0) < -1.5 || liftedEnough;
        vrmAnimator.setPointerLook(((mx / rect.width) - 0.5) * 2, ((my / rect.height) - 0.5) * 2, true);
        const pRes = vrmAnimator.updateCursorPhysics(clothWorldPt, clothDragZone, trustLevel, isDraggingUp, true);
        const now = performance.now();
        if (pRes?.reaction && now - lastZoneDialogAt > 3000) {
          if (pRes.reaction === "skirt_rejected_angry") {
            lastZoneDialogAt = now;
            showDialog("¡¡B-Baka!! ¿¡Qué estás intentando hacer!? (╬ Ò﹏Ó)", 3000);
          } else if (pRes.reaction === "skirt_shy_allow") {
            lastZoneDialogAt = now;
            showDialog("E-Espera... Da vergüenza... (//ω//)", 2600);
          } else if (pRes.reaction === "hair_pull") {
            lastZoneDialogAt = now;
            showDialog("¡Jeje, cuidado con mis coletas! (*^▽^*)", 2200);
          }
        }
      }
    }
    return;
  }

  if (isPointerDown) {
    const dist = Math.hypot(e.screenX - dragStartX, e.screenY - dragStartY);
    if (dist > 3 || isDraggingAvatar) {
      isDraggingAvatar = true;
      const dx = e.screenX - lastScreenX;
      const dy = e.screenY - lastScreenY;
      lastScreenX = e.screenX;
      lastScreenY = e.screenY;

      const now = performance.now();
      const dt = Math.max((now - lastDragTime) / 1000, 0.005);
      lastDragTime = now;

      // Inercia física suavizada del arrastre
      const instVx = dx / dt;
      const instVy = dy / dt;
      dragVelX = dragVelX + (instVx - dragVelX) * 0.45;
      dragVelY = dragVelY + (instVy - dragVelY) * 0.45;

      // Desplazamiento real de la ventana de escritorio en Electron
      window.petAPI.movePetWindow(dx, dy);

      // Inyección de fuerza e inercia reactiva en el avatar 3D
      vrmAnimator.setDragInertia(true, dragVelX, dragVelY);
    }
    return;
  }

  if (isChatBarActive) {
    window.petAPI.setIgnoreMouse(false);
    return;
  }

  const hits = checkAvatarIntersectionsThrottled(e.clientX, e.clientY);
  const hit = hits.length > 0;

  // Detección de Caricias (Headpats) sobre la cabeza sin hacer clic
  if (checkHeadpatGesture(e.screenX, hits)) {
    if (live2d.active) {
      live2d.triggerHeadpat?.();
    } else if (avatar2d.active) {
      avatar2d.triggerZoneReaction?.("deredere", 1.8);
    } else {
      vrmAnimator.triggerHeadpat();
    }
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      activeWs.send(JSON.stringify({ accion: "afecto_evento", tipo: "headpat", puntos: 2 }));
    }
    showDialog("¡Jeje, qué lindo! (*^▽^*)", 2500);
  }

  // Detección de interacción física multi-zona con el cursor (colisor vivo de pelo/ropa al pasar el ratón)
  if (hits.length > 0 && vrmAnimator?.updateCursorPhysics) {
    const primaryHit = hits[0];
    const zone = primaryHit.object?.userData?.type || "body";
    const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
    // Solo el arrastre explícito (isDraggingCloth) activa reacciones de ropa; el hover pasivo solo mueve el colisor
    const pRes = vrmAnimator.updateCursorPhysics(primaryHit.point, zone, trustLevel, false, false);
    const now = performance.now();
    if (pRes && pRes.reaction && now - lastZoneDialogAt > 3200) {
      if (pRes.reaction === "belly_defend") {
        lastZoneDialogAt = now;
        showDialog("¡Oye! ¡No me toques la pancita! ( >д<)", 2500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "belly", reaccion: "belly_defend", confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "cosquillas" || pRes.reaction === "belly_tickles") {
        lastZoneDialogAt = now;
        showDialog("¡Kyahaha! ¡Cosquillas no! (*≧▽≦)", 2500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "belly", reaccion: "cosquillas", puntos: 1, confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_rejected_angry") {
        lastZoneDialogAt = now;
        showDialog("¡¡B-Baka!! ¿¡Qué estás intentando hacer!? (╬ Ò﹏Ó)", 3500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_rejected_angry", puntos: -5, confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_shy_allow") {
        lastZoneDialogAt = now;
        showDialog("E-Espera... Da vergüenza... (//ω//)", 3000);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_shy_allow", confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_full_allow") {
        lastZoneDialogAt = now;
        showDialog("Jeje... travieso, solo porque confío en ti... (⁄ ⁄•⁄ω⁄•⁄ ⁄)", 3000);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_full_allow", confianza_actual: trustLevel }));
        }
      }
    }
  } else if (vrmAnimator?.updateCursorPhysics) {
    vrmAnimator.updateCursorPhysics(null, null);
  }

  const lookX = ((mx / rect.width) - 0.5) * 2;
  const lookY = ((my / rect.height) - 0.5) * 2;
  if (avatar2d.active) {
    avatar2d.setPointerLook(lookX, lookY, hit);
  } else if (live2d.active) {
    live2d.setPointerClient(e.clientX, e.clientY, true, true);
  } else {
    vrmAnimator.setPointerLook(lookX, lookY, hit);
  }

  if (hit) {
    canvas.classList.add("hover-avatar");
    window.petAPI.setIgnoreMouse(false);
  } else {
    canvas.classList.remove("hover-avatar");
    window.petAPI.setIgnoreMouse(true);
  }
});

const endPointerInteraction = (e) => {
  if (isRotatingAvatar) {
    isRotatingAvatar = false;
    canvas.classList.remove("grabbing");
  }

  if (isDraggingLimb) {
    isDraggingLimb = false;
    vrmAnimator.endLimbDrag();
    canvas.classList.remove("grabbing");
    const totalDist = Math.hypot((e.screenX || 0) - dragStartX, (e.screenY || 0) - dragStartY);
    if (totalDist < 5) {
      vrmAnimator.triggerTapReaction();
    }
    try { canvas.releasePointerCapture(e.pointerId); } catch {}
    return;
  }

  if (isDraggingCloth) {
    isDraggingCloth = false;
    clothDragZone = "";
    vrmAnimator.endClothDrag?.();
    vrmAnimator.updateCursorPhysics(null, null);
    canvas.classList.remove("grabbing");
    try { canvas.releasePointerCapture(e.pointerId); } catch {}
    return;
  }

  if (!isPointerDown) return;

  const totalDist = Math.hypot(e.screenX - dragStartX, e.screenY - dragStartY);
  if (isDraggingAvatar) {
    isDraggingAvatar = false;
    const maxSpeed = Math.hypot(dragVelX, dragVelY);
    vrmAnimator.setDragInertia(false, 0, 0);
    // Soltar en física: si fue levantada, cae por gravedad hacia la barra de tareas
    window.petAPI?.releasePetWindow?.();
    if (avatar2d.active) {
      avatar2d.triggerDropLanding();
    } else if (live2d.active) {
      live2d.triggerDropLanding();
    } else if (vrmAnimator?.triggerDropLanding) {
      vrmAnimator.triggerDropLanding();
    }

    // Si el arrastre fue excesivamente brusco, se marea y reduce afecto (-2)
    if (maxSpeed > 1700) {
      if (vrmAnimator?.triggerDizzy) {
        vrmAnimator.triggerDizzy(3.5);
      }
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify({ accion: "afecto_evento", tipo: "arrastre_brusco", puntos: -2 }));
      }
      showDialog("¡Oye! No me muevas tan brusco, me mareo... (｡•́︿•̀｡)", 3500);
    }
  } else if (totalDist < 5) {
    // Reacción alegre al hacer un clic limpio sobre el avatar
    if (avatar2d.active) {
      avatar2d.triggerTapReaction();
    } else if (live2d.active) {
      live2d.triggerTapReaction();
    } else {
      vrmAnimator.triggerTapReaction();
    }
  }

  isPointerDown = false;
  canvas.classList.remove("grabbing");
  try {
    canvas.releasePointerCapture(e.pointerId);
  } catch {}

  const hits = checkAvatarIntersections(e.clientX, e.clientY);
  if (hits.length > 0) {
    canvas.classList.add("hover-avatar");
    window.petAPI.setIgnoreMouse(false);
  } else {
    canvas.classList.remove("hover-avatar");
    if (!isChatBarActive) {
      window.petAPI.setIgnoreMouse(true);
    }
  }
};

canvas.addEventListener("pointerup", endPointerInteraction);
canvas.addEventListener("pointercancel", endPointerInteraction);

canvas.addEventListener("pointerleave", () => {
  if (isPointerDown || isChatBarActive) return;
  if (!live2d.active) {
    vrmAnimator.setPointerLook(0, 0, false);
  }
  canvas.classList.remove("hover-avatar");
  window.petAPI.setIgnoreMouse(true);
});

// Seguimiento continuo del cursor en toda la pantalla (incluso sobre fondo transparente)
window.petAPI?.onCursorScreenPos?.((data) => {
  if (!data || isDraggingAvatar || isDraggingLimb) return;
  const clientX = data.cursorX - data.winX;
  const clientY = data.cursorY - data.winY;
  const rect = canvas.getBoundingClientRect();
  const rw = rect.width > 0 ? rect.width : (data.winW || 800);
  const rh = rect.height > 0 ? rect.height : (data.winH || 760);
  const lookX = THREE.MathUtils.clamp(((clientX / rw) - 0.5) * 2, -1.35, 1.35);
  const lookY = THREE.MathUtils.clamp(((clientY / rh) - 0.5) * 2, -1.35, 1.35);
  if (live2d.active) {
    live2d.setPointerClient(clientX, clientY, true, true);
  } else if (avatar2d.active) {
    avatar2d.setPointerLook(lookX, lookY, true);
  } else if (vrmAnimator && !isRotatingAvatar) {
    vrmAnimator.setPointerLook(lookX, lookY, true);
  }
});

function expandChatBar(expand = true) {
  if (!quickChatBar || !quickTextInput) return;
  isChatBarActive = expand;
  if (expand) {
    showSora();
    quickChatBar.classList.add("expanded");
    quickChatBar.classList.remove("collapsed");
    quickTextInput.focus();
    window.petAPI.setIgnoreMouse(false);
  } else {
    quickChatBar.classList.remove("expanded");
    quickChatBar.classList.add("collapsed");
    quickTextInput.blur();
    window.petAPI.setIgnoreMouse(true);
  }
}

btnToggleChat?.addEventListener("click", (e) => {
  e.stopPropagation();
  const isExp = quickChatBar.classList.contains("expanded");
  expandChatBar(!isExp);
});

quickChatBar?.addEventListener("mouseenter", () => {
  isChatBarActive = true;
  window.petAPI.setIgnoreMouse(false);
});

quickChatBar?.addEventListener("mouseleave", () => {
  if (document.activeElement !== quickTextInput) {
    isChatBarActive = false;
    expandChatBar(false);
  }
});

function sendQuickText() {
  const val = quickTextInput.value.trim();
  if (!val) return;
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify({ accion: "enviar_texto", texto: val }));
  }
  window.petAPI?.notifyWsEvent?.({ estado: "chat_usuario", texto: val });
  quickTextInput.value = "";
  expandChatBar(false);
  showSora();
}

btnSendText?.addEventListener("click", (e) => {
  e.stopPropagation();
  sendQuickText();
});

quickTextInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendQuickText();
  } else if (e.key === "Escape") {
    expandChatBar(false);
  }
});

dialogBubble?.addEventListener("mouseenter", () => {
  window.petAPI.setIgnoreMouse(false);
});

dialogBubble?.addEventListener("mouseleave", () => {
  if (!isChatBarActive) {
    window.petAPI.setIgnoreMouse(true);
  }
});
canvas.addEventListener("dblclick", () => window.petAPI.openControlPanel());

window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
  if (e.key === "d" || e.key === "D") {
    isDebugVisible = !isDebugVisible;
    if (debugHud) {
      debugHud.classList.toggle("hidden", !isDebugVisible);
    }
  }
});

// --- Loop 3D Adaptativo de Bajo Consumo (FPS Dinámicos) ---
const clock = new THREE.Clock();
let elapsed = 0;
let lastFrameTime = 0;

function animate(currentTime = 0) {
  if (!isRendering) return;
  requestAnimationFrame(animate);

  // Determinar si el avatar está en actividad interactiva (60 FPS) o reposo suave (30 FPS)
  const isHighActivity =
    isPointerDown ||
    isDraggingAvatar ||
    audioLevel > 0.01 ||
    ttsActive ||
    backendState === "hablando" ||
    EXPRESSIVE_EMOTION_STATES.has(backendState) ||
    vrmAnimator?.appearTimer > 0 ||
    vrmAnimator?.tapTimer > 0 ||
    vrmAnimator?.isDizzy ||
    (live2d.active && (live2d.appearTimer > 0 || live2d.headpatTimer > 0 || live2d.dizzyTimer > 0 || live2d.zoneReactionTimer > 0 || live2d.pointerIdleTimer < 0.8));

  const targetFps = isHighActivity ? 60 : 30;
  const frameIntervalMs = 1000 / targetFps;

  if (currentTime > 0) {
    const elapsedSinceLast = currentTime - lastFrameTime;
    if (elapsedSinceLast < frameIntervalMs - 1.5) {
      return; // Ahorro masivo de GPU/CPU en pantallas de 60Hz a 144Hz
    }
    lastFrameTime = currentTime - (elapsedSinceLast % frameIntervalMs);
  } else {
    lastFrameTime = performance.now();
  }

  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  // Moduladores de iluminación dinámica del motor Chrono-Festive
  if (vrmAnimator?.chronoManager) {
    const lMods = vrmAnimator.chronoManager.getLightingModifiers();
    if (lMods && keyLight) {
      keyLight.intensity = 1.1 * (lMods.intensityMult || 1.0);
      if (lMods.rimHex !== undefined && rimLight) {
        rimLight.color.setHex(lMods.rimHex);
      }
    }
  }

  // Modulación dinámica de la sombra de contacto según desplazamiento 3D de pelvis (contrapposto)
  const curHipsX = vrmAnimator?.hipsXSpring?.val || 0;
  const curHipsY = vrmAnimator?.hipsYSpring?.val || 0;
  const curHipsZ = vrmAnimator?.hipsZSpring?.val || 0;
  const currentY = Math.max(0, avatarRoot.position.y + curHipsY);
  const shadowOpacity = Math.max(0.06, 0.40 - currentY * 1.6);
  const shadowScale = Math.max(0.60, 1.0 - currentY * 0.9);
  contactShadow.material.opacity = shadowOpacity;
  contactShadow.scale.set(shadowScale, shadowScale, shadowScale);
  contactShadow.position.x = avatarRoot.position.x + curHipsX * 0.75;
  contactShadow.position.z = avatarRoot.position.z + curHipsZ * 0.75;

  // Decaimiento automático si dejan de llegar paquetes de volumen de voz (>240ms)
  if (!isTestVoiceActive && audioLevel > 0 && performance.now() - lastAudioPacketAt > 240) {
    audioLevel = Math.max(0, audioLevel - dt * 4.5);
  }
  if (ttsActive && performance.now() - lastAudioPacketAt > 500) {
    ttsActive = false;
    audioLevel = 0;
  }

  // Suavizado de nivel de voz permitiendo que Capa 3 (voz + lip-sync) funcione sobre cualquier emoción activa
  const targetLevel =
    audioLevel > 0.01
      ? audioLevel
      : ttsActive
      ? 0.18 + Math.abs(Math.sin(elapsed * 11.5)) * 0.34
      : 0;

  // Envolvente real de audio (ataque rapido / liberacion lenta) + deteccion
  // de onsets: los acentos prosodicos alimentan el lip-sync y el gesto.
  smoothLevel = audioEnvelope.push(targetLevel, dt, pendingAudioOnset);
  pendingAudioOnset = false;

  // Decaimiento de la voz del usuario si dejan de llegar paquetes (>180ms)
  if (userLevel > 0 && performance.now() - lastUserAudioPacketAt > 180) {
    userLevel = Math.max(0, userLevel - dt * 5.0);
  }

  // Envolvente de la voz del usuario: sus picos se usan para el cabeceo de
  // escucha (el avatar asiente al ritmo de lo que dice el usuario).
  const userEnv = userEnvelope.push(userLevel, dt);
  if (userLevel <= 0.01) userLevel = 0;

  const audioFrame = {
    env: audioEnvelope.env,
    peak: audioEnvelope.peak,
    onset: audioEnvelope.onset,
    user: userEnv,
    userOnset: userEnvelope.onset,
  };

  if (avatar2d.active) {
    avatar2d.render(dt, backendState, smoothLevel, audioFrame, style, isDraggingAvatar);
    return;
  }

  if (live2d.active) {
    live2d.render(dt, backendState, smoothLevel, audioFrame, style);
    return;
  }

  const isBlink = elapsed % 4.2 > 4.08;

  if (currentAnimationMixer) {
    currentAnimationMixer.update(dt);
  }

  if (vrmAnimator) {
    const wasClipPlaying = vrmAnimator.isAnimationClipPlaying;
    const isClipPlaying = Boolean(
      currentPlayingAction &&
      currentPlayingAction.isRunning() &&
      currentPlayingAction.getEffectiveWeight() > 0.05
    );
    vrmAnimator.isAnimationClipPlaying = isClipPlaying;
    if (wasClipPlaying && !isClipPlaying && currentVrm) {
      vrmAnimator.syncSpringsFromPose(currentVrm);
    }
  }

  if (currentVrm) {
    vrmAnimator.update(currentVrm, avatarRoot, backendState, dt, elapsed, smoothLevel, audioFrame);
  } else if (genericBoneRig) {
    // Vida orgánica para modelos FBX / GLB genéricos (ej. .unitypackage con BlendShapes)
    const { bones, baseRot } = genericBoneRig;
    const breath = Math.sin(elapsed * 1.65);
    const sway = Math.sin(elapsed * 0.72);
    const rms = audioFrame?.rms || 0;
    const speakLift = (backendState === "speaking" || rms > 0.035) ? Math.min(0.14, rms * 0.45) : 0;

    if (bones.spine && baseRot.spine) {
      bones.spine.rotation.x = baseRot.spine.x + breath * 0.024;
      bones.spine.rotation.z = baseRot.spine.z + sway * 0.018;
    }
    if (bones.chest && baseRot.chest) {
      bones.chest.rotation.x = baseRot.chest.x + breath * 0.022;
    }
    if (bones.head && baseRot.head) {
      const lookYaw = vrmAnimator?.pointerLook?.active ? vrmAnimator.pointerLook.x * 0.18 : Math.sin(elapsed * 0.55) * 0.05;
      const lookPitch = vrmAnimator?.pointerLook?.active ? vrmAnimator.pointerLook.y * 0.10 : breath * -0.015;
      bones.head.rotation.y += (baseRot.head.y + lookYaw - bones.head.rotation.y) * Math.min(1, dt * 6);
      bones.head.rotation.x += (baseRot.head.x + lookPitch - bones.head.rotation.x) * Math.min(1, dt * 6);
    }
    if (bones.armL && baseRot.armL) {
      bones.armL.rotation.z = baseRot.armL.z + breath * 0.022 - speakLift;
    }
    if (bones.armR && baseRot.armR) {
      bones.armR.rotation.z = baseRot.armR.z - breath * 0.022 + speakLift;
    }
  } else if (fallbackRig) {
    vrmAnimator.update(null, avatarRoot, backendState, dt, elapsed, smoothLevel, audioFrame);

    fallbackRig.group.position.y = 1.15 + Math.sin(elapsed * 2.0) * 0.012;
    fallbackRig.headGroup.rotation.z =
      backendState === "pensando" || backendState === "pensando_arquitectura"
        ? 0.16
        : backendState === "confundido"
        ? -0.24
        : Math.sin(elapsed * 1.2) * 0.03;
    fallbackRig.headGroup.rotation.y =
      backendState === "escuchando"
        ? -0.1
        : backendState === "pensando" || backendState === "pensando_arquitectura"
        ? 0.14
        : Math.sin(elapsed * 0.8) * 0.06;

    // Gestos de brazos en avatar integrado
    const isThinking = backendState === "pensando" || backendState === "pensando_arquitectura";
    const isConfused = backendState === "confundido";
    const isSpeaking = backendState === "hablando";
    const isCheering = backendState === "celebrando";
    const isShy = backendState === "timida";
    const isExplaining = backendState === "explicando";
    const isWaving = vrmAnimator.appearTimer > 0 || vrmAnimator.tapTimer > 0;

    fallbackRig.armPivotR.rotation.z = isWaving
      ? -2.2 + Math.sin(elapsed * 13) * 0.3
      : isCheering
      ? -2.4 + Math.sin(elapsed * 10) * 0.15
      : isShy
      ? -0.55
      : isExplaining
      ? -1.25 + Math.sin(elapsed * 3) * 0.1
      : isThinking
      ? -1.45
      : isConfused
      ? -0.7
      : isSpeaking
      ? -0.45 + Math.sin(elapsed * 4.5) * 0.25
      : -0.22;
    fallbackRig.armPivotL.rotation.z = isCheering
      ? 2.4 - Math.sin(elapsed * 10) * 0.15
      : isShy
      ? 0.55
      : isConfused
      ? 0.7
      : isThinking
      ? 0.65
      : isSpeaking
      ? 0.25 + Math.cos(elapsed * 4.5) * 0.15
      : 0.22;

    fallbackRig.tailL.rotation.z = 0.25 + Math.sin(elapsed * 2.1) * 0.05;
    fallbackRig.tailR.rotation.z = -0.25 - Math.sin(elapsed * 2.1) * 0.05;

    const eyeScaleY = isBlink ? 0.1 : 1.25;
    fallbackRig.eyeL.scale.y = eyeScaleY;
    fallbackRig.eyeR.scale.y = eyeScaleY;

    fallbackRig.mouth.scale.y = 0.2 + smoothLevel * 1.3;

    const ledColor =
      backendState === "escuchando"
        ? 0x22d3ee
        : backendState === "pensando" || backendState === "pensando_arquitectura"
        ? 0xfbbf24
        : backendState === "confundido"
        ? 0xa855f7
        : backendState === "hablando"
        ? 0x34d399
        : style.accentColor;
    fallbackRig.accentMat.color.set(ledColor);
    fallbackRig.accentMat.emissive.set(ledColor);
  }

  if (isDebugVisible && debugContent && (++debugFrameCounter % 6 === 0)) {
    const curFps = dt > 0 ? 1 / dt : 60;
    smoothedFps = smoothedFps * 0.85 + curFps * 0.15;
    const life = vrmAnimator?.life;
    const face = vrmAnimator?.face;
    const gesture = life?.gesture?.name || (vrmAnimator?.isAnimationClipPlaying ? "clip_mixamo" : "reposo");
    const weightAmount = life?.weight?.amount != null ? life.weight.amount.toFixed(2) : "0.00";
    const weightSide = life?.weight?.side === 1 ? "Der" : life?.weight?.side === -1 ? "Izq" : "Centro";
    const blinkVal = (vrmAnimator?.currentBlinkVal || 0).toFixed(2);
    const browUp = (face?.output?.browInnerUp || 0).toFixed(2);
    const browDown = (face?.output?.browDown || 0).toFixed(2);
    const ttsEnv = (audioEnvelope?.env || 0).toFixed(2);
    const userMic = (userEnvelope?.env || 0).toFixed(2);

    debugContent.innerHTML = `
      <div class="debug-row"><span class="debug-label">FPS:</span><span class="debug-val">${Math.round(smoothedFps)}</span></div>
      <div class="debug-row"><span class="debug-label">Estado:</span><span class="debug-val">${backendState}</span></div>
      <div class="debug-row"><span class="debug-label">Gesto:</span><span class="debug-val">${gesture}</span></div>
      <div class="debug-row"><span class="debug-label">Peso:</span><span class="debug-val">${weightSide} (${weightAmount})</span></div>
      <div class="debug-row"><span class="debug-label">Parpadeo:</span><span class="debug-val">${blinkVal}</span></div>
      <div class="debug-row"><span class="debug-label">Cejas:</span><span class="debug-val">▲${browUp} ▼${browDown}</span></div>
      <div class="debug-row"><span class="debug-label">Voz Sora:</span><span class="debug-val">${ttsEnv}</span></div>
      <div class="debug-row"><span class="debug-label">Voz Usuario:</span><span class="debug-val">${userMic}</span></div>
    `;
  }

  const morphState =
    vrmAnimator?.fallTimer > 0
      ? "caida_equilibrio"
      : (vrmAnimator?.zoneReactionTimer > 0 && vrmAnimator?.zoneReaction)
      ? vrmAnimator.zoneReaction
      : backendState;
  // Los perfiles faciales especializados escriben sus morphs dentro de
  // VrmPoseAnimator. Evitar una segunda pasada genérica impide duplicar formas
  // equivalentes (por ejemplo, los visemas japoneses y VRC de Miku NT).
  const hasDedicatedMorphProfile =
    Boolean(currentVrm?.isUniversalAdapter) &&
    vrmAnimator?.facialRigProfile?.archetype !== "STANDARD_VRM";
  if (!hasDedicatedMorphProfile) {
    morphController.update(dt, morphState, smoothLevel, audioFrame, isBlink, null);
  }
  renderer.render(scene, camera);
}

// --- Capturador de Errores y Diagnóstico Global ---
window.addEventListener("error", (e) => {
  console.error("[RENDERER EXCEPTION]", e.error || e.message);
});
window.addEventListener("unhandledrejection", (e) => {
  console.error("[RENDERER UNHANDLED REJECTION]", e.reason);
});

// --- Atajos Rápidos de Teclado para Cámara y Control ---
window.addEventListener("keydown", (e) => {
  if (isChatBarActive) return;
  const key = e.key.toUpperCase();
  if (key === "1") {
    style.cameraMode = "full";
    style.zoom = 1.0;
    style.offsetY = 0.0;
    updateCameraAndFraming();
    showDialog("Cámara: Suelo (Cuerpo Completo)", 1800);
  } else if (key === "2") {
    style.cameraMode = "medium";
    updateCameraAndFraming();
    showDialog("Cámara: Plano Medio (Busto)", 1800);
  } else if (key === "3") {
    style.cameraMode = "portrait";
    updateCameraAndFraming();
    showDialog("Cámara: Primer Plano (Rostro)", 1800);
  } else if (key === "0" || (key === "R" && !e.ctrlKey)) {
    style.cameraMode = "full";
    style.scale = 1.0;
    style.zoom = 1.0;
    style.offsetY = 0.0;
    if (vrmAnimator) vrmAnimator.userRotationY = 0;
    updateCameraAndFraming();
    showDialog("Encuadre y rotación centrados", 1800);
  } else if (key === "W" && !e.ctrlKey) {
    if (vrmAnimator && vrmAnimator.triggerManualWalk) {
      vrmAnimator.triggerManualWalk();
      showDialog("Paseando por el escritorio... (´｡• ᵕ •｡`)", 1800);
    }
  }
});

// --- Arranque Autónomo del Avatar y Restauración de Estado ---
async function bootstrapInitialAvatar() {
  try {
    const rt = await window.petAPI?.getRuntimeConfig?.();
    if (rt && rt.wsUrl) WS_URL = rt.wsUrl;
  } catch {}
  connectWebSocket();
  updateStateUI();
  requestAnimationFrame(animate);

  try {
    const rawSaved = localStorage.getItem("sora_style_v2");
    const saved = rawSaved ? JSON.parse(rawSaved) : {};

    style.scale = Math.min(1.35, Math.max(0.35, typeof saved.scale === "number" ? saved.scale : 1.0));
    style.zoom = Math.min(1.35, Math.max(0.85, typeof saved.zoom === "number" ? saved.zoom : 1.0));
    style.offsetY = Math.abs(saved.offsetY || 0) > 0.25 ? 0.0 : (saved.offsetY || 0.0);
    style.cameraMode = saved.cameraMode || "full";
    style.autoHide = false;

    if (saved.hairColor) style.hairColor = saved.hairColor;
    if (saved.eyeColor) style.eyeColor = saved.eyeColor;
    if (saved.accentColor) style.accentColor = saved.accentColor;

    updateCameraAndFraming();
  } catch (err) {
    console.warn("Fallo durante inicialización de visor:", err);
  }
}

bootstrapInitialAvatar();
