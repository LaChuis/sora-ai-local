import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from "@pixiv/three-vrm-animation";
import { VrmPoseAnimator } from "./vrm_animator.js";
import { AudioEnvelope } from "./anim/audio.js";

const canvas = document.getElementById("petCanvas");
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

let WS_URL = "ws://127.0.0.1:8765";
const IDLE_HIDE_DELAY_MS = 6000;

let backendState = "idle";
let customBadgeText = "";
let wsConnected = false;
let activeWs = null;
let audioLevel = 0;
let smoothLevel = 0;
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
const VIEW_WIDTH = 620;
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
let fallbackRig = null;
const vrmAnimator = new VrmPoseAnimator();

function clearAvatarRoot() {
  if (currentVrm) {
    VRMUtils.deepDispose(currentVrm.scene);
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

  const aspect = camera.aspect || (620 / 760);
  const vFovRad = THREE.MathUtils.degToRad(camera.fov);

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

    // Coordenadas absolutas escaladas
    const headWorldY = localHeadY * scale;
    const headTop = (localHeadY + 0.24) * scale; // Coronilla y peinado superior
    const feetWorldY = localFeetY * scale;
    const hipsWorldY = localHipsY * scale;

    let targetBottom, targetTop, baseDist, centerY;

    if (cameraMode === "portrait") {
      // Modo Retrato / Primer Plano: Enfocado al rostro y hombros
      targetBottom = headWorldY - 0.28 * scale;
      targetTop = headTop + 0.08 * scale;
      const neededHeight = targetTop - targetBottom;
      baseDist = (neededHeight / 2) / Math.tan(vFovRad / 2);
      const finalDist = baseDist / zoom;
      const halfH = finalDist * Math.tan(vFovRad / 2);
      centerY = targetBottom + halfH + offsetY;
      camera.position.set(0, centerY, finalDist);
      camera.lookAt(0, centerY, 0);
    } else if (cameraMode === "medium") {
      // Modo Plano Medio / Busto: Cintura hacia arriba
      targetBottom = hipsWorldY - 0.14 * scale;
      targetTop = headTop + 0.10 * scale;
      const neededHeight = targetTop - targetBottom;
      const neededWidth = neededHeight * 0.58;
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
      // Calculamos la distancia base para escala nominal 1.0x para que variar la escala
      // realmente reduzca o amplíe el tamaño del personaje en la ventana sin que la cámara compense
      const nominalHeight = Math.max(1.35, localHeadY + 0.36 - localFeetY);
      const nominalWidth = Math.max(0.85, nominalHeight * 0.46);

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

function retargetMixamoClip(fbxAsset, vrm) {
  if (!fbxAsset || !vrm) return null;
  const fbxClip = fbxAsset.animations ? fbxAsset.animations[0] : fbxAsset;
  const fbxGroup = (fbxAsset.isGroup || fbxAsset.traverse) ? fbxAsset : null;
  if (!fbxClip) return null;

  const isVRM0 = (vrm.meta?.metaVersion === "0");
  const retargetedTracks = [];

  // Mapeo dinámico del inverso de la pose de reposo (bind pose) de cada hueso Mixamo.
  // En Mixamo, huesos como UpLeg (muslos) tienen una rotación en reposo de 180° en Z y hombros/pies
  // tienen compensaciones de ejes. Sin este delta (Q * Q_rest^-1), las extremidades se retuercen.
  const restQuatInverses = new Map();
  if (fbxGroup) {
    fbxGroup.traverse((obj) => {
      if (obj.isBone && /mixamorig/i.test(obj.name)) {
        const cleanName = obj.name.replace(/^mixamorig[:_]?/i, "").replace(/^(armature[:_]?)/i, "");
        if (!restQuatInverses.has(cleanName)) {
          restQuatInverses.set(cleanName, obj.quaternion.clone().invert());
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
  // Convertimos a metros (0.01) y escalamos proporcionalmente según la altura de cadera del VRM
  const fbxHipsYMeters = Math.abs(fbxFirstHipsY) * 0.01;
  const motionHeightScale = fbxHipsYMeters > 0.35 ? (vrmHipsY / fbxHipsYMeters) : (vrmHipsY / 1.0);

  for (const track of fbxClip.tracks) {
    const rawBone = track.name.split(".")[0].replace(/^mixamorig[:_]?/i, "").replace(/^(armature[:_]?)/i, "");
    let vrmBoneName = MIXAMO_TO_VRM_MAP[rawBone];
    if (!vrmBoneName) continue;

    let boneNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
    // Si el avatar no tiene upperChest (común en VRM 0 y 1 básicos), transferimos el movimiento al chest
    if (!boneNode && vrmBoneName === "upperChest") {
      vrmBoneName = "chest";
      boneNode = vrm.humanoid?.getNormalizedBoneNode("chest");
    }
    if (!boneNode) continue;

    const prop = track.name.split(".").pop();
    if (prop === "quaternion") {
      const restInv = restQuatInverses.get(rawBone);
      const values = new Float32Array(track.values.length);
      const q = new THREE.Quaternion();

      for (let i = 0; i < track.values.length; i += 4) {
        q.set(track.values[i], track.values[i + 1], track.values[i + 2], track.values[i + 3]);
        if (restInv) {
          // Descontar la pose de reposo del hueso Mixamo para obtener la rotación humana neta
          q.multiply(restInv);
        }
        // En VRM 0.0, el rig normalizado invierte los ejes X y Z (convención oficial three-vrm)
        if (isVRM0) {
          q.x = -q.x;
          q.z = -q.z;
        }
        values[i] = q.x;
        values[i + 1] = q.y;
        values[i + 2] = q.z;
        values[i + 3] = q.w;
      }

      retargetedTracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${boneNode.name}.quaternion`,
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

        // En VRM 0.0, la traslación de cadera en X y Z se invierte para coincidir con la orientación frontal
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

async function loadVrmFromPath(filePath) {
  if (!filePath) {
    loadedVrmPath = "";
    buildFallback3DAvatar();
    showSora();
    return;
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
    // Restaura targetNames desde primitives[0].extras.targetNames para modelos exportados con UniVRM 0.x / Blender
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

      if (data.estado === "companion_state" && typeof data.afecto === "number") {
        localStorage.setItem("sora_trust_level", data.afecto.toString());
      }

      if (data.estado === "chat_respuesta" && typeof data.texto === "string") {
        showDialog(data.texto, 8500);
      } else if (data.estado === "hablando" && typeof data.texto === "string" && data.texto) {
        showDialog(data.texto, 6500);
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
          if (backendState === "idle" || backendState === "escuchando") {
            audioLevel = 0;
          }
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
    const isPose = matchedClipKey.includes("pose");
    playVrmaAnimation(matchedClipKey, !isPose, 0.35);
    const niceNames = {
      "breakdance uprock var 2": "Breakdance 🕺",
      "female dynamic pose": "Pose Dinámica 💃",
      "female laying pose": "Pose Acostada 🛌",
      loser: "Baile Loser 😜",
    };
    customBadgeText = niceNames[matchedClipKey] || `Animación: ${matchedClipKey}`;
    updateStateUI();
    resetAfter(isPose ? 5000 : 7500);
    return;
  }

  if (animName === "saludo") {
    vrmAnimator.triggerAppear();
    backendState = "idle";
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
    if (vrmAnimator?.scheduler) vrmAnimator.scheduler.triggerActivity("idle_stretch");
    backendState = "idle";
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
    backendState = "celebrando";
    if (vrmAnimator) {
      vrmAnimator.leftHandPose = "peace";
      vrmAnimator.rightHandPose = "peace";
    }
    customBadgeText = "¡Paz y Victoria! ✌️";
    updateStateUI();
    resetAfter(4000);
  } else if (animName === "tsundere" || animName === "puchero") {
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

window.petAPI.onWsCommand((payload) => {
  if (payload?.accion === "test_animacion") {
    applyTestAnimation(payload.animacion);
    return;
  }
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify(payload));
  }
});

window.petAPI.onStyleUpdate((nextStyle) => {
  if (nextStyle.toggleDebugHud !== undefined) {
    isDebugVisible = Boolean(nextStyle.toggleDebugHud);
    if (debugHud) debugHud.classList.toggle("hidden", !isDebugVisible);
  }
  if (nextStyle.triggerWalk) {
    if (vrmAnimator && vrmAnimator.triggerManualWalk) {
      vrmAnimator.triggerManualWalk();
    }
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
  if (vrmAnimator?.triggerDropLanding) {
    vrmAnimator.triggerDropLanding(impact);
  }
});

// --- Detección de Avatar, Hitboxes Espaciales y Click-Through ultrarrápido (<0.2ms) ---
const raycaster = new THREE.Raycaster();
const mouseVec = new THREE.Vector2();

function getInteractiveHitboxes() {
  if (vrmAnimator.hitboxes && vrmAnimator.hitboxes.length > 0) {
    return vrmAnimator.hitboxes;
  }
  return [hitboxMesh];
}

function checkAvatarIntersections(clientX, clientY) {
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

// Mecánica de arrastre físico (Drag & Drop con Inercia) y Rotación 3D
let isPointerDown = false;
let isDraggingAvatar = false;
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

  if (e.button !== 0) return; // Solo clic izquierdo para mover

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
    vrmAnimator.triggerHeadpat();
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      activeWs.send(JSON.stringify({ accion: "afecto_evento", tipo: "headpat", puntos: 2 }));
    }
    showDialog("¡Jeje, qué lindo! (*^▽^*)", 2500);
  }

  // Detección de interacción física multi-zona con el cursor
  if (hits.length > 0 && vrmAnimator?.updateCursorPhysics) {
    const primaryHit = hits[0];
    const zone = primaryHit.object?.userData?.type || "body";
    const dy = e.movementY || 0;
    const isDraggingUp = dy < -2;
    const trustLevel = parseInt(localStorage.getItem("sora_trust_level") || "50", 10);
    const pRes = vrmAnimator.updateCursorPhysics(primaryHit.point, zone, trustLevel, isDraggingUp);
    if (pRes && pRes.reaction) {
      if (pRes.reaction === "belly_defend") {
        showDialog("¡Oye! ¡No me toques la pancita! ( >д<)", 2500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "belly", reaccion: "belly_defend", confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "cosquillas" || pRes.reaction === "belly_tickles") {
        showDialog("¡Kyahaha! ¡Cosquillas no! (*≧▽≦)", 2500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "belly", reaccion: "cosquillas", puntos: 1, confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_rejected_angry") {
        showDialog("¡¡B-Baka!! ¿¡Qué estás intentando hacer!? (╬ Ò﹏Ó)", 3500);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_rejected_angry", puntos: -5, confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_shy_allow") {
        showDialog("E-Espera... Da vergüenza... (//ω//)", 3000);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_shy_allow", confianza_actual: trustLevel }));
        }
      } else if (pRes.reaction === "skirt_full_allow") {
        showDialog("Jeje... travieso, solo porque confío en ti... (⁄ ⁄•⁄ω⁄•⁄ ⁄)", 3000);
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send(JSON.stringify({ accion: "interaccion_anatomica", zona: "skirt", reaccion: "skirt_full_allow", confianza_actual: trustLevel }));
        }
      }
    }
  }

  vrmAnimator.setPointerLook(
    ((mx / rect.width) - 0.5) * 2,
    ((my / rect.height) - 0.5) * 2,
    hit
  );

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

  if (!isPointerDown) return;

  const totalDist = Math.hypot(e.screenX - dragStartX, e.screenY - dragStartY);
  if (isDraggingAvatar) {
    isDraggingAvatar = false;
    const maxSpeed = Math.hypot(dragVelX, dragVelY);
    vrmAnimator.setDragInertia(false, 0, 0);
    // Soltar en física: si fue levantada, cae por gravedad hacia la barra de tareas
    window.petAPI?.releasePetWindow?.();
    if (vrmAnimator?.triggerDropLanding) {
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
    vrmAnimator.triggerTapReaction();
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
  vrmAnimator.setPointerLook(0, 0, false);
  canvas.classList.remove("hover-avatar");
  window.petAPI.setIgnoreMouse(true);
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
    backendState === "hablando" ||
    EXPRESSIVE_EMOTION_STATES.has(backendState) ||
    vrmAnimator?.appearTimer > 0 ||
    vrmAnimator?.tapTimer > 0 ||
    vrmAnimator?.isDizzy;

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

  // Suavizado de nivel de voz permitiendo que Capa 3 (voz + lip-sync) funcione sobre cualquier emoción activa
  const targetLevel =
    audioLevel > 0.01
      ? audioLevel
      : backendState === "hablando"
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

  const isBlink = elapsed % 4.2 > 4.08;

  if (currentAnimationMixer) {
    currentAnimationMixer.update(dt);
  }

  if (vrmAnimator) {
    vrmAnimator.isAnimationClipPlaying = Boolean(
      currentPlayingAction &&
      currentPlayingAction.isRunning() &&
      currentPlayingAction.getEffectiveWeight() > 0.05
    );
  }

  if (currentVrm) {
    vrmAnimator.update(currentVrm, avatarRoot, backendState, dt, elapsed, smoothLevel, audioFrame);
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
  buildFallback3DAvatar();
  connectWebSocket();
  updateStateUI();
  showSora();
  requestAnimationFrame(animate);

  try {
    const rawSaved = localStorage.getItem("sora_style_v2");
    const saved = rawSaved ? JSON.parse(rawSaved) : {};

    // Clampeo y sanitización estricta para permitir escala mini (0.35x) y evitar encuadres rotos
    style.scale = Math.min(1.35, Math.max(0.35, typeof saved.scale === "number" ? saved.scale : 1.0));
    style.zoom = Math.min(1.35, Math.max(0.85, typeof saved.zoom === "number" ? saved.zoom : 1.0));
    style.offsetY = Math.abs(saved.offsetY || 0) > 0.25 ? 0.0 : (saved.offsetY || 0.0);
    style.cameraMode = saved.cameraMode || "full";
    style.autoHide = false; // Por defecto SIEMPRE visible en pantalla

    if (saved.hairColor) style.hairColor = saved.hairColor;
    if (saved.eyeColor) style.eyeColor = saved.eyeColor;
    if (saved.accentColor) style.accentColor = saved.accentColor;

    let targetPath = saved.vrmPath;
    if (!targetPath && window.petAPI?.getDefaultVrmPath) {
      targetPath = await window.petAPI.getDefaultVrmPath();
    }
    if (!targetPath && window.petAPI?.listAvatars) {
      const list = await window.petAPI.listAvatars();
      if (list && list.length > 0) targetPath = list[0].path;
    }

    if (targetPath) {
      style.vrmPath = targetPath;
      await loadVrmFromPath(targetPath);
    } else {
      updateCameraAndFraming();
      showSora();
    }
  } catch (err) {
    console.warn("Fallo durante el arranque autónomo:", err);
    updateCameraAndFraming();
    showSora();
  }
}

bootstrapInitialAvatar();
