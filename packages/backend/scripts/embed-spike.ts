// Dev script (not bundled): compares two multilingual embedding models on the user's sample notes.
// Run: node packages/backend/scripts/embed-spike.ts   (downloads go to the transformers cache)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { env, pipeline } from "@huggingface/transformers";

interface Samples {
  notes: { id: string; text: string }[];
  queries: { q: string; expect: string[] }[];
}

const samples = JSON.parse(
  readFileSync(new URL("./spike-samples.json", import.meta.url), "utf8"),
) as Samples;

const dtypeArg = process.argv.indexOf("--dtype");
const dtype = (dtypeArg > -1 ? process.argv[dtypeArg + 1] : (process.env.SPIKE_DTYPE ?? "fp32")) as
  | "fp32"
  | "q8";
const PASSES = 3;
console.log(`dtype: ${dtype}`);

const MODELS = [
  { id: "Xenova/multilingual-e5-small", queryPrefix: "query: ", passagePrefix: "passage: " },
  { id: "Xenova/paraphrase-multilingual-MiniLM-L12-v2", queryPrefix: "", passagePrefix: "" },
];

function dirSizeBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    total += s.isDirectory() ? dirSizeBytes(p) : s.size;
  }
  return total;
}

const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);

const rows: Record<string, string | number>[] = [];
for (const model of MODELS) {
  const t0 = performance.now();
  // Mean pooling and normalization happen at call time below.
  const extractor = await pipeline("feature-extraction", model.id, { dtype });
  const coldLoadMs = performance.now() - t0;

  const embed = async (text: string): Promise<Float32Array> => {
    const out = await extractor(text, { pooling: "mean", normalize: true });
    return Float32Array.from(out.data as Float32Array);
  };

  await embed("warm up"); // first call includes graph setup; keep it out of the per-embed timing
  const passMs: number[] = [];
  let noteVecs: Float32Array[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    const t1 = performance.now();
    noteVecs = [];
    for (const n of samples.notes) noteVecs.push(await embed(model.passagePrefix + n.text));
    passMs.push((performance.now() - t1) / samples.notes.length);
  }
  const perEmbedMs = [...passMs].sort((a, b) => a - b)[Math.floor(PASSES / 2)] as number;

  console.log(`\n== ${model.id}`);
  let hits = 0;
  for (const q of samples.queries) {
    const qv = await embed(model.queryPrefix + q.q);
    const ranked = samples.notes
      .map((n, i) => ({ id: n.id, score: dot(qv, noteVecs[i] as Float32Array) }))
      .sort((a, b) => b.score - a.score);
    const ranks = q.expect.map((id) => ranked.findIndex((r) => r.id === id) + 1);
    const best = Math.min(...ranks);
    if (best <= 5) hits++;
    console.log(`${best <= 5 ? "hit " : "MISS"} rank ${best}  [${q.expect.join(",")}]  ${q.q}`);
  }

  const cacheDir = String(env.cacheDir);
  const modelDir = join(cacheDir, ...model.id.split("/"));
  const onnxDir = join(modelDir, "onnx");
  const keep = dtype === "q8" ? "model_quantized.onnx" : "model.onnx";
  rows.push({
    model: model.id,
    "recall@5": Number((hits / samples.queries.length).toFixed(3)),
    "cold load ms": Math.round(coldLoadMs),
    "ms per embed (median)": Number(perEmbedMs.toFixed(1)),
    "download MB": Number(
      (
        (dirSizeBytes(modelDir) - dirSizeBytes(onnxDir) + statSync(join(onnxDir, keep)).size) /
        1024 /
        1024
      ).toFixed(1),
    ),
  });
  await extractor.dispose();
}
console.log("\nCache:", String(env.cacheDir));
console.table(rows);
