/**
 * Tablas de alias de expresiones faciales y detección de capacidades del VRM.
 *
 * Cada modelo VRM nombra sus expresiones de forma distinta (VRM 1.0, VRM 0.0,
 * VRoid, Unity rigs). Este módulo resuelve el nombre real de cada expresión
 * canónica una sola vez al cargar el avatar y expone qué canales existen
 * realmente (por ejemplo, si el modelo tiene cejas o no).
 */

export const EXPRESSION_ALIASES = {
  happy: ["happy", "joy", "smile", "f_joy", "f_smile", "happy_1", "joy_1", "Fcl_MTH_Smile"],
  sad: ["sad", "sorrow", "disappointed", "f_sorrow", "Fcl_BRW_Sorrow"],
  angry: ["angry", "anger", "f_angry", "pout", "Fcl_MTH_Angry"],
  relaxed: ["relaxed", "fun", "calm", "gentle", "f_fun", "Fcl_MTH_Fun"],
  surprised: ["surprised", "surprise", "shock", "f_surprised", "wide_eyes", "Fcl_MTH_Surprised"],
  neutral: ["neutral"],
  blink: ["blink", "eye_close", "close_both", "f_blink", "Fcl_EYE_Close", "Fcl_EYE_Blink"],
  blinkLeft: ["blinkLeft", "blink_l", "wink", "eye_close_l", "f_blink_l", "Fcl_EYE_Close_L"],
  blinkRight: ["blinkRight", "blink_r", "wink2", "eye_close_r", "f_blink_r", "Fcl_EYE_Close_R"],
  blush: ["blush", "cheeks", "cheek", "shy", "embarrassed", "f_blush", "blushing"],
  aa: ["aa", "a", "mouth_a", "f_a", "Fcl_MTH_A", "A"],
  ih: ["ih", "i", "mouth_i", "f_i", "Fcl_MTH_I", "I"],
  ou: ["ou", "u", "mouth_u", "f_u", "Fcl_MTH_U", "U"],
  ee: ["ee", "e", "mouth_e", "f_e", "Fcl_MTH_E", "E"],
  oh: ["oh", "o", "mouth_o", "f_o", "Fcl_MTH_O", "O"],
};

/**
 * Cejas: canal imprescindible para que un rostro no se lea como una máscara.
 * VRM 1.0 las define como grupos de expresión independientes; VRoid usa
 * nombres propios (Fcl_BRW_*).
 */
export const BROW_ALIASES = {
  browInnerUp: [
    "browInnerUp",
    "brow_inner_up",
    "innerBrowUp",
    "眉内",
    "Fcl_BRW_InnerUp",
    "f_browinnerup",
    "browUp",
  ],
  browDown: [
    "browDown",
    "brow_down",
    "browLower",
    "眉下",
    "Fcl_BRW_Down",
    "f_browdown",
    "angryBrow",
  ],
  browOuterUpLeft: [
    "browOuterUpLeft",
    "brow_outer_up_left",
    "outerBrowUpLeft",
    "Fcl_BRW_S_up",
    "Fcl_BRW_OuterUp_L",
    "f_browouterup_l",
  ],
  browOuterUpRight: [
    "browOuterUpRight",
    "brow_outer_up_right",
    "outerBrowUpRight",
    "Fcl_BRW_S_up2",
    "Fcl_BRW_OuterUp_R",
    "f_browouterup_r",
  ],
};

/**
 * Canales que el motor facial necesita conocer para degradar con elegancia
 * cuando el modelo no soporta una expresión concreta.
 */
export const CORE_CHANNELS = [
  "happy",
  "sad",
  "angry",
  "relaxed",
  "surprised",
  "blush",
  "blink",
  "blinkLeft",
  "blinkRight",
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
];

export const BROW_CHANNELS = Object.keys(BROW_ALIASES);

function normalizeName(name) {
  return String(name || "").toLowerCase();
}

/**
 * Resuelve el nombre real de una expresión canónica dentro de un modelo.
 */
function resolveAlias(modelNames, aliases) {
  const lower = modelNames.map(normalizeName);
  for (const alias of aliases) {
    const idx = lower.indexOf(normalizeName(alias));
    if (idx !== -1) return modelNames[idx];
  }
  // Segundo intento: coincidencia por Inclusion (modelos con sufijo/numero)
  for (const alias of aliases) {
    const a = normalizeName(alias);
    if (a.length < 4) continue;
    for (let i = 0; i < lower.length; i++) {
      if (lower[i].includes(a)) return modelNames[i];
    }
  }
  return null;
}

/**
 * Devuelve el mapa { canalCanónico: nombreRealEnElModelo }.
 */
export function resolveExpressionNames(vrm) {
  const resolved = {};
  const expressions = vrm?.expressionManager?.expressions;
  if (!expressions || expressions.length === 0) return resolved;

  const modelNames = expressions.map((e) => e.expressionName).filter(Boolean);

  for (const [canonical, aliases] of Object.entries(EXPRESSION_ALIASES)) {
    const found = resolveAlias(modelNames, aliases);
    if (found) resolved[canonical] = found;
  }

  for (const [canonical, aliases] of Object.entries(BROW_ALIASES)) {
    const found = resolveAlias(modelNames, aliases);
    if (found) resolved[canonical] = found;
  }

  return resolved;
}

/**
 * Capacidades faciales reales del avatar.
 */
export function detectFaceCapabilities(vrm) {
  const resolved = resolveExpressionNames(vrm);
  const caps = {
    hasBrow: false,
    hasBrowInnerUp: false,
    hasBrowDown: false,
    hasBrowOuterUp: false,
    hasBlink: false,
    hasBlinkLeft: false,
    hasBlinkRight: false,
    hasMouth: false,
    hasHappy: false,
    resolved,
  };

  for (const channel of CORE_CHANNELS) {
    if (resolved[channel]) caps[`has_${channel}`] = true;
  }

  caps.hasBrowInnerUp = Boolean(resolved.browInnerUp);
  caps.hasBrowDown = Boolean(resolved.browDown);
  caps.hasBrowOuterUp = Boolean(resolved.browOuterUpLeft || resolved.browOuterUpRight);
  caps.hasBrow = caps.hasBrowInnerUp || caps.hasBrowDown || caps.hasBrowOuterUp;
  caps.hasBlink = Boolean(resolved.blink);
  caps.hasBlinkLeft = Boolean(resolved.blinkLeft);
  caps.hasBlinkRight = Boolean(resolved.blinkRight);
  caps.hasMouth = Boolean(resolved.aa || resolved.ih || resolved.ou || resolved.ee || resolved.oh);
  caps.hasHappy = Boolean(resolved.happy);

  return caps;
}
