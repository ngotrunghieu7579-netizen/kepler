// The local embedding model. The library is loaded by dynamic import only: the hook fast path
// must never reach transformers, onnxruntime-node or sharp. Nothing here downloads except downloadModel.
import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { appendLog } from "../logs.js";

export const MODEL_ID = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
export const MODEL_DTYPE = "q8";
export const MODEL_DIMENSIONS = 384;
export const MODEL_SOURCE = `https://huggingface.co/${MODEL_ID}`;
/** Rough download size for the confirmation prompt; the real size is logged after the download. */
export const MODEL_APPROX_MB = 130;

export type EmbedRole = "query" | "passage";
export type Embedder = (
  dataDir: string,
  texts: string[],
  role: EmbedRole,
) => Promise<Float32Array[]>;

export function modelDir(dataDir: string): string {
  return join(dataDir, "models");
}

const FILES = ["config.json", "tokenizer.json", join("onnx", "model_quantized.onnx")];

/** True when every file the q8 pipeline needs is in the cache, and no download of it is unfinished. */
export function isModelPresent(dataDir: string): boolean {
  const base = modelFilesDir(dataDir);
  return !existsSync(join(base, PARTIAL_FILE)) && FILES.every((f) => existsSync(join(base, f)));
}

/**
 * Written before a download starts and removed only once its manifest is written. Downloads now
 * start by themselves, so quitting Memento (or the installer) mid-download is ordinary: a folder
 * that still holds this file is a cut-off download, whatever its files look like.
 */
const PARTIAL_FILE = "kepler-downloading";
const unfinished = (dataDir: string) => existsSync(join(modelFilesDir(dataDir), PARTIAL_FILE));

/** Where the model's own files are: <dataDir>\models\Xenova\<model>. */
export function modelFilesDir(dataDir: string): string {
  return join(modelDir(dataDir), ...MODEL_ID.split("/"));
}

const MANIFEST_FILE = "kepler-manifest.json";

/** "ok": the files are there and match what was downloaded. "missing": nothing usable is on disk. "corrupt": files are there but cut short or changed. */
export type ModelHealth = "ok" | "missing" | "corrupt";

interface Manifest {
  files: Record<string, { size: number; sha256: string }>;
}

/** Every file under `dir` except the manifest, as '/'-separated relative paths. */
function listModelFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name !== MANIFEST_FILE && entry.name !== PARTIAL_FILE) {
        out.push(relative(dir, full).split(sep).join("/"));
      }
    }
  };
  walk(dir);
  return out.sort();
}

function sha256Of(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * Records the size and SHA-256 of every model file, so a later cut-short or changed file can be
 * told apart from a good one. Written after a download, never by a check.
 */
export function writeModelManifest(dataDir: string): void {
  const dir = modelFilesDir(dataDir);
  const files: Manifest["files"] = {};
  for (const name of listModelFiles(dir)) {
    const file = join(dir, ...name.split("/"));
    files[name] = { size: statSync(file).size, sha256: sha256Of(file) };
  }
  const target = join(dir, MANIFEST_FILE);
  const tmp = `${target}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify({ files } satisfies Manifest, null, 2)}
`,
  );
  renameSync(tmp, target);
}

/**
 * Checks the model on disk: size and SHA-256 of each file against the manifest written at
 * download time. A model downloaded before manifests existed has none; it passes when its files
 * are non-empty and the JSON ones parse (a cut-short .onnx file cannot be told from a good one
 * then, and `kepler model download --force` fixes that). Reads every byte of the model, about 120 MB.
 */
export function verifyModel(dataDir: string): ModelHealth {
  if (unfinished(dataDir)) return "corrupt";
  if (!isModelPresent(dataDir)) return "missing";
  const dir = modelFilesDir(dataDir);
  try {
    const raw = existsSync(join(dir, MANIFEST_FILE))
      ? readFileSync(join(dir, MANIFEST_FILE), "utf8")
      : null;
    if (raw === null) {
      for (const f of FILES) {
        const file = join(dir, f);
        if (statSync(file).size === 0) return "corrupt";
        if (f.endsWith(".json")) JSON.parse(readFileSync(file, "utf8"));
      }
      return "ok";
    }
    const manifest = JSON.parse(raw) as Manifest;
    for (const f of FILES) {
      if (!manifest.files[f.split(sep).join("/")]) return "corrupt";
    }
    for (const [name, expected] of Object.entries(manifest.files)) {
      const file = join(dir, ...name.split("/"));
      if (!existsSync(file)) return "corrupt";
      if (statSync(file).size !== expected.size) return "corrupt";
      if (sha256Of(file) !== expected.sha256) return "corrupt";
    }
    return "ok";
  } catch {
    return "corrupt";
  }
}

/** SHA-256 of a file, read as a stream: the event loop keeps turning between chunks. */
function sha256OfAsync(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file, { highWaterMark: 1 << 20 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** writeModelManifest without blocking the event loop (the app host's download). */
export async function writeModelManifestAsync(dataDir: string): Promise<void> {
  const dir = modelFilesDir(dataDir);
  const files: Manifest["files"] = {};
  for (const name of listModelFiles(dir)) {
    const file = join(dir, ...name.split("/"));
    files[name] = { size: (await stat(file)).size, sha256: await sha256OfAsync(file) };
  }
  const target = join(dir, MANIFEST_FILE);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ files } satisfies Manifest, null, 2)}\n`);
  renameSync(tmp, target);
  verified.delete(dataDir);
}

/** The last check per data folder, kept while no model file's size or time changes. */
const verified = new Map<string, { key: string; health: ModelHealth }>();

function fingerprint(dataDir: string): string {
  const dir = modelFilesDir(dataDir);
  const parts: string[] = [];
  for (const name of [...listModelFiles(dir), MANIFEST_FILE]) {
    try {
      const s = statSync(join(dir, ...name.split("/")));
      parts.push(`${name}:${s.size}:${s.mtimeMs}`);
    } catch {
      parts.push(`${name}:-`);
    }
  }
  return parts.join("|");
}

/**
 * verifyModel for the app host (G-11): streams the hashes, so other calls are answered meanwhile,
 * and remembers the answer until a file's size or time changes, so opening Settings again is instant.
 */
export async function verifyModelAsync(dataDir: string): Promise<ModelHealth> {
  if (unfinished(dataDir)) return "corrupt";
  if (!isModelPresent(dataDir)) return "missing";
  const key = fingerprint(dataDir);
  const known = verified.get(dataDir);
  if (known?.key === key) return known.health;
  const dir = modelFilesDir(dataDir);
  let health: ModelHealth = "ok";
  try {
    if (!existsSync(join(dir, MANIFEST_FILE))) {
      health = verifyModel(dataDir); // no manifest: only sizes and small JSON files are read
    } else {
      const manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8")) as Manifest;
      if (FILES.some((f) => !manifest.files[f.split(sep).join("/")])) health = "corrupt";
      for (const [name, expected] of Object.entries(manifest.files)) {
        if (health !== "ok") break;
        const file = join(dir, ...name.split("/"));
        if (!existsSync(file) || statSync(file).size !== expected.size) health = "corrupt";
        else if ((await sha256OfAsync(file)) !== expected.sha256) health = "corrupt";
      }
    }
  } catch {
    health = "corrupt";
  }
  verified.set(dataDir, { key, health });
  return health;
}

/**
 * One sentence for a failed download (G-20): offline, the disk full, blocked on the way, or
 * cancelled. Anything else keeps a short form of the library's message.
 */
export function downloadErrorSentence(error: unknown): string {
  const e = error as { name?: string; code?: string; message?: string; cause?: { code?: string } };
  const text = `${e?.message ?? String(error)} ${e?.code ?? ""} ${e?.cause?.code ?? ""}`;
  if (e?.name === "AbortError" || /aborted|cancel/i.test(text))
    return "The download was cancelled.";
  if (/ENOSPC|no space/i.test(text)) {
    return "The disk is full. Free about 150 MB, then try again.";
  }
  if (/\b(401|403|407)\b|proxy|forbidden|certificate|self[- ]signed|CERT_/i.test(text)) {
    return "The download was blocked on the way, perhaps by a proxy or firewall. Try again on another network.";
  }
  if (
    /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|network|socket/i.test(
      text,
    )
  ) {
    return "Memento couldn't reach Hugging Face. Check your connection, then try again.";
  }
  return `The download didn't finish (${(e?.message ?? String(error)).slice(0, 160)}). Try again.`;
}

/** Deletes the model's files (not other models, not the rest of the data folder). Used before a forced download. */
export function removeModelFiles(dataDir: string): void {
  rmSync(modelFilesDir(dataDir), { recursive: true, force: true });
}

let override: Embedder | null = null;
let overrideLoaded = true;

/**
 * Tests inject a fake embedder (and with one set, the model counts as present). Pass null to undo.
 * `loaded: false` makes it count as not yet loaded in this process, as a real model is before its first use.
 */
export function setEmbedderForTests(fn: Embedder | null, { loaded = true } = {}): void {
  override = fn;
  overrideLoaded = loaded;
}

/** Whether embed() can run: a real model on disk, or a test embedder. */
export function embedderAvailable(dataDir: string): boolean {
  return override !== null || isModelPresent(dataDir);
}

type Extractor = (
  text: string[],
  options: { pooling: "mean"; normalize: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

let cached: { dataDir: string; extractor: Promise<Extractor>; ready: boolean } | null = null;

/** Whether embed() would answer without loading the model first: it is already loaded in this process. */
export function embedderLoaded(dataDir: string): boolean {
  if (override) return overrideLoaded;
  return cached?.dataDir === dataDir && cached.ready;
}

async function configure(dataDir: string, remote: boolean) {
  const lib = await import("@huggingface/transformers");
  lib.env.cacheDir = modelDir(dataDir);
  lib.env.localModelPath = modelDir(dataDir);
  lib.env.allowRemoteModels = remote;
  return lib;
}

const BATCH = 8;

/**
 * Embeds texts (mean pooling, normalized, 384 numbers each). This model takes no query/passage
 * prefixes, so `role` doesn't change the text; it stays in the signature for models that do.
 * Loads lazily, once per process, and never touches the network.
 */
export async function embed(
  dataDir: string,
  texts: string[],
  role: EmbedRole,
): Promise<Float32Array[]> {
  if (override) return override(dataDir, texts, role);
  if (!cached || cached.dataDir !== dataDir) {
    const extractor = (async () => {
      const lib = await configure(dataDir, false);
      return (await lib.pipeline("feature-extraction", MODEL_ID, {
        dtype: MODEL_DTYPE,
      })) as unknown as Extractor;
    })();
    const entry = { dataDir, extractor, ready: false };
    extractor.then(
      () => {
        entry.ready = true;
      },
      () => {
        if (cached === entry) cached = null; // let the next call retry
      },
    );
    cached = entry;
  }
  const run = await cached.extractor;
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const result = await run(texts.slice(i, i + BATCH), { pooling: "mean", normalize: true });
    const dim = result.dims[result.dims.length - 1] as number;
    const count = result.dims[0] as number;
    for (let j = 0; j < count; j++)
      out.push(Float32Array.from(result.data.subarray(j * dim, (j + 1) * dim)));
  }
  return out;
}

/** Loads the model in this process if its files are on disk. Never downloads; does nothing without them. */
export async function warmEmbedder(dataDir: string): Promise<void> {
  if (!isModelPresent(dataDir)) return;
  await embed(dataDir, ["warm up"], "passage");
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const s = statSync(join(dir, name));
    total += s.isDirectory() ? dirSizeBytes(join(dir, name)) : s.size;
  }
  return total;
}

/** How far a download is: bytes of the files started so far. */
export interface DownloadProgress {
  loaded: number;
  total: number;
}

export interface DownloadOptions {
  onProgress?: (progress: DownloadProgress) => void;
  /** Aborts the transfer (Cancel). */
  signal?: AbortSignal;
}

/**
 * Fetches the model into <dataDir>/models. The only place remote fetching is turned on; the
 * source and the downloaded size go to logs/network.log. Reports progress, can be aborted, and
 * hashes the files for the manifest without blocking the event loop.
 */
export async function downloadModel(dataDir: string, options: DownloadOptions = {}): Promise<void> {
  appendLog(dataDir, "network.log", `model download start: ${MODEL_SOURCE} (dtype ${MODEL_DTYPE})`);
  cached = null;
  mkdirSync(modelFilesDir(dataDir), { recursive: true });
  writeFileSync(join(modelFilesDir(dataDir), PARTIAL_FILE), "");
  const lib = await configure(dataDir, true);
  const plainFetch = lib.env.fetch;
  const files = new Map<string, DownloadProgress>();
  try {
    if (options.signal) {
      const signal = options.signal;
      lib.env.fetch = (input: string | URL, init?: Record<string, unknown>) =>
        plainFetch(input, { ...(init ?? {}), signal });
    }
    const extractor = await lib.pipeline("feature-extraction", MODEL_ID, {
      dtype: MODEL_DTYPE,
      progress_callback: (event: unknown) => {
        const e = event as { status?: string; file?: string; loaded?: number; total?: number };
        if (e.status !== "progress" || !e.file || !options.onProgress) return;
        files.set(e.file, { loaded: e.loaded ?? 0, total: e.total ?? 0 });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        options.onProgress({ loaded, total });
      },
    });
    await extractor.dispose();
    options.signal?.throwIfAborted();
  } catch (error) {
    appendLog(
      dataDir,
      "network.log",
      `model download failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw error;
  } finally {
    lib.env.allowRemoteModels = false;
    lib.env.fetch = plainFetch;
  }
  const dir = modelFilesDir(dataDir);
  await writeModelManifestAsync(dataDir);
  rmSync(join(dir, PARTIAL_FILE), { force: true });
  verified.delete(dataDir);
  const mb = (dirSizeBytes(dir) / 1024 / 1024).toFixed(1);
  appendLog(dataDir, "network.log", `model download done: ${MODEL_SOURCE} ${mb} MB in ${dir}`);
}
