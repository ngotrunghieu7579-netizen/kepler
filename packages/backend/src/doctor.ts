import { createRequire } from "node:module";
import { openConnection } from "./db/connection.js";
import { resolveDataDir } from "./db/paths.js";
import { embed, isModelPresent, MODEL_DIMENSIONS } from "./embed/model.js";

export interface DoctorReport {
  dataDir: string;
  node: string;
  electron: string | null;
  sqlite: string;
  sqliteVec: string;
  keyring: "ok" | string;
  embedding: {
    loads: boolean;
    error?: string;
    skipped?: boolean;
    model?: { present: boolean; ok: boolean; error?: string };
  };
}

export interface DoctorOptions {
  dataDir?: string;
  /** Write, read back and delete a throwaway credential. Default true; the app passes false. */
  keyring?: boolean;
  /** Import the embedding library and start its ONNX backend. Default true; the app passes false. */
  embedding?: boolean;
}

/** Proves the native pieces load in this runtime. Writes nothing to the data folder. */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const db = openConnection(":memory:");
  const { sqlite, vec } = db
    .prepare("select sqlite_version() as sqlite, vec_version() as vec")
    .get() as { sqlite: string; vec: string };
  db.close();

  return {
    dataDir: options.dataDir ?? resolveDataDir(),
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    sqlite,
    sqliteVec: vec,
    keyring: options.keyring === false ? "skipped" : probeKeyring(),
    embedding:
      options.embedding === false
        ? { loads: false, skipped: true }
        : await probeEmbedding(options.dataDir ?? resolveDataDir()),
  };
}

/**
 * Loads the embedding library by dynamic import only (the hook fast path must never pull it in)
 * and checks that the ONNX runtime backend initializes. Downloads nothing.
 */
async function probeEmbedding(dataDir: string): Promise<DoctorReport["embedding"]> {
  try {
    const { env } = await import("@huggingface/transformers");
    const backends = (env as { backends?: { onnx?: unknown } }).backends;
    // Touching the onnx backend object loads onnxruntime-node (or -web) for real.
    if (!backends?.onnx) return { loads: false, error: "the ONNX backend did not initialize" };
    return { loads: true, model: await probeModel(dataDir) };
  } catch (error) {
    return { loads: false, error: (error as Error).message };
  }
}

/** With the model on disk, runs one real tiny embed (so an onnxruntime ABI mismatch shows up). Never downloads. */
async function probeModel(
  dataDir: string,
): Promise<{ present: boolean; ok: boolean; error?: string }> {
  if (!isModelPresent(dataDir)) return { present: false, ok: false };
  try {
    const [v] = await embed(dataDir, ["doctor"], "query");
    return v?.length === MODEL_DIMENSIONS
      ? { present: true, ok: true }
      : { present: true, ok: false, error: `unexpected vector length ${v?.length}` };
  } catch (error) {
    return { present: true, ok: false, error: (error as Error).message };
  }
}

/** Writes, reads back and deletes a throwaway credential. The real API key is never touched. */
function probeKeyring(): string {
  // Loaded only here, so a keyring that fails to load can't break anything else that imports this file.
  let Entry: typeof import("@napi-rs/keyring").Entry;
  try {
    ({ Entry } = createRequire(import.meta.url)(
      "@napi-rs/keyring",
    ) as typeof import("@napi-rs/keyring"));
  } catch (error) {
    return `failed to load: ${(error as Error).message}`;
  }
  const entry = new Entry("Memento (doctor probe)", "probe");
  const value = `probe-${process.pid}-${Date.now()}`;
  try {
    entry.setPassword(value);
    const read = entry.getPassword();
    return read === value ? "ok" : "read back a different value";
  } catch (error) {
    return `failed: ${(error as Error).message}`;
  } finally {
    try {
      entry.deletePassword();
    } catch {
      // Nothing to clean up.
    }
  }
}

export function formatDoctor(r: DoctorReport): string {
  return [
    `Data folder:  ${r.dataDir}`,
    `Node:         ${r.node}${r.electron ? ` (Electron ${r.electron})` : ""}`,
    `SQLite:       ${r.sqlite}`,
    `sqlite-vec:   ${r.sqliteVec}`,
    `Keyring:      ${r.keyring}`,
    `Embedding:    ${
      r.embedding.skipped
        ? "skipped"
        : r.embedding.loads
          ? "ok"
          : `failed: ${r.embedding.error ?? "unknown"}`
    }`,
    `Model:        ${
      !r.embedding.model
        ? "skipped"
        : !r.embedding.model.present
          ? "not downloaded (run: kepler model download)"
          : r.embedding.model.ok
            ? "ok"
            : `failed: ${r.embedding.model.error ?? "unknown"}`
    }`,
  ].join("\n");
}
