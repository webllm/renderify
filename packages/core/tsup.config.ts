import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    core: "src/index.ts",
    "llm-defaults": "src/llm-defaults.ts",
  },
  format: ["esm", "cjs"],
  dts: {
    compilerOptions: {
      composite: false,
      ignoreDeprecations: "6.0",
      paths: {},
    },
  },
  clean: true,
  sourcemap: true,
  target: "es2022",
  splitting: false,
  platform: "neutral",
  external: [
    /^@renderify\//,
    "es-module-lexer",
    "preact",
    "preact-render-to-string",
  ],
  outExtension({ format }) {
    return {
      js: format === "esm" ? ".mjs" : ".cjs",
    };
  },
});
