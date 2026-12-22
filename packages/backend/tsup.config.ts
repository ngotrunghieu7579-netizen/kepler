import { defineConfig } from "tsup";

export default defineConfig({
  entry: { kepler: "src/cli/kepler.ts", host: "src/host/index.ts" },
  format: ["esm"],
  platform: "node",
  target: "node24",
  splitting: true,
  sourcemap: true,
  metafile: true,
  clean: true,
  // The three AI SDKs are devDependencies on purpose: that makes tsup bundle them into chunks loaded only
  // by a call, instead of shipping about 2,500 more files. Some of Google's own packages are CommonJS and
  // call require("child_process") and the like, which an ES module doesn't have: this gives them one.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  // Native modules load their binaries relative to their own package: never bundle them.
  loader: { ".sql": "text" },
  external: [
    "better-sqlite3",
    "sqlite-vec",
    "@napi-rs/keyring",
    "@huggingface/transformers",
    "onnxruntime-node",
    "sharp",
  ],
});
