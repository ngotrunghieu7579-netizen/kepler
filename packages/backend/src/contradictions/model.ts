import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { ModelChoice } from "../db/reviews.js";
import { modelDir } from "../embed/model.js";
import { KeplerError } from "../errors.js";
import { appendLog } from "../logs.js";

export type Detector = Exclude<ModelChoice, "off">;
/**
 * The one detector Memento installs and uses: mDeBERTa v3 base XNLI. Of the two evaluated graphs it
 * is the only multilingual one (docs/evaluation/local-contradictions.md: English, Vietnamese and
 * mixed pairs, fewest false alarms, but it misses more real disagreements); no lighter multilingual
 * graph has pinned hashes and tuned thresholds (policy() in handler.ts). "small" (English only)
 * stays readable for data folders that chose it before.
 */
export const DEFAULT_DETECTOR: Detector = "multi";
const files = [
  "config.json",
  "tokenizer_config.json",
  "tokenizer.json",
  "onnx/model_quantized.onnx",
];
// Hashes of the evaluated graphs and tokenizers. Only download() below accesses the network.
const artifacts = {
  small: {
    id: "cross-encoder/nli-deberta-v3-small",
    rev: "fa2804872c3b4bd748f38c0185cc85775361e735",
    graph: "onnx/model_quint8_avx2.onnx",
    hashes: [
      "885D0DCEAE8FA5C136DA9209121EC9EB11160488E840DE3BC1F29353674E5712",
      "F3EECD07C370EF0BF7DD3780D3CD68CF9C8B00C267E21A208DDCD8F82BFEC1A6",
      "5124EF2EAD1A10A717703BC436DE7F353DA76D6340E4587719B42B1693707964",
      "03C2221313DC0C3EAC9CEC1F746D1319D33F2C2901FCCE1C0F08F4DAAC9B6DAE",
    ],
  },
  multi: {
    id: "MoritzLaurer/mDeBERTa-v3-base-mnli-xnli",
    rev: "8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c",
    graph: "onnx/model_quantized.onnx",
    hashes: [
      "4E4430C95100D613DF80FA01276F231931E1B535557CF62FBB3CC50323E50CCA",
      "DF9FD3A4482CC4A866788244824573FAB8E74DADD1609D4F0E5997F9E96921DC",
      "3ACA3CE69A0A35AEB144A52C4F1D41C4246B8785F8F398315CC8FB6B24057810",
      "27C39E884C14B03CF46CFC5485971B6DB70FF330220D93DFE729C63FDE43AF0E",
    ],
  },
};
const directory = (dir: string, choice: Detector) => join(modelDir(dir), artifacts[choice].id);
export function present(dir: string, choice: Detector) {
  return files.every((file) => existsSync(join(directory(dir, choice), file)));
}
async function verified(dir: string, choice: Detector) {
  try {
    for (const [i, file] of files.entries()) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(join(dir, file))) hash.update(chunk);
      if (hash.digest("hex").toUpperCase() !== artifacts[choice].hashes[i]) return false;
    }
    return true;
  } catch {
    return false;
  }
}
const running = new Map<string, AbortController>();
export const downloading = (dir: string) => running.has(dir);
export const cancelDownload = (dir: string) => running.get(dir)?.abort();
export async function download(dir: string, choice: Detector) {
  if (downloading(dir)) throw new KeplerError("invalid", "A model download is already running.");
  const abort = new AbortController();
  running.set(dir, abort);
  const base = directory(dir, choice);
  const { id, rev, graph } = artifacts[choice];
  try {
    const cached = await verified(base, choice);
    abort.signal.throwIfAborted();
    if (cached) return;
    appendLog(dir, "network.log", `model download start: https://huggingface.co/${id} (dtype q8)`);
    await mkdir(join(base, "onnx"), { recursive: true });
    for (const file of files) {
      const url = `https://huggingface.co/${id}/resolve/${rev}/${file.endsWith(".onnx") ? graph : file}?download=true`;
      const tmp = join(base, `${randomUUID()}.part`);
      try {
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8 * 60_000)]);
        const res = await fetch(url, { signal });
        if (!res.ok || !res.body) throw Error();
        await pipeline(res.body, createWriteStream(tmp, { flags: "wx" }), { signal });
        await rename(tmp, join(base, file));
      } finally {
        await rm(tmp, { force: true });
      }
    }
    if (!(await verified(base, choice))) throw Error();
    abort.signal.throwIfAborted();
    appendLog(dir, "network.log", `model download done: https://huggingface.co/${id}`);
  } catch (error) {
    appendLog(
      dir,
      "network.log",
      `model download failed: https://huggingface.co/${id} (${error instanceof Error ? error.message || error.name : String(error)})`,
    );
    throw new KeplerError(
      "invalid",
      abort.signal.aborted
        ? "Download cancelled."
        : "Could not download or verify the model. Check your connection and disk space, then retry.",
    );
  } finally {
    running.delete(dir);
  }
}
export type Score = (left: string, right: string) => Promise<[number, number] | null>;
async function load(dir: string, choice: Detector) {
  if (!(await verified(directory(dir, choice), choice)))
    throw Error("Model files are missing or damaged.");
  const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import(
    "@huggingface/transformers"
  );
  env.localModelPath = modelDir(dir);
  const opts = { local_files_only: true, cache_dir: modelDir(dir) };
  const id = artifacts[choice].id;
  const tokenizer = await AutoTokenizer.from_pretrained(id, opts);
  const model = await AutoModelForSequenceClassification.from_pretrained(id, {
    ...opts,
    dtype: "q8",
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });
  const index = Object.values(
    (model.config as { id2label?: Record<string, string> }).id2label ?? {},
  ).indexOf("contradiction");
  if (index < 0) {
    await model.dispose();
    throw Error("Unknown label mapping.");
  }
  async function one(a: string, b: string) {
    const inputs = tokenizer(a, { text_pair: b });
    // Never classify a cut-off statement as if we had seen the whole claim.
    if ((inputs.input_ids.dims[1] ?? 513) > 512) return null;
    const logits = (await model(inputs)).logits.data as Float32Array;
    const weights = Array.from(logits, (v) => Math.exp(v - Math.max(...logits)));
    return (weights[index] as number) / weights.reduce((sum, v) => sum + v, 0);
  }
  const score: Score = async (a, b) => {
    const forward = await one(a, b);
    if (forward === null) return null;
    const reverse = await one(b, a);
    return reverse === null ? null : [forward, reverse];
  };
  return { dir, choice, score, dispose: () => model.dispose() };
}
// Only the serial worker loads weights. Dispose the old session before a switch.
let cache: Awaited<ReturnType<typeof load>> | undefined;
export async function releaseModel() {
  const old = cache;
  cache = undefined;
  await old?.dispose();
}
export async function scorer(dir: string, choice: Detector): Promise<Score> {
  if (cache?.choice !== choice || cache.dir !== dir) {
    await releaseModel();
    cache = await load(dir, choice);
  }
  return cache.score;
}
