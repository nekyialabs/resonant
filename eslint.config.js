// Lint rules for Resonant. `npm run lint` checks everything; CI checks the files a pull request
// changes (scripts/lint-changed.mjs), so older code is only held to these rules when it is touched.
//
// Errors are real problems (a hook called conditionally, an unused import). Warnings are
// worth a look but don't block a merge.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "playwright-report/**", "test-results/**", ".cache/**", "data/**", "web/public/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "warn" },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
      "@typescript-eslint/no-explicit-any": "warn",
      "no-empty": ["error", { allowEmptyCatch: true }],
      // Short statements like `ok && run()` and `if (x) (a(), b())` are part of the house style.
      "@typescript-eslint/no-unused-expressions": "off",
      // Resonant strips terminal colour codes and control characters on purpose.
      "no-control-regex": "off",
      "preserve-caught-error": "warn",
      "no-useless-assignment": "warn",
    },
  },
  // The server, scripts and tests run in Node.
  {
    files: ["server/**/*.ts", "test/**/*.{ts,mjs}", "scripts/**/*.{js,mjs}", "*.{js,mjs,cjs,ts}", "voice/*.cjs"],
    languageOptions: { globals: { ...globals.node } },
  },
  // The page runs in the browser, with React.
  {
    files: ["web/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  // Page tests send code into the browser with page.evaluate.
  {
    files: ["test/e2e/**/*.ts"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
