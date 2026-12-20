// The local models install themselves: the host's automatic install, the detector default, and
// `kepler model install` (what the Windows installer runs). Every download here is a fake.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DETECTOR, type Detector, present } from "../src/contradictions/model.js";
import { ensureDetector } from "../src/contradictions/settings.js";
import { openStore, type Store } from "../src/db/open.js";
import { selectedModel } from "../src/db/reviews.js";
import { runModelInstall } from "../src/embed/cli.js";
import { modelDir, modelFilesDir, verifyModel, writeModelManifest } from "../src/embed/model.js";
import { createHost } from "../src/host/host.js";
import { freshDataDir } from "./helpers.js";

async function fakeSearchDownload(dataDir: string): Promise<void> {
  const dir = modelFilesDir(dataDir);
  mkdirSync(join(dir, "onnx"), { recursive: true });
  for (const file of ["config.json", "tokenizer.json", join("onnx", "model_quantized.onnx")]) {
    writeFileSync(join(dir, file), "{}");
  }
  writeModelManifest(dataDir);
}

async function fakeDetectorDownload(dataDir: string, choice: Detector): Promise<void> {
  const id = choice === "multi" ? "MoritzLaurer/mDeBERTa-v3-base-mnli-xnli" : "x/y";
  const dir = join(modelDir(dataDir), id);
  mkdirSync(join(dir, "onnx"), { recursive: true });
  for (const file of [
    "config.json",
    "tokenizer_config.json",
    "tokenizer.json",
    "onnx/model_quantized.onnx",
  ]) {
    writeFileSync(join(dir, file), "{}");
  }
}

const storedChoice = (store: Store) =>
  store.db.prepare("select value from meta where key='conflict_model'").pluck().get();
const queuedChecks = (store: Store) =>
  store.db
    .prepare("select count(*) from job where kind='check_conflicts' and status='queued'")
    .pluck()
    .get() as number;

const stores: Store[] = [];
function store(): Store {
  const s = openStore({ dataDir: freshDataDir() });
  stores.push(s);
  return s;
}
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

describe("ensureDetector", () => {
  it("installs the multilingual detector, and turns detection on once the search model is there", async () => {
    const s = store();
    const fetch = vi.fn(fakeDetectorDownload);
    expect(await ensureDetector(s, fetch)).toBe(false);
    expect(fetch).toHaveBeenCalledWith(s.dataDir, "multi");
    expect(present(s.dataDir, DEFAULT_DETECTOR)).toBe(true);
    // No search model yet: detection waits, and nothing is chosen for the person.
    expect(storedChoice(s)).toBeUndefined();

    await fakeSearchDownload(s.dataDir);
    expect(await ensureDetector(s, fetch)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1); // already on disk
    expect(selectedModel(s.db)).toBe("multi");
    // Once only: a second run doesn't queue every memory again.
    expect(await ensureDetector(s, fetch)).toBe(false);
  });

  it("leaves an explicit Turn off alone, but still installs the model", async () => {
    const s = store();
    await fakeSearchDownload(s.dataDir);
    s.db.prepare("insert into meta(key,value) values('conflict_model','off')").run();
    expect(await ensureDetector(s, fakeDetectorDownload)).toBe(false);
    expect(selectedModel(s.db)).toBe("off");
    expect(present(s.dataDir, "multi")).toBe(true);
  });

  it("moves a data folder that used the retired English-only model to the multilingual one", async () => {
    const s = store();
    await fakeSearchDownload(s.dataDir);
    s.db.prepare("insert into meta(key,value) values('conflict_model','small')").run();
    expect(await ensureDetector(s, fakeDetectorDownload)).toBe(true);
    expect(selectedModel(s.db)).toBe("multi");
  });

  it("restarts paused checks once a missing detector is back", async () => {
    const s = store();
    await fakeSearchDownload(s.dataDir);
    s.db
      .prepare(
        "insert into meta(key,value) values('conflict_model','multi'),('conflict_error','missing')",
      )
      .run();
    expect(await ensureDetector(s, fakeDetectorDownload)).toBe(true);
    expect(s.db.prepare("select 1 from meta where key='conflict_error'").get()).toBeUndefined();
  });
});

describe("a download cut off midway (the app or the installer quit)", () => {
  it("reads as damaged, and the host's install removes it and downloads again", async () => {
    const s = store();
    await fakeSearchDownload(s.dataDir);
    writeFileSync(join(modelFilesDir(s.dataDir), "kepler-downloading"), "");
    expect(verifyModel(s.dataDir)).toBe("corrupt");
    const search = vi.fn(fakeSearchDownload);
    const host = createHost(s, {
      downloadModel: search,
      models: { delayMs: 0, retryMs: 3_600_000, downloadDetector: fakeDetectorDownload },
    });
    await vi.waitFor(() => expect(verifyModel(s.dataDir)).toBe("ok"));
    expect(search).toHaveBeenCalledTimes(1);
    host.close();
  });
});

describe("the host's automatic install", () => {
  it("installs the search model, then the detector, and starts the worker, with no call from the window", async () => {
    const s = store();
    const search = vi.fn(fakeSearchDownload);
    const detector = vi.fn(fakeDetectorDownload);
    const kickWorker = vi.fn(() => true);
    const host = createHost(s, {
      downloadModel: search,
      kickWorker,
      models: { delayMs: 0, retryMs: 3_600_000, downloadDetector: detector },
    });
    await vi.waitFor(() => expect(selectedModel(s.db)).toBe("multi"));
    expect(search).toHaveBeenCalledTimes(1);
    expect(detector).toHaveBeenCalledTimes(1);
    expect(verifyModel(s.dataDir)).toBe("ok");
    expect(kickWorker).toHaveBeenCalled();
    host.close();
  });

  it("tries again later when a download fails (offline)", async () => {
    const s = store();
    let calls = 0;
    const search = vi.fn(async (dataDir: string) => {
      calls += 1;
      if (calls === 1) throw new Error("fetch failed");
      await fakeSearchDownload(dataDir);
    });
    const host = createHost(s, {
      downloadModel: search,
      models: { delayMs: 0, retryMs: 20, downloadDetector: fakeDetectorDownload },
    });
    await vi.waitFor(() => expect(selectedModel(s.db)).toBe("multi"));
    expect(search).toHaveBeenCalledTimes(2);
    host.close();
  });

  it("is off unless asked for, so tests and development never download by themselves", async () => {
    const s = store();
    const search = vi.fn(fakeSearchDownload);
    const host = createHost(s, { downloadModel: search });
    await new Promise((r) => setTimeout(r, 30));
    expect(search).not.toHaveBeenCalled();
    expect(queuedChecks(s)).toBe(0);
    host.close();
  });
});

describe("kepler model install", () => {
  it("downloads both models without asking, and says so line by line", async () => {
    const dataDir = freshDataDir();
    const lines: string[] = [];
    const code = await runModelInstall({
      dataDir,
      download: fakeSearchDownload,
      downloadDetector: fakeDetectorDownload,
      out: (t) => lines.push(t),
    });
    expect(code).toBe(0);
    expect(verifyModel(dataDir)).toBe("ok");
    expect(present(dataDir, "multi")).toBe(true);
    expect(lines.join("")).toMatch(/search model is installed[\s\S]*detection model is installed/);

    // Again: nothing to download.
    const again = vi.fn(fakeSearchDownload);
    expect(await runModelInstall({ dataDir, download: again, out: () => {} })).toBe(0);
    expect(again).not.toHaveBeenCalled();
  });

  it("answers 1 when offline, leaves nothing half downloaded, and still tries the detector", async () => {
    const dataDir = freshDataDir();
    const lines: string[] = [];
    const detector = vi.fn(fakeDetectorDownload);
    const code = await runModelInstall({
      dataDir,
      download: async (dir) => {
        await fakeSearchDownload(dir);
        throw new Error("fetch failed");
      },
      downloadDetector: detector,
      out: (t) => lines.push(t),
    });
    expect(code).toBe(1);
    expect(verifyModel(dataDir)).toBe("missing");
    expect(detector).toHaveBeenCalled();
    expect(lines.join("")).toMatch(/finish the download by itself/);
  });
});
