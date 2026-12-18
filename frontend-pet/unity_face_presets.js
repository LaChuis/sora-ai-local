const fs = require("fs");
const path = require("path");

function findAnimationFiles(dir, depth = 0, maxDepth = 8) {
  if (!dir || depth > maxDepth) return [];
  const files = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...findAnimationFiles(full, depth + 1, maxDepth));
      } else if (entry.name.toLowerCase().endsWith(".anim")) {
        files.push(full);
      }
    }
  } catch {}
  return files;
}

function parseUnityFacialPresets(searchRoot, modelPath) {
  const modelBase = path.basename(modelPath, path.extname(modelPath)).toLowerCase();
  const facialFiles = findAnimationFiles(searchRoot).filter((file) =>
    /[\\/]animation[\\/](facial|expression)[\\/]/i.test(file)
  );
  const matchingFiles = facialFiles.filter((file) => file.toLowerCase().includes(modelBase));
  const animationDirs = new Set(facialFiles.map((file) => path.dirname(file).toLowerCase()));
  const selectedFiles = matchingFiles.length
    ? matchingFiles
    : animationDirs.size === 1
    ? facialFiles
    : [];

  const presets = [];
  for (const file of selectedFiles) {
    try {
      const source = fs.readFileSync(file, "utf8");
      const nameMatch = source.match(/^\s*m_Name:\s*(.+)$/m);
      const clipName = (nameMatch?.[1] || path.basename(file, ".anim")).trim();
      const lines = source.split(/\r?\n/);
      const curveStart = lines.findIndex((line) => line.trim() === "m_FloatCurves:");
      if (curveStart < 0) continue;

      const curves = [];
      let currentCurve = null;
      for (let i = curveStart + 1; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith("m_PPtrCurves:") || trimmed.startsWith("m_SampleRate:")) break;
        if (line.startsWith("  - curve:")) {
          if (currentCurve) curves.push(currentCurve);
          currentCurve = [line];
        } else if (currentCurve) {
          currentCurve.push(line);
        }
      }
      if (currentCurve) curves.push(currentCurve);

      const parameters = {};
      for (const curve of curves) {
        const attrLine = curve.find((line) => line.trim().startsWith("attribute:"));
        if (!attrLine) continue;
        let attribute = attrLine.trim().slice("attribute:".length).trim();
        if (attribute.startsWith('"') && attribute.endsWith('"')) {
          try { attribute = JSON.parse(attribute); } catch {}
        }
        if (!attribute.startsWith("blendShape.")) continue;

        // Unity facial presets are one-frame blendshape poses. Dynamic blink
        // and lip clips remain driven by the live facial/audio controllers.
        const values = [];
        for (let i = 0; i < curve.length - 1; i++) {
          if (!curve[i].trim().startsWith("time:")) continue;
          const valueLine = curve[i + 1].trim();
          if (valueLine.startsWith("value:")) {
            values.push(Number(valueLine.slice("value:".length).trim()));
          }
        }
        if (values.length !== 1) continue;

        const shapeName = attribute.slice("blendShape.".length).trim();
        if (shapeName && Number.isFinite(values[0])) {
          parameters[shapeName] = Math.min(1, Math.max(0, values[0] / 100));
        }
      }

      if (Object.keys(parameters).length > 0) {
        presets.push({ name: clipName, file: path.basename(file), parameters });
      }
    } catch {}
  }
  return presets;
}

module.exports = parseUnityFacialPresets;
