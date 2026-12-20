// `kepler model download [--yes] [--force]`, `kepler model status` and `kepler model install`.
import { createInterface } from "node:readline/promises";
import {
  DEFAULT_DETECTOR,
  type Detector,
  download as downloadDetectorModel,
  present as presentDetector,
} from "../contradictions/model.js";
import { resolveDataDir } from "../db/paths.js";
import { startDetachedWorker } from "../hook/session-end.js";
import {
  type DownloadOptions,
  downloadErrorSentence,
  downloadModel,
  MODEL_APPROX_MB,
  MODEL_ID,
  MODEL_SOURCE,
  modelDir,
  removeModelFiles,
  verifyModel,
} from "./model.js";

const MB = 1024 * 1024;
/** Rough size of the detection model's download (mDeBERTa v3 base XNLI, q8). */
const DETECTOR_APPROX_MB = 355;
/** The longest the installer waits for the search model (the detector's files time out after 8 minutes each). */
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;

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

export interface InstallCommandDeps {
  download?: (dataDir: string, options?: DownloadOptions) => Promise<void>;
  downloadDetector?: (dataDir: string, choice: Detector) => Promise<void>;
  dataDir?: string;
  out?: (text: string) => void;
}

/**
 * `kepler model install`: what the Windows installer runs after copying the files, so Memento's
 * local models are there on first launch. Downloads the search model and the detection model if
 * either is missing or damaged, without asking, printing a line per step (the installer shows them).
 * Never touches the database: the app turns detection on when it opens. Best effort: the app
 * installs whatever is still missing by itself, so a failure here (offline) only answers 1.
 */
export async function runModelInstall({
  download = downloadModel,
  downloadDetector = downloadDetectorModel,
  dataDir = resolveDataDir(),
  out = (t) => process.stdout.write(t),
}: InstallCommandDeps = {}): Promise<number> {
  let failed = false;
  const health = verifyModel(dataDir);
  if (health === "ok") out("The search model is already installed.\n");
  else {
    out(`Downloading the search model (about ${MODEL_APPROX_MB} MB) from Hugging Face\n`);
    if (health === "corrupt") removeModelFiles(dataDir);
    let shown = 0;
    try {
      await download(dataDir, {
        // A stalled connection must not hold the installer: give up, and the app finishes it.
        signal: AbortSignal.timeout(INSTALL_TIMEOUT_MS),
        // The total grows as each file starts, so the line counts what has arrived, every 20 MB.
        onProgress: ({ loaded }) => {
          const step = Math.floor(loaded / (20 * MB));
          if (step <= shown) return;
          shown = step;
          out(`  ${step * 20} MB downloaded\n`);
        },
      });
      if (verifyModel(dataDir) !== "ok") throw new Error("the files don't check out");
      out("The search model is installed.\n");
    } catch (error) {
      removeModelFiles(dataDir); // a cut-off download would pass as whole next time
      failed = true;
      out(`The search model didn't download: ${downloadErrorSentence(error)}\n`);
    }
  }
  if (presentDetector(dataDir, DEFAULT_DETECTOR))
    out("The detection model is already installed.\n");
  else {
    out(`Downloading the detection model (about ${DETECTOR_APPROX_MB} MB) from Hugging Face\n`);
    try {
      await downloadDetector(dataDir, DEFAULT_DETECTOR);
      out("The detection model is installed.\n");
    } catch (error) {
      failed = true;
      out(
        `The detection model didn't download: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  if (failed) out("Memento will finish the download by itself when it opens.\n");
  return failed ? 1 : 0;
}
