import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VrmPoseAnimator } from "./vrm_animator.js";
import { Avatar2DRenderer } from "./anim/avatar2d.js";
import { Live2DRenderer } from "./anim/live2d.js";
import { MorphExpressionController } from "./anim/morph_expressions.js";
import { loadPmxOrPmdModel } from "./anim/pmx_loader.js";
import { createUniversalVrmAdapter } from "./anim/rig_adapter.js";

const canvas3d = document.getElementById("wizardVrmCanvas");
const canvas2d = document.getElementById("wizard2dCanvas");
const canvasLive2d = document.getElementById("wizardLive2dCanvas");

const avatar2d = canvas2d ? new Avatar2DRenderer(canvas2d) : null;
const live2d = canvasLive2d ? new Live2DRenderer(canvasLive2d) : null;
const morphController = new MorphExpressionController();
const vrmAnimator = new VrmPoseAnimator();

let renderer = null;
let scene = null;
let camera = null;
let avatarRoot = null;
let currentVrm = null;
let genericBoneRig = null;
let activeMode = "none"; // "vrm" | "3d" | "live2d" | "2d" | "none"
let loadSeq = 0;
let currentPath = "";

let activeState = "idle";
let stateTimer = 0;
let elapsed = 0;
let lastTs = performance.now();
const previewStyle = { scale: 1.0, offsetY: 0.0, zoom: 1.0, cameraMode: "full" };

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
  return !lower.endsWith(".vrm");
}

function setCanvasVisible(mode) {
  if (canvas3d) canvas3d.style.display = mode === "vrm" || mode === "3d" ? "block" : "none";
  if (canvas2d) canvas2d.style.display = mode === "2d" ? "block" : "none";
  if (canvasLive2d) canvasLive2d.style.display = mode === "live2d" ? "block" : "none";
}

function clear3d() {
  genericBoneRig = null;
  if (currentVrm && avatarRoot) {
    avatarRoot.remove(currentVrm.scene);
    try {
      if (!currentVrm.isUniversalAdapter) {
        VRMUtils.deepDispose(currentVrm.scene);
      }
    } catch {}
  }
  currentVrm = null;
  if (avatarRoot) {
    while (avatarRoot.children.length > 0) {
      avatarRoot.remove(avatarRoot.children[0]);
    }
    avatarRoot.position.set(0, 0, 0);
    avatarRoot.rotation.set(0, 0, 0);
  }
  morphController.clear();
  if (renderer) renderer.clear();
}

function ensure3dScene() {
  if (!canvas3d) return false;
  if (renderer) return true;
  renderer = new THREE.WebGLRenderer({
    canvas: canvas3d,
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
    powerPreference: "low-power",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(canvas3d.width || 260, canvas3d.height || 280, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  avatarRoot = new THREE.Group();
  scene.add(avatarRoot);

  const aspect = (canvas3d.width || 260) / (canvas3d.height || 280);
  camera = new THREE.PerspectiveCamera(28, aspect, 0.1, 20);
  camera.position.set(0, 1.0, 3.0);

  // Iluminación anime de 3 puntos igual que en renderer.js
  const keyLight = new THREE.DirectionalLight(0xfff5e6, 1.15);
  keyLight.position.set(1.5, 2.0, 2.5);
  const hemiLight = new THREE.HemisphereLight(0xddeeff, 0x332244, 0.72);
  hemiLight.position.set(0, 3.0, 0);
  const rimLight = new THREE.SpotLight(0x00e5ff, 1.6);
  rimLight.position.set(0, 1.8, -1.8);
  rimLight.target.position.set(0, 1.25, 0);
  scene.add(keyLight, hemiLight, rimLight, rimLight.target);
  return true;
}

function framePreviewCamera() {
  if (!camera) return;
  const aspect = camera.aspect || (260 / 280);
  const vFovRad = THREE.MathUtils.degToRad(camera.fov);

  if (currentVrm?.scene) {
    currentVrm.scene.updateMatrixWorld(true);
    const headNode = currentVrm.humanoid?.getNormalizedBoneNode("head") || currentVrm.humanoid?.getRawBoneNode("head");
    const lFoot = currentVrm.humanoid?.getNormalizedBoneNode("leftFoot") || currentVrm.humanoid?.getRawBoneNode("leftFoot");
    const rFoot = currentVrm.humanoid?.getNormalizedBoneNode("rightFoot") || currentVrm.humanoid?.getRawBoneNode("rightFoot");

    let localHeadY = 1.38;
    if (headNode) {
      const p = new THREE.Vector3();
      headNode.getWorldPosition(p);
      localHeadY = Math.max(0.55, p.y - (avatarRoot?.position.y || 0));
    }
    let localFeetY = 0.0;
    if (lFoot && rFoot) {
      const lp = new THREE.Vector3();
      const rp = new THREE.Vector3();
      lFoot.getWorldPosition(lp);
      rFoot.getWorldPosition(rp);
      localFeetY = Math.max(0, Math.min(lp.y, rp.y) - (avatarRoot?.position.y || 0) - 0.08);
    }

    const restHalfWidth = currentVrm.scene.userData?.restHalfWidth || 0.46;
    const restTopY = currentVrm.scene.userData?.restTopY;
    const topBoundY = Number.isFinite(restTopY) && restTopY > 0.45
      ? Math.max(localHeadY + 0.16, restTopY + 0.08)
      : (localHeadY + 0.36);
    const nominalHeight = Math.max(0.88, topBoundY - localFeetY);
    const nominalWidth = Math.max(0.70, restHalfWidth * 2.15, nominalHeight * 0.62);
    const distH = (nominalHeight / 2) / Math.tan(vFovRad / 2);
    const distW = (nominalWidth / 2) / (Math.tan(vFovRad / 2) * aspect);
    const dist = Math.max(distH, distW);
    const halfH = dist * Math.tan(vFovRad / 2);
    const centerY = (localFeetY - 0.03) + halfH;
    camera.position.set(0, centerY, dist);
    camera.lookAt(0, centerY, 0);
    vrmAnimator.headWorldY = localHeadY;
    return;
  }

  if (genericBoneRig?.root) {
    genericBoneRig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(genericBoneRig.root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const distH = (Math.max(size.y, 1.4) / 2) / Math.tan(vFovRad / 2);
    const dist = distH * 1.18;
    camera.position.set(center.x, center.y, center.z + dist);
    camera.lookAt(center.x, center.y, center.z);
  }
}

function stepAnimationFrame(dt) {
  elapsed += dt;
  if (stateTimer > 0) {
    stateTimer = Math.max(0, stateTimer - dt);
    if (stateTimer === 0) activeState = "idle";
  }

  if (activeMode === "2d" && avatar2d?.active) {
    avatar2d.render(dt, activeState, 0, null, previewStyle, false);
  } else if (activeMode === "live2d" && live2d?.active) {
    live2d.render(dt, activeState, 0, null, previewStyle);
  } else if ((activeMode === "vrm" || activeMode === "3d") && renderer && scene && camera) {
    if (currentVrm) {
      vrmAnimator.update(currentVrm, avatarRoot, activeState, dt, elapsed, 0, null);
    } else if (genericBoneRig) {
      const { bones, baseRot } = genericBoneRig;
      const breath = Math.sin(elapsed * 1.65);
      const sway = Math.sin(elapsed * 0.72);
      if (bones.spine && baseRot.spine) {
        bones.spine.rotation.x = baseRot.spine.x + breath * 0.024;
        bones.spine.rotation.z = baseRot.spine.z + sway * 0.018;
      }
      if (bones.chest && baseRot.chest) {
        bones.chest.rotation.x = baseRot.chest.x + breath * 0.022;
      }
      if (bones.head && baseRot.head) {
        bones.head.rotation.y = baseRot.head.y + Math.sin(elapsed * 0.55) * 0.06;
        bones.head.rotation.x = baseRot.head.x + breath * -0.015;
      }
      if (bones.armL && baseRot.armL) {
        bones.armL.rotation.z = baseRot.armL.z + breath * 0.025;
      }
      if (bones.armR && baseRot.armR) {
        bones.armR.rotation.z = baseRot.armR.z - breath * 0.025;
      }
      morphController.update(dt, activeState, 0, null, false, null);
    }
    renderer.render(scene, camera);
  }
}

let loopStarted = false;
function ensureLoop() {
  if (loopStarted) return;
  loopStarted = true;
  const tick = (now) => {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    if (activeMode !== "none") {
      stepAnimationFrame(dt);
    }
  };
  requestAnimationFrame(tick);
}

function attachPointerInteraction(el) {
  if (!el) return;
  el.addEventListener("pointermove", (e) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
    const ny = -(((e.clientY - r.top) / r.height) * 2 - 1);
    vrmAnimator.setPointerLook(nx, ny, true);
    avatar2d?.setPointerLook?.(nx, ny, true);
    live2d?.setPointerLook?.(nx, ny, true, e.clientX, e.clientY);
  });
  el.addEventListener("pointerleave", () => {
    vrmAnimator.setPointerLook(0, 0, false);
    avatar2d?.setPointerLook?.(0, 0, false);
    live2d?.setPointerLook?.(0, 0, false);
  });
}

attachPointerInteraction(canvas3d);
attachPointerInteraction(canvas2d);
attachPointerInteraction(canvasLive2d);

function clearAll() {
  loadSeq += 1;
  activeMode = "none";
  currentPath = "";
  activeState = "idle";
  stateTimer = 0;
  avatar2d?.clear();
  live2d?.clear();
  clear3d();
  setCanvasVisible("none");
}

async function loadModel(filePath) {
  const seq = ++loadSeq;
  ensureLoop();
  avatar2d?.clear();
  live2d?.clear();
  clear3d();
  activeMode = "none";
  activeState = "idle";
  stateTimer = 0;

  if (!filePath) {
    setCanvasVisible("none");
    return { ok: false, error: "Sin ruta" };
  }
  currentPath = filePath;

  // 1. Live2D Cubism (.model3.json)
  if (isLive2dModelPath(filePath)) {
    const desc = await window.controlAPI?.loadLive2dModel?.(filePath);
    if (seq !== loadSeq) return { ok: false, cancelled: true };
    setCanvasVisible("live2d");
    const res = await live2d?.loadModel(desc);
    if (seq !== loadSeq) return { ok: false, cancelled: true };
    if (res?.ok) {
      activeMode = "live2d";
      live2d.render(0.016, activeState, 0, null, previewStyle);
      return { ok: true, kind: "Live2D" };
    }
    setCanvasVisible("none");
    return {
      ok: false,
      error: res?.missingCore
        ? "Falta live2dcubismcore.min.js para previsualizar Live2D."
        : (res?.error || "No se pudo cargar Live2D."),
    };
  }

  // 2. Avatares 2D / PNGTuber / Carpeta de sprites
  if (is2dAvatarPath(filePath)) {
    const desc = await window.controlAPI?.load2dAvatar?.(filePath);
    if (seq !== loadSeq) return { ok: false, cancelled: true };
    const ok = await avatar2d?.loadFromDescriptor(desc);
    if (seq !== loadSeq) return { ok: false, cancelled: true };
    if (ok) {
      activeMode = "2d";
      setCanvasVisible("2d");
      avatar2d.render(0.016, activeState, 0, null, previewStyle, false);
      return { ok: true, kind: "2D" };
    }
    setCanvasVisible("none");
    return { ok: false, error: "No se pudo cargar avatar 2D." };
  }

  // 3. Modelos 3D (.fbx / .glb / .blend) con Adaptador Universal y texturas
  if (!ensure3dScene()) return { ok: false, error: "Canvas WebGL no disponible." };

  if (isGeneric3dModelPath(filePath)) {
    try {
      const info = await window.controlAPI?.load3dAssetInfo?.(filePath);
      if (seq !== loadSeq) return { ok: false, cancelled: true };
      if (!info?.url) return { ok: false, error: info?.error || "No se pudo resolver el archivo 3D." };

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
        return cleanBase && texMap[cleanBase] ? texMap[cleanBase] : reqUrl;
      });

      let root = null;
      const isMmd = info.ext === ".pmx" || info.ext === ".pmd";
      if (isMmd) {
        root = await loadPmxOrPmdModel(info.url, info);
      } else if (info.ext === ".fbx") {
        root = await new FBXLoader(manager).loadAsync(info.url);
      } else if (info.ext === ".dae") {
        root = (await new ColladaLoader(manager).loadAsync(info.url)).scene;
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
        root = (await new GLTFLoader(manager).loadAsync(info.url)).scene;
      }
      if (seq !== loadSeq) return { ok: false, cancelled: true };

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
      const sf = size.y > 0.001 ? 1.55 / size.y : 1.0;
      root.scale.multiplyScalar(sf);
      root.position.set(-center.x * sf, -box.min.y * sf, -center.z * sf);

      const bonesFound = { hips: null, spine: null, chest: null, neck: null, head: null, armL: null, armR: null };
      root.traverse((obj) => {
        obj.frustumCulled = false;
        if (obj.isBone) {
          const bname = (obj.name || "").toLowerCase();
          if (/(left_?upper_?arm|upperarm_?l|leftarm|arm_?l|l_?upperarm|shoulder\.l|upper_arm\.l)/i.test(bname)) {
            if (!bonesFound.armL) bonesFound.armL = obj;
          } else if (/(right_?upper_?arm|upperarm_?r|rightarm|arm_?r|r_?upperarm|shoulder\.r|upper_arm\.r)/i.test(bname)) {
            if (!bonesFound.armR) bonesFound.armR = obj;
          } else if (!bonesFound.hips && /\bhips?\b|pelvis/i.test(bname)) bonesFound.hips = obj;
          else if (!bonesFound.spine && /\bspine\b/i.test(bname)) bonesFound.spine = obj;
          else if (!bonesFound.chest && /chest|upper_?chest|spine2/i.test(bname)) bonesFound.chest = obj;
          else if (!bonesFound.neck && /\bneck\b/i.test(bname)) bonesFound.neck = obj;
          else if (!bonesFound.head && /\bhead\b/i.test(bname)) bonesFound.head = obj;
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
            if (!map && col.r < 0.05 && col.g < 0.05 && col.b < 0.05) col.setRGB(0.82, 0.82, 0.85);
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

      avatarRoot.add(root);
      morphController.bind(root);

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
        vrmAnimator.attachVrm(adapter, scene, camera, 1.0);
        vrmAnimator.setModelFacePresets?.(info.facePresets || []);
        for (let i = 0; i < 24; i++) vrmAnimator.update(adapter, avatarRoot, "idle", 0.03, i * 0.03, 0, null);
      } else {
        const snap = (b) => (b ? b.rotation.clone() : null);
        genericBoneRig = {
          root,
          bones: bonesFound,
          baseRot: {
            spine: snap(bonesFound.spine),
            chest: snap(bonesFound.chest),
            head: snap(bonesFound.head),
            armL: snap(bonesFound.armL),
            armR: snap(bonesFound.armR),
          },
        };
        if (bonesFound.armL) {
          bonesFound.armL.rotation.z += 1.16;
          genericBoneRig.baseRot.armL = bonesFound.armL.rotation.clone();
        }
        if (bonesFound.armR) {
          bonesFound.armR.rotation.z -= 1.16;
          genericBoneRig.baseRot.armR = bonesFound.armR.rotation.clone();
        }
      }

      activeMode = "3d";
      setCanvasVisible("3d");
      framePreviewCamera();
      renderer.render(scene, camera);
      return { ok: true, kind: info.ext.toUpperCase().slice(1) };
    } catch (err) {
      setCanvasVisible("none");
      return { ok: false, error: err?.message || "Error cargando 3D" };
    }
  }

  // 4. VRM (.vrm) con restaurador de targetNames + VrmPoseAnimator completo
  const buf = await window.controlAPI?.readVrmFile?.(filePath);
  if (seq !== loadSeq || !buf) return { ok: false, error: "No se pudo leer .vrm" };
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  try {
    const loader = new GLTFLoader();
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

    const gltf = await loader.loadAsync(blobUrl);
    if (seq !== loadSeq) return { ok: false, cancelled: true };
    const vrm = gltf.userData.vrm;
    if (!vrm) return { ok: false, error: "El archivo no contiene un modelo VRM válido." };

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
          if (m.outlineWidthMultiply !== undefined) m.outlineWidthMultiply = 0.80;
        }
      }
    });

    avatarRoot.add(vrm.scene);
    currentVrm = vrm;
    try {
      vrm.scene.updateMatrixWorld(true);
      const rawBox = new THREE.Box3().setFromObject(vrm.scene);
      if (Number.isFinite(rawBox.min.y) && Math.abs(rawBox.min.y) > 0.02) {
        vrm.scene.position.y -= rawBox.min.y;
        vrm.scene.updateMatrixWorld(true);
      }
      const rawHeight = rawBox.max.y - rawBox.min.y;
      vrm.scene.userData.restHalfWidth = THREE.MathUtils.clamp((rawBox.max.x - rawBox.min.x) * 0.42, 0.30, 0.68);
      if (Number.isFinite(rawHeight) && rawHeight > 0.45) {
        vrm.scene.userData.restTopY = rawHeight;
      }
    } catch {
      vrm.scene.userData.restHalfWidth = 0.48;
    }

    vrmAnimator.attachVrm(vrm, scene, camera, 1.0);
    for (let i = 0; i < 24; i++) vrmAnimator.update(vrm, avatarRoot, "idle", 0.03, i * 0.03, 0, null);

    activeMode = "vrm";
    setCanvasVisible("vrm");
    framePreviewCamera();
    renderer.render(scene, camera);
    return { ok: true, kind: "VRM" };
  } catch (err) {
    setCanvasVisible("none");
    return { ok: false, error: err?.message || "Error cargando VRM" };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function triggerExpression(expr) {
  const map = {
    saludo: "saludo",
    happy: "celebrando",
    angry: "tsundere",
    shy: "timida",
  };
  activeState = map[expr] || expr || "saludo";
  stateTimer = 3.5;

  if (activeMode === "2d" && avatar2d?.active) {
    if (expr === "saludo" || expr === "happy") avatar2d.triggerTapReaction();
    else if (expr === "angry") avatar2d.triggerZoneReaction("skirt_rejected_angry", 2.0);
    else if (expr === "shy") avatar2d.triggerZoneReaction("skirt_shy_allow", 2.0);
    avatar2d.render(0.016, activeState, 0, null, previewStyle, false);
  } else if (activeMode === "live2d" && live2d?.active) {
    if (expr === "saludo") live2d.triggerAppear();
    live2d.render(0.016, activeState, 0, null, previewStyle);
  } else if (activeMode === "vrm" || activeMode === "3d") {
    if (expr === "saludo") vrmAnimator.triggerTapReaction();
  }
}

function getDebugSnapshot() {
  const snapshot = { activeMode, activeState, currentPath };
  if (currentVrm?.humanoid) {
    const bones = {};
    for (const name of ["head", "spine", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"]) {
      const node = currentVrm.humanoid.getNormalizedBoneNode(name);
      if (node) {
        bones[name] = {
          x: Number(node.rotation.x.toFixed(3)),
          y: Number(node.rotation.y.toFixed(3)),
          z: Number(node.rotation.z.toFixed(3)),
        };
      }
    }
    snapshot.bones = bones;
  }
  return snapshot;
}

window.soraVrmPreview = {
  loadModel,
  loadVrm: loadModel,
  triggerExpression,
  clear: clearAll,
  stepFrame: stepAnimationFrame,
  getDebugSnapshot,
};
