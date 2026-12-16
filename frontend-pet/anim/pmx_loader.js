import * as THREE from "three";
import { TGALoader } from "three/addons/loaders/TGALoader.js";

class BinaryReader {
  constructor(buffer, isUtf8 = false) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.offset = 0;
    this.decoder = new TextDecoder(isUtf8 ? "utf-8" : "utf-16le");
    this.sjisDecoder = new TextDecoder("shift_jis");
  }

  get remaining() {
    return this.bytes.byteLength - this.offset;
  }

  u8() {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  i8() {
    const v = this.view.getInt8(this.offset);
    this.offset += 1;
    return v;
  }

  u16() {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  i16() {
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u32() {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  i32() {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  f32() {
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  skip(n) {
    this.offset += n;
  }

  idx(size, unsigned = false) {
    if (size === 1) return unsigned ? this.u8() : this.i8();
    if (size === 2) return unsigned ? this.u16() : this.i16();
    return unsigned ? this.u32() : this.i32();
  }

  pmxText() {
    const len = this.i32();
    if (len <= 0) return "";
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return this.decoder.decode(slice).replace(/\0+$/, "");
  }

  sjisFixed(len) {
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    const nul = slice.indexOf(0);
    const trimmed = nul >= 0 ? slice.subarray(0, nul) : slice;
    return this.sjisDecoder.decode(trimmed).trim();
  }
}

function buildTextureResolver(info = {}, modelUrl = "") {
  const relMap = info?.textureRelMap || {};
  const baseMap = info?.textureMap || {};
  let modelBaseUrl = modelUrl;
  try {
    modelBaseUrl = new URL(".", modelUrl).href;
  } catch {}

  const texLoader = new THREE.TextureLoader();
  const tgaLoader = new TGALoader();
  const cache = new Map();

  const resolveUrl = (rawRel) => {
    const clean = String(rawRel || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!clean) return "";
    const lowerRel = clean.toLowerCase();
    if (relMap[lowerRel]) return relMap[lowerRel];

    const parts = lowerRel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const suffix = parts.slice(i).join("/");
      if (relMap[suffix]) return relMap[suffix];
    }

    const base = parts[parts.length - 1];
    if (base && baseMap[base]) return baseMap[base];

    // Fallback por nombre sin extensión (algunos packs reemplazan .bmp por .png)
    const stem = base.replace(/\.[^.]+$/, "");
    for (const ext of [".png", ".jpg", ".jpeg", ".webp", ".tga", ".bmp"]) {
      if (baseMap[`${stem}${ext}`]) return baseMap[`${stem}${ext}`];
    }

    if (modelBaseUrl) {
      try {
        return new URL(clean, modelBaseUrl).href;
      } catch {}
    }
    return "";
  };

  const loadTex = (rawRel) => {
    const url = resolveUrl(rawRel);
    if (!url) return null;
    if (cache.has(url)) return cache.get(url);

    let tex;
    if (url.toLowerCase().split("?")[0].endsWith(".tga")) {
      tex = tgaLoader.load(url, undefined, undefined, () => {});
    } else {
      tex = texLoader.load(url, undefined, undefined, () => {});
    }
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    cache.set(url, tex);
    return tex;
  };

  const toonCache = new Map();
  let defaultToonGrad = null;
  const getDefaultToonGradient = () => {
    if (!defaultToonGrad) {
      const data = new Uint8Array([
        132, 132, 132, 255,
        178, 178, 178, 255,
        226, 226, 226, 255,
        255, 255, 255, 255,
      ]);
      defaultToonGrad = new THREE.DataTexture(data, 4, 1, THREE.RGBAFormat);
      defaultToonGrad.minFilter = THREE.LinearFilter;
      defaultToonGrad.magFilter = THREE.LinearFilter;
      defaultToonGrad.generateMipmaps = false;
      defaultToonGrad.needsUpdate = true;
    }
    return defaultToonGrad;
  };

  const applyToonShadowFromUrl = (rawToonRel, material, diffuse, ambFactor) => {
    if (typeof Image === "undefined" || typeof document === "undefined") return;
    const url = resolveUrl(rawToonRel);
    if (!url) return;

    const applyTint = (tint) => {
      if (!tint) return;
      const [sr, sg, sb] = tint;
      material.emissive.setRGB(
        diffuse[0] * sr,
        diffuse[1] * sg,
        diffuse[2] * sb,
        THREE.SRGBColorSpace
      );
      material.emissiveIntensity = ambFactor;
      material.needsUpdate = true;
    };

    if (toonCache.has(url)) {
      const cached = toonCache.get(url);
      if (cached instanceof Promise) cached.then(applyTint);
      else applyTint(cached);
      return;
    }

    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const w = Math.max(1, img.naturalWidth || img.width || 1);
          const h = Math.max(1, img.naturalHeight || img.height || 1);
          const cv = document.createElement("canvas");
          cv.width = 1;
          cv.height = 1;
          const ctx = cv.getContext("2d");
          ctx.drawImage(img, Math.floor(w * 0.5), Math.floor(h * 0.85), 1, 1, 0, 0, 1, 1);
          const px = ctx.getImageData(0, 0, 1, 1).data;
          const tint = [
            Math.max(0.76, px[0] / 255),
            Math.max(0.76, px[1] / 255),
            Math.max(0.76, px[2] / 255),
          ];
          toonCache.set(url, tint);
          resolve(tint);
        } catch {
          toonCache.set(url, null);
          resolve(null);
        }
      };
      img.onerror = () => {
        toonCache.set(url, null);
        resolve(null);
      };
      img.src = url;
    });
    toonCache.set(url, p);
    p.then(applyTint);
  };

  return { loadTex, getDefaultToonGradient, applyToonShadowFromUrl };
}

function parsePmx(buffer) {
  const r = new BinaryReader(buffer, false);
  const sig = String.fromCharCode(r.u8(), r.u8(), r.u8(), r.u8());
  if (sig !== "PMX ") {
    throw new Error("Archivo PMX inválido (cabecera incorrecta).");
  }
  const version = r.f32();
  if (version < 1.99 || version > 2.2) {
    throw new Error(`Versión PMX no soportada: ${version.toFixed(1)}`);
  }

  const globalsCount = r.u8();
  const globals = [];
  for (let i = 0; i < globalsCount; i++) globals.push(r.u8());
  const isUtf8 = globals[0] === 1;
  r.decoder = new TextDecoder(isUtf8 ? "utf-8" : "utf-16le");

  const extraVec4 = globals[1] || 0;
  const vSize = globals[2] || 2;
  const texSize = globals[3] || 1;
  const matSize = globals[4] || 1;
  const boneSize = globals[5] || 2;
  const morphSize = globals[6] || 2;
  const rigidSize = globals[7] || 1;

  const modelName = r.pmxText();
  const modelNameEn = r.pmxText();
  r.pmxText(); // commentJP
  r.pmxText(); // commentEN

  // Vertices
  const vertCount = r.i32();
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const skinIndices = new Uint16Array(vertCount * 4);
  const skinWeights = new Float32Array(vertCount * 4);

  for (let i = 0; i < vertCount; i++) {
    positions[i * 3] = r.f32();
    positions[i * 3 + 1] = r.f32();
    positions[i * 3 + 2] = -r.f32();

    normals[i * 3] = r.f32();
    normals[i * 3 + 1] = r.f32();
    normals[i * 3 + 2] = -r.f32();

    uvs[i * 2] = r.f32();
    uvs[i * 2 + 1] = 1.0 - r.f32();

    if (extraVec4 > 0) r.skip(extraVec4 * 16);

    const wType = r.u8();
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
    let w0 = 1, w1 = 0, w2 = 0, w3 = 0;

    if (wType === 0) {
      b0 = r.idx(boneSize, false);
    } else if (wType === 1) {
      b0 = r.idx(boneSize, false);
      b1 = r.idx(boneSize, false);
      w0 = r.f32();
      w1 = 1.0 - w0;
    } else if (wType === 2 || wType === 4) {
      b0 = r.idx(boneSize, false);
      b1 = r.idx(boneSize, false);
      b2 = r.idx(boneSize, false);
      b3 = r.idx(boneSize, false);
      w0 = r.f32();
      w1 = r.f32();
      w2 = r.f32();
      w3 = r.f32();
    } else if (wType === 3) {
      b0 = r.idx(boneSize, false);
      b1 = r.idx(boneSize, false);
      w0 = r.f32();
      w1 = 1.0 - w0;
      r.skip(36); // SDEF C, R0, R1
    } else {
      throw new Error(`Tipo de peso PMX desconocido: ${wType}`);
    }

    const bs = [b0, b1, b2, b3];
    const ws = [w0, w1, w2, w3];
    let wSum = 0;
    for (let k = 0; k < 4; k++) {
      if (bs[k] < 0 || !Number.isFinite(ws[k]) || ws[k] <= 0) {
        bs[k] = 0;
        ws[k] = 0;
      } else {
        wSum += ws[k];
      }
    }
    if (wSum > 1e-6) {
      const inv = 1.0 / wSum;
      for (let k = 0; k < 4; k++) ws[k] *= inv;
    } else {
      bs[0] = 0;
      ws[0] = 1;
    }
    skinIndices.set(bs, i * 4);
    skinWeights.set(ws, i * 4);

    r.skip(4); // edgeScale
  }

  // Indices (triangulos en sentido horario MMD -> invertir a antihorario)
  const indexCount = r.i32();
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i += 3) {
    const a = r.idx(vSize, vSize !== 4);
    const b = r.idx(vSize, vSize !== 4);
    const c = r.idx(vSize, vSize !== 4);
    indices[i] = a;
    indices[i + 1] = c;
    indices[i + 2] = b;
  }

  // Textures
  const texCount = r.i32();
  const textures = [];
  for (let i = 0; i < texCount; i++) textures.push(r.pmxText());

  // Materials
  const matCount = r.i32();
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const mName = r.pmxText();
    r.pmxText(); // nameEN
    const dr = r.f32();
    const dg = r.f32();
    const db = r.f32();
    const da = r.f32();
    const sr = r.f32();
    const sg = r.f32();
    const sb = r.f32();
    const specPower = r.f32();
    const ar = r.f32();
    const ag = r.f32();
    const ab = r.f32();
    const bitFlag = r.u8();
    r.skip(16 + 4); // edgeColor + edgeSize
    const diffTexIdx = r.idx(texSize, false);
    const sphereTexIdx = r.idx(texSize, false);
    const sphereMode = r.u8();
    const sharedToon = r.u8();
    const toonIdx = sharedToon === 0 ? r.idx(texSize, false) : r.u8();
    r.pmxText(); // memo
    const surfaceCount = r.i32();
    materials.push({
      name: mName || `mat_${i}`,
      diffuse: [dr, dg, db, da],
      specular: [sr, sg, sb],
      specularPower: specPower,
      ambient: [ar, ag, ab],
      doubleSided: (bitFlag & 0x01) !== 0,
      textureRel: diffTexIdx >= 0 && diffTexIdx < textures.length ? textures[diffTexIdx] : "",
      sphereRel: sphereTexIdx >= 0 && sphereTexIdx < textures.length ? textures[sphereTexIdx] : "",
      sphereMode,
      toonRel: sharedToon === 0 && toonIdx >= 0 && toonIdx < textures.length ? textures[toonIdx] : "",
      surfaceCount,
    });
  }

  // Bones
  const boneCount = r.i32();
  const bones = [];
  for (let i = 0; i < boneCount; i++) {
    const name = r.pmxText();
    const nameEn = r.pmxText();
    const bx = r.f32();
    const by = r.f32();
    const bz = -r.f32();
    const parentIdx = r.idx(boneSize, false);
    const deformLayer = r.i32();
    const flag = r.u16();
    if (flag & 0x0001) r.idx(boneSize, false);
    else r.skip(12);
    let appendParentIdx = -1;
    let appendRatio = 0;
    const appendRotate = (flag & 0x0100) !== 0;
    const appendTranslate = (flag & 0x0200) !== 0;
    if (appendRotate || appendTranslate) {
      appendParentIdx = r.idx(boneSize, false);
      appendRatio = r.f32();
    }
    if (flag & 0x0400) r.skip(12);
    if (flag & 0x0800) r.skip(24);
    if (flag & 0x2000) r.skip(4);
    if (flag & 0x0020) {
      r.idx(boneSize, false);
      r.skip(8); // loop + limit
      const linkCount = r.i32();
      for (let k = 0; k < linkCount; k++) {
        r.idx(boneSize, false);
        const limited = r.u8();
        if (limited) r.skip(24);
      }
    }
    bones.push({
      name: name || nameEn || `bone_${i}`,
      pos: [bx, by, bz],
      parentIdx,
      deformLayer,
      appendRotate,
      appendTranslate,
      appendParentIdx,
      appendRatio,
    });
  }

  // Morphs
  const morphs = [];
  if (r.remaining >= 4) {
    const morphCount = r.i32();
    for (let i = 0; i < morphCount; i++) {
      const mName = r.pmxText();
      const mNameEn = r.pmxText();
      r.skip(1); // panel
      const mType = r.u8();
      const offsetCount = r.i32();

      if (mType === 0) {
        const groupEntries = [];
        for (let k = 0; k < offsetCount; k++) {
          const refIdx = r.idx(morphSize, false);
          const ratio = r.f32();
          groupEntries.push({ refIdx, ratio });
        }
        morphs.push({ name: mName || mNameEn, type: "group", groupEntries });
      } else if (mType === 1) {
        const offsets = new Array(offsetCount);
        for (let k = 0; k < offsetCount; k++) {
          const vi = r.idx(vSize, vSize !== 4);
          const dx = r.f32();
          const dy = r.f32();
          const dz = -r.f32();
          offsets[k] = [vi, dx, dy, dz];
        }
        morphs.push({ name: mName || mNameEn, type: "vertex", offsets });
      } else if (mType === 2) {
        for (let k = 0; k < offsetCount; k++) {
          r.idx(boneSize, false);
          r.skip(28);
        }
        morphs.push({ name: mName || mNameEn, type: "other" });
      } else if (mType >= 3 && mType <= 7) {
        for (let k = 0; k < offsetCount; k++) {
          r.idx(vSize, vSize !== 4);
          r.skip(16);
        }
        morphs.push({ name: mName || mNameEn, type: "other" });
      } else if (mType === 8) {
        for (let k = 0; k < offsetCount; k++) {
          r.idx(matSize, false);
          r.skip(113);
        }
        morphs.push({ name: mName || mNameEn, type: "other" });
      } else if (mType === 9) {
        for (let k = 0; k < offsetCount; k++) {
          r.idx(morphSize, false);
          r.skip(4);
        }
        morphs.push({ name: mName || mNameEn, type: "other" });
      } else if (mType === 10) {
        for (let k = 0; k < offsetCount; k++) {
          r.idx(rigidSize, false);
          r.skip(25);
        }
        morphs.push({ name: mName || mNameEn, type: "other" });
      }
    }
  }

  // Resolver morphs de grupo hacia vértices cuando referencien morphs de vértice
  const resolvedMorphs = [];
  const usedNames = new Set();
  for (const m of morphs) {
    if (!m?.name) continue;
    let offsets = null;
    if (m.type === "vertex" && m.offsets.length > 0) {
      offsets = m.offsets;
    } else if (m.type === "group") {
      const merged = new Map();
      for (const ge of m.groupEntries) {
        const sub = morphs[ge.refIdx];
        if (sub?.type === "vertex" && sub.offsets.length) {
          for (const [vi, dx, dy, dz] of sub.offsets) {
            const cur = merged.get(vi) || [0, 0, 0];
            cur[0] += dx * ge.ratio;
            cur[1] += dy * ge.ratio;
            cur[2] += dz * ge.ratio;
            merged.set(vi, cur);
          }
        }
      }
      if (merged.size > 0) {
        offsets = [];
        for (const [vi, [dx, dy, dz]] of merged.entries()) offsets.push([vi, dx, dy, dz]);
      }
    }
    if (offsets && offsets.length > 0 && !usedNames.has(m.name)) {
      usedNames.add(m.name);
      resolvedMorphs.push({ name: m.name, offsets });
    }
  }

  return {
    name: modelName || modelNameEn || "PMX Avatar",
    positions,
    normals,
    uvs,
    skinIndices,
    skinWeights,
    indices,
    materials,
    bones,
    morphs: resolvedMorphs,
  };
}

function parsePmd(buffer) {
  const r = new BinaryReader(buffer, false);
  const sig = String.fromCharCode(r.u8(), r.u8(), r.u8());
  if (sig !== "Pmd") throw new Error("Archivo PMD inválido (cabecera incorrecta).");
  r.f32(); // version 1.0
  const modelName = r.sjisFixed(20);
  r.sjisFixed(256); // comment

  const vertCount = r.u32();
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const skinIndices = new Uint16Array(vertCount * 4);
  const skinWeights = new Float32Array(vertCount * 4);

  for (let i = 0; i < vertCount; i++) {
    positions[i * 3] = r.f32();
    positions[i * 3 + 1] = r.f32();
    positions[i * 3 + 2] = -r.f32();
    normals[i * 3] = r.f32();
    normals[i * 3 + 1] = r.f32();
    normals[i * 3 + 2] = -r.f32();
    uvs[i * 2] = r.f32();
    uvs[i * 2 + 1] = 1.0 - r.f32();

    const b0 = r.u16();
    const b1 = r.u16();
    const w0 = r.u8() / 100.0;
    const w1 = 1.0 - w0;
    r.skip(1); // edge flag

    skinIndices.set([b0, b1, 0, 0], i * 4);
    skinWeights.set([w0, w1, 0, 0], i * 4);
  }

  const indexCount = r.u32();
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i += 3) {
    const a = r.u16();
    const b = r.u16();
    const c = r.u16();
    indices[i] = a;
    indices[i + 1] = c;
    indices[i + 2] = b;
  }

  const matCount = r.u32();
  const materials = [];
  for (let i = 0; i < matCount; i++) {
    const dr = r.f32();
    const dg = r.f32();
    const db = r.f32();
    const da = r.f32();
    const specPower = r.f32();
    const sr = r.f32();
    const sg = r.f32();
    const sb = r.f32();
    const ar = r.f32();
    const ag = r.f32();
    const ab = r.f32();
    r.skip(1 + 1); // toonIdx, edge
    const surfaceCount = r.u32();
    const texRaw = r.sjisFixed(20);
    let diffRel = "";
    let sphereRel = "";
    let sphereMode = 0;
    if (texRaw) {
      const parts = texRaw.split("*").map((s) => s.trim()).filter(Boolean);
      diffRel = parts.find((p) => !/\.(sph|spa)$/i.test(p)) || parts[0] || "";
      const sph = parts.find((p) => /\.(sph|spa)$/i.test(p));
      if (sph) {
        sphereRel = sph;
        sphereMode = /\.spa$/i.test(sph) ? 2 : 1;
      }
    }
    materials.push({
      name: `pmd_mat_${i}`,
      diffuse: [dr, dg, db, da],
      specular: [sr, sg, sb],
      specularPower: specPower,
      ambient: [ar, ag, ab],
      doubleSided: true,
      textureRel: diffRel,
      sphereRel,
      sphereMode,
      toonRel: "",
      surfaceCount,
    });
  }

  const boneCount = r.u16();
  const bones = [];
  for (let i = 0; i < boneCount; i++) {
    const bName = r.sjisFixed(20);
    const parentRaw = r.i16();
    r.skip(2 + 1 + 2); // tail, type, ikParent
    const bx = r.f32();
    const by = r.f32();
    const bz = -r.f32();
    bones.push({ name: bName || `bone_${i}`, pos: [bx, by, bz], parentIdx: parentRaw });
  }

  // Skip IK section
  if (r.remaining >= 2) {
    const ikCount = r.u16();
    for (let i = 0; i < ikCount; i++) {
      r.skip(4);
      const chainLen = r.u8();
      r.skip(6 + chainLen * 2);
    }
  }

  // Morphs (skin list)
  const resolvedMorphs = [];
  if (r.remaining >= 2) {
    const skinCount = r.u16();
    let baseIndices = null;
    const rawSkins = [];
    for (let i = 0; i < skinCount; i++) {
      const sName = r.sjisFixed(20);
      const sVertCount = r.u32();
      const sType = r.u8();
      const entries = new Array(sVertCount);
      for (let k = 0; k < sVertCount; k++) {
        const idx = r.u32();
        const dx = r.f32();
        const dy = r.f32();
        const dz = -r.f32();
        entries[k] = [idx, dx, dy, dz];
      }
      if (sType === 0) {
        baseIndices = entries.map((e) => e[0]);
      } else {
        rawSkins.push({ name: sName, entries });
      }
    }
    if (baseIndices && baseIndices.length) {
      const seen = new Set();
      for (const sk of rawSkins) {
        if (!sk.name || seen.has(sk.name)) continue;
        seen.add(sk.name);
        const offsets = [];
        for (const [baseSlot, dx, dy, dz] of sk.entries) {
          const realV = baseIndices[baseSlot];
          if (realV !== undefined && realV < vertCount) {
            offsets.push([realV, dx, dy, dz]);
          }
        }
        if (offsets.length) resolvedMorphs.push({ name: sk.name, offsets });
      }
    }
  }

  return {
    name: modelName || "PMD Avatar",
    positions,
    normals,
    uvs,
    skinIndices,
    skinWeights,
    indices,
    materials,
    bones,
    morphs: resolvedMorphs,
  };
}

function buildThreeSceneFromPmxData(parsed, info, modelUrl) {
  const root = new THREE.Group();
  root.name = parsed.name || "MMDModel";

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(parsed.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(parsed.normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(parsed.uvs, 2));
  geometry.setAttribute("skinIndex", new THREE.BufferAttribute(parsed.skinIndices, 4));
  geometry.setAttribute("skinWeight", new THREE.BufferAttribute(parsed.skinWeights, 4));
  geometry.setIndex(new THREE.BufferAttribute(parsed.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  let offset = 0;
  const { loadTex, getDefaultToonGradient, applyToonShadowFromUrl } = buildTextureResolver(info, modelUrl);
  const sharedGradMap = getDefaultToonGradient();
  const threeMaterials = parsed.materials.map((m, idx) => {
    const count = Math.max(0, Math.min(m.surfaceCount, parsed.indices.length - offset));
    geometry.addGroup(offset, count, idx);
    offset += count;

    const map = m.textureRel ? loadTex(m.textureRel) : null;
    const [dr, dg, db, da] = m.diffuse;
    const [ar, ag, ab] = m.ambient || [0.5, 0.5, 0.5];
    const baseCol = new THREE.Color().setRGB(
      Math.min(1, dr * 0.92),
      Math.min(1, dg * 0.92),
      Math.min(1, db * 0.92),
      THREE.SRGBColorSpace
    );
    const ambAvg = (ar + ag + ab) / 3;
    const ambFactor = THREE.MathUtils.clamp(ambAvg > 0.05 ? ambAvg * 0.96 : 0.48, 0.42, 0.56);
    const emissiveCol = new THREE.Color().setRGB(
      Math.min(1, dr * 0.98),
      Math.min(1, dg * 0.92),
      Math.min(1, db * 0.94),
      THREE.SRGBColorSpace
    );
    const hasAlphaTex = Boolean(map && !/\.(jpe?g|bmp)$/i.test(m.textureRel || ""));
    const opacity = Number.isFinite(da) ? Math.max(0, Math.min(1, da)) : 1.0;
    const isHidden = opacity <= 0.005;
    const isTranslucent = !isHidden && opacity < 0.99;

    const mat = new THREE.MeshToonMaterial({
      name: m.name,
      map,
      color: baseCol,
      gradientMap: sharedGradMap,
      emissive: emissiveCol,
      emissiveMap: map,
      emissiveIntensity: ambFactor,
      opacity,
      visible: !isHidden,
      transparent: isHidden || isTranslucent,
      depthWrite: !isHidden && !isTranslucent,
      alphaTest: isTranslucent ? 0.02 : (hasAlphaTex ? 0.35 : 0.0),
      side: m.doubleSided || hasAlphaTex ? THREE.DoubleSide : THREE.FrontSide,
    });
    if (m.toonRel && !isHidden) {
      applyToonShadowFromUrl(m.toonRel, mat, [dr, dg, db], ambFactor);
    }
    return mat;
  });

  // Priorizar morphs faciales/visemas dentro del limite seguro WebGL (48)
  const MAX_MORPHS = 48;
  const priorityRx = /あ|い|う|え|お|まばたき|ウィンク|笑い|にっこり|怒|哀|困|びっくり|照|じと|はぅ|星|瞳|にやり|口|blink|eye|mouth|smile|angry|sad|joy|aa|ih|ou|ee|oh|vrc/i;
  const orderedMorphs = [...parsed.morphs].sort((a, b) => {
    const pa = priorityRx.test(a.name) ? 0 : 1;
    const pb = priorityRx.test(b.name) ? 0 : 1;
    return pa - pb;
  }).slice(0, MAX_MORPHS);

  const morphTargetsPos = [];
  const morphDict = {};
  const vertLen = parsed.positions.length;
  for (const morph of orderedMorphs) {
    const targetArr = new Float32Array(parsed.positions);
    for (const [vi, dx, dy, dz] of morph.offsets) {
      const baseIdx = vi * 3;
      if (baseIdx + 2 < vertLen) {
        targetArr[baseIdx] += dx;
        targetArr[baseIdx + 1] += dy;
        targetArr[baseIdx + 2] += dz;
      }
    }
    const attr = new THREE.BufferAttribute(targetArr, 3);
    attr.name = morph.name;
    morphDict[morph.name] = morphTargetsPos.length;
    morphTargetsPos.push(attr);
  }
  if (morphTargetsPos.length > 0) {
    geometry.morphAttributes.position = morphTargetsPos;
    geometry.morphTargetsRelative = false;
  }

  // Jerarquía de huesos Three.js
  const bones = parsed.bones.map((b) => {
    const bone = new THREE.Bone();
    bone.name = b.name;
    return bone;
  });

  for (let i = 0; i < parsed.bones.length; i++) {
    const cur = parsed.bones[i];
    const pIdx = cur.parentIdx;
    if (pIdx >= 0 && pIdx < bones.length && pIdx !== i) {
      const pPos = parsed.bones[pIdx].pos;
      bones[i].position.set(
        cur.pos[0] - pPos[0],
        cur.pos[1] - pPos[1],
        cur.pos[2] - pPos[2]
      );
      bones[pIdx].add(bones[i]);
    } else {
      bones[i].position.set(cur.pos[0], cur.pos[1], cur.pos[2]);
      root.add(bones[i]);
    }
  }

  const mesh = new THREE.SkinnedMesh(geometry, threeMaterials.length === 1 ? threeMaterials[0] : threeMaterials);
  mesh.name = parsed.name || "MMDMesh";
  mesh.frustumCulled = false;

  if (morphTargetsPos.length > 0) {
    mesh.updateMorphTargets();
  }

  root.add(mesh);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);

  // Registrar vínculos appendRotate / appendTranslate (huesos D,捩,補助,肩C de MMD) en orden de deformación
  const appendLinks = [];
  for (let i = 0; i < parsed.bones.length; i++) {
    const bMeta = parsed.bones[i];
    if (!bMeta.appendRotate && !bMeta.appendTranslate) continue;
    const pIdx = bMeta.appendParentIdx;
    if (pIdx === undefined || pIdx < 0 || pIdx >= bones.length || pIdx === i) continue;
    if (!bMeta.appendRatio) continue;
    appendLinks.push({
      boneIdx: i,
      deformLayer: bMeta.deformLayer || 0,
      bone: bones[i],
      parentBone: bones[pIdx],
      ratio: bMeta.appendRatio,
      appendRotate: Boolean(bMeta.appendRotate),
      appendTranslate: Boolean(bMeta.appendTranslate),
      restQuat: bones[i].quaternion.clone(),
      restPos: bones[i].position.clone(),
      parentRestQuatInv: bones[pIdx].quaternion.clone().invert(),
      parentRestPos: bones[pIdx].position.clone(),
    });
  }
  appendLinks.sort((a, b) => (a.deformLayer - b.deformLayer) || (a.boneIdx - b.boneIdx));
  if (appendLinks.length > 0) {
    root.userData.mmdAppendLinks = appendLinks;
  }

  return root;
}

export async function loadPmxOrPmdModel(url, info = {}) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`No se pudo leer el archivo MMD (${resp.status}).`);
  }
  const buffer = await resp.arrayBuffer();
  const view = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const head = String.fromCharCode(...view);
  let parsed;
  if (head === "PMX ") {
    parsed = parsePmx(buffer);
  } else if (head.startsWith("Pmd")) {
    parsed = parsePmd(buffer);
  } else {
    throw new Error("El archivo no tiene firma binaria PMX ni PMD válida.");
  }
  return buildThreeSceneFromPmxData(parsed, info, url);
}
