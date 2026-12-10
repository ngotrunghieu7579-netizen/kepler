// `kepler model download [--yes] [--force]` and `kepler model status`.
import { createInterface } from "node:readline/promises";
import { resolveDataDir } from "../db/paths.js";
import { startDetachedWorker } from "../hook/session-end.js";
import {
  downloadModel,
  MODEL_APPROX_MB,
  MODEL_ID,
  MODEL_SOURCE,
  modelDir,
  removeModelFiles,
  verifyModel,
} from "./model.js";

export interface ModelCommandDeps {
  download?: (dataDir: string) => Promise<unknown>;
  /** Starts the detached worker so jobs that were waiting for the model run. */
  startWorker?: (keplerScript: string) => unknown;
  /** The data folder. Default: the one every process uses (KEPLER_DATA_DIR, then %USERPROFILE%\Kepler). */
  dataDir?: string;
  /** Where the answers go. Default: stdout and stderr. */
  out?: (text: string) => void;
  err?: (text: string) => void;
}
export async function runModelCommand(
  sub: "download" | "status",
  args: string[],
  {
    download = downloadModel,
    startWorker = startDetachedWorker,
    dataDir = resolveDataDir(),
    out = (t) => process.stdout.write(t),
    err = (t) => process.stderr.write(t),
  }: ModelCommandDeps = {},
): Promise<number> {
  const health = verifyModel(dataDir);
  if (sub === "status") {
    const text =
      health === "ok"
        ? `present in ${modelDir(dataDir)}`
        : health === "corrupt"
          ? "damaged (a file is cut short or changed). Run: kepler model download --force"
          : "not downloaded (run: kepler model download)";
    out(`Model ${MODEL_ID}: ${text}\n`);
    return 0;
  }
  const force = args.includes("--force");
  if (health === "ok" && !force) {
    out(`Model ${MODEL_ID} is already downloaded.\n`);
    return 0;
  }
  if (health === "corrupt" && !force) {
    err(
      `Model ${MODEL_ID} is on disk but damaged (a file is cut short or changed).\n` +
        "Run kepler model download --force to delete it and download it again.\n",
    );
    return 1;
  }
  out(
    `Model:   ${MODEL_ID}\nSource:  ${MODEL_SOURCE}\nSize:    about ${MODEL_APPROX_MB} MB\n` +
      `Into:    ${modelDir(dataDir)}\n`,
  );
  if (!args.includes("--yes")) {
    if (!process.stdin.isTTY) {
      err("Run with --yes to download without asking.\n");
      return 1;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const question =
      force && health !== "missing"
        ? "Delete the model and download it again? (y/n) "
        : "Download it now? (y/n) ";
    const answer = await rl.question(question);
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      out("Cancelled.\n");
      return 1;
    }
  }
  // Only the model's own folder goes, and only now that the user agreed.
  if (force) removeModelFiles(dataDir);
  await download(dataDir);
  if (verifyModel(dataDir) === "corrupt") {
    err("The download finished, but the model files do not check out. Run the command again.\n");
    return 1;
  }
  out("Done.\n");
  startWorker(process.argv[1] as string);
  out("Embedding of waiting memories has started in the background.\n");
  return 0;
}
