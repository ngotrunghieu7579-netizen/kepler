// The search model installs itself: the host's automatic install and
// `kepler model install` (what the Windows installer runs). Every download here is a fake.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openStore, type Store } from "../src/db/open.js";
import { runModelInstall } from "../src/embed/cli.js";
import { modelFilesDir, verifyModel, writeModelManifest } from "../src/embed/model.js";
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

describe("a download cut off midway (the app or the installer quit)", () => {
  it("reads as damaged, and the host's install removes it and downloads again", async () => {
    const s = store();
    await fakeSearchDownload(s.dataDir);
    writeFileSync(join(modelFilesDir(s.dataDir), "kepler-downloading"), "");
    expect(verifyModel(s.dataDir)).toBe("corrupt");
    const search = vi.fn(fakeSearchDownload);
    const host = createHost(s, {
      downloadModel: search,
      models: { delayMs: 0, retryMs: 3_600_000 },
    });
    await vi.waitFor(() => expect(verifyModel(s.dataDir)).toBe("ok"));
    expect(search).toHaveBeenCalledTimes(1);
    host.close();
  });
});

describe("the host's automatic install", () => {
  it("installs the search model and starts the worker, with no call from the window", async () => {
    const s = store();
    const search = vi.fn(fakeSearchDownload);
    const kickWorker = vi.fn(() => true);
    const host = createHost(s, {
      downloadModel: search,
      kickWorker,
      models: { delayMs: 0, retryMs: 3_600_000 },
    });
    await vi.waitFor(() => expect(kickWorker).toHaveBeenCalled());
    expect(search).toHaveBeenCalledTimes(1);
    expect(verifyModel(s.dataDir)).toBe("ok");
    // Installing a model never turns AI upkeep on.
    expect(storedChoice(s)).not.toBe("ai");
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
      models: { delayMs: 0, retryMs: 20 },
    });
    await vi.waitFor(() => expect(verifyModel(s.dataDir)).toBe("ok"));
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
  it("downloads the search model without asking, and says so line by line", async () => {
    const dataDir = freshDataDir();
    const lines: string[] = [];
    const code = await runModelInstall({
      dataDir,
      download: fakeSearchDownload,
      out: (t) => lines.push(t),
    });
    expect(code).toBe(0);
    expect(verifyModel(dataDir)).toBe("ok");
    expect(lines.join("")).toMatch(/search model is installed/);

    // Again: nothing to download.
    const again = vi.fn(fakeSearchDownload);
    expect(await runModelInstall({ dataDir, download: again, out: () => {} })).toBe(0);
    expect(again).not.toHaveBeenCalled();
  });

  it("answers 1 when offline, and leaves nothing half downloaded", async () => {
    const dataDir = freshDataDir();
    const lines: string[] = [];
    const code = await runModelInstall({
      dataDir,
      download: async (dir) => {
        await fakeSearchDownload(dir);
        throw new Error("fetch failed");
      },
      out: (t) => lines.push(t),
    });
    expect(code).toBe(1);
    expect(verifyModel(dataDir)).toBe("missing");
    expect(lines.join("")).toMatch(/finish the download by itself/);
  });
});
