// Configuración mínima y reproducible para la auditoría estática de Fase 1.
// No se instala en el proyecto: vive bajo audit/ y se pasa con --config.
export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/vendor/**",
      "**/animations/**",
      "**/*.min.js",
    ],
  },
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
    },
    rules: {
      "no-unused-vars": ["warn", { args: "none", caughtErrors: "none" }],
      "no-constant-condition": ["warn", { checkLoops: false }],
      "no-dupe-keys": "error",
      "no-dupe-args": "error",
      "no-unreachable": "warn",
      "no-empty": ["warn", { allowEmptyCatch: false }],
      "no-fallthrough": "warn",
      "no-self-assign": "warn",
      "no-useless-escape": "warn",
      "no-prototype-builtins": "warn",
      "valid-typeof": "error",
      "use-isnan": "error",
      "no-compare-neg-zero": "error",
    },
  },
];
