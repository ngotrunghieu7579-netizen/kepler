// Dev script (not bundled): prints cosine similarities for paraphrase pairs and different-topic
// pairs with the model Kepler ships, to check the duplicate threshold (DUPLICATE_SIMILARITY).
// Run: KEPLER_DATA_DIR=<absolute data dir with the model> node packages/backend/scripts/embed-pairs.ts
import { join } from "node:path";
import { env, pipeline } from "@huggingface/transformers";

const dataDir = process.env.KEPLER_DATA_DIR;
if (!dataDir || !/^([a-z]:|\/)/i.test(dataDir))
  throw new Error("Set KEPLER_DATA_DIR to an absolute path.");
env.cacheDir = join(dataDir, "models");
env.localModelPath = join(dataDir, "models");
env.allowRemoteModels = false;

const same: [string, string][] = [
  [
    "Prefers answers in English but writes notes in Vietnamese when tired.",
    "Likes replies in English; when exhausted he takes notes in Vietnamese.",
  ],
  [
    "Background phải là Porcelain #F6F6F3, không bao giờ dùng màu be hay kem.",
    "Nền luôn là màu Porcelain #F6F6F3; tuyệt đối không dùng màu kem hoặc be.",
  ],
  [
    "Decided to use better-sqlite3 in WAL mode so the app and the MCP server can read at the same time.",
    "We chose better-sqlite3 with WAL so the desktop app and MCP server can read concurrently.",
  ],
  [
    "Đã chọn Electron + TypeScript cho cả app desktop và back end, không dùng Tauri.",
    "Chọn Electron và TypeScript cho toàn bộ ứng dụng (cả desktop lẫn back end), bỏ Tauri.",
  ],
  [
    "Works on Windows 11 with PowerShell; avoid bash-only commands.",
    "Uses Windows 11 and PowerShell, so don't give bash-only commands.",
  ],
  ["Mỗi tuần chạy bộ ba buổi quanh hồ Tây.", "Chạy bộ quanh hồ Tây ba lần mỗi tuần."],
  ["Prefers pnpm over npm.", "Uses pnpm, not npm."],
  [
    "The fonts are proprietary: never commit them or ship them in an installer.",
    "Never commit the font files or package them into the installer; they are proprietary.",
  ],
];
const diff: [string, string][] = [
  [
    "Prefers answers in English but writes notes in Vietnamese when tired.",
    "Phở ở quán đầu ngõ Hàng Bạc ngon nhất, đi trước 7 giờ sáng.",
  ],
  [
    "Decided to use better-sqlite3 in WAL mode.",
    "Accent Sky #5999D4 is only about 3:1 on white, so small text uses Deep sky.",
  ],
  ["Works on Windows 11 with PowerShell.", "Mỗi tuần chạy bộ ba buổi quanh hồ Tây."],
  ["Prefers pnpm over npm.", "Prefers dark mode in the evening."],
  ["Đã chọn Electron + TypeScript cho cả app desktop.", "Đã chọn phở bò cho bữa sáng."],
  ["The fonts are proprietary: never commit them.", "Decided to use better-sqlite3 in WAL mode."],
  // Same topic, different fact: the risky case for a duplicate check.
  ["Runs three times a week around West Lake.", "Runs five times a week around West Lake."],
  ["Prefers pnpm over npm.", "Prefers pnpm 12 with the release-age gate on."],
];

const extractor = await pipeline(
  "feature-extraction",
  "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  { dtype: "q8" },
);
const vec = async (t: string) =>
  Float32Array.from(
    (await extractor(t, { pooling: "mean", normalize: true })).data as Float32Array,
  );
const cos = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

for (const [label, pairs] of [
  ["paraphrase", same],
  ["different", diff],
] as const) {
  console.log(`\n${label}`);
  for (const [a, b] of pairs) {
    console.log(
      `${cos(await vec(a), await vec(b)).toFixed(3)}  ${a.slice(0, 50)} | ${b.slice(0, 50)}`,
    );
  }
}
await extractor.dispose();
