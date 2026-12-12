import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["dist/", "node_modules/", "static/schema/"] },
  js.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    // Serialised and run inside the page by the layout suite (see its header).
    files: ["lib/page-audit.mjs"],
    languageOptions: { globals: globals.browser },
  },
  {
    // Shipped to the browser as-is; the playground's validator is bundled at build time.
    files: ["static/**/*.js"],
    languageOptions: { sourceType: "module", globals: globals.browser },
  },
  {
    // An empty catch is how this code says "absent is fine": probing for a Chrome binary,
    // and localStorage that a private window refuses.
    rules: { "no-empty": ["error", { allowEmptyCatch: true }] },
  },
];
