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
