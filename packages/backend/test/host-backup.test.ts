import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DESKTOP_PREFERENCES_TEXT } from "../src/briefing/guidance.js";
import { readConfig } from "../src/config.js";
import { openStore } from "../src/db/open.js";
import { modelFilesDir, writeModelManifest } from "../src/embed/model.js";
import { createHost } from "../src/host/host.js";
import type { HostApi, HostMethod, HostResponse } from "../src/host/protocol.js";
import { saveMemory } from "../src/ops/memory.js";
import { backupNow, listBackups } from "../src/ops-app-only/backup.js";
import { freshDataDir, freshStore } from "./helpers.js";

function setup() {
  const store = freshStore();
  const host = createHost(store);
  let id = 1;
  const call = async <M extends HostMethod>(
    method: M,
    params: Parameters<HostApi[M]>[0],
  ): Promise<HostResponse & { result?: Awaited<ReturnType<HostApi[M]>> }> =>
    (await host.handle({ id: id++, method, params })) as never;
  return { store, host, call };
}

const titles = (store: ReturnType<typeof freshStore>) =>
  (store.db.prepare("select title from memory order by title").all() as { title: string }[]).map(
    (r) => r.title,
  );

describe("host: backups", () => {
  it("backs up now, lists newest first, and reads and writes the settings", async () => {
    const { call, store } = setup();
    const first = await call("backupNow", {});
    expect(first).toMatchObject({ ok: true, result: { path: expect.stringContaining("kepler-") } });
    await backupNow(store, { now: new Date("2020-01-01T00:00:00Z") });
    const list = await call("listBackups", {});
    expect(list.ok && (list.result as { path: string }[]).map((b) => b.path)[0]).toBe(
      (first as { result: { path: string } }).result.path,
    );
    expect(list).toMatchObject({
      result: [{ size: expect.any(Number), time: expect.any(String) }, {}],
    });

    expect(await call("getBackupSettings", {})).toMatchObject({ result: { daily: true, keep: 7 } });
    expect(await call("setBackupSettings", { keep: 2, daily: false })).toMatchObject({
      result: { daily: false, keep: 2 },
    });
    const bad = await call("setBackupSettings", { keep: 0 });
    // One sentence, not the raw issue list (G-28).
    expect(bad).toMatchObject({
      ok: false,
      code: "invalid",
      error: expect.stringMatching(/^That request wasn't valid \(keep: .*\)\.$/),
    });
  });

  it("restores a backup: other calls wait, then the renderer is told everything changed", async () => {
    const { call, store, host } = setup();
    await saveMemory(store, "user", { title: "Before", body: "x" });
    const { path } = await backupNow(store);
    await saveMemory(store, "user", { title: "After", body: "x" });
    host.pollChanges();

    // The save is sent while the restore runs: it must wait, and land on the restored database.
    expect(await call("restoreRunning", {})).toMatchObject({ ok: true, result: false });
    const restore = call("restoreBackup", { path });
    const save = call("saveMemory", { title: "During", body: "y" });
    // Asked while it runs, the host says so at once, without waiting for it (G-26).
    const running = call("restoreRunning", {});
    const [restored, saved, wasRunning] = await Promise.all([restore, save, running]);
    expect(wasRunning).toMatchObject({ ok: true, result: true });
    expect(await call("restoreRunning", {})).toMatchObject({ ok: true, result: false });

    expect(restored).toMatchObject({ ok: true, result: { safetyBackup: expect.any(String) } });
    expect(saved).toMatchObject({ ok: true });
    expect(titles(store)).toEqual(["Before", "During"]);
    const changes = host.pollChanges();
    expect(changes).toContainEqual({ tbl: "memory", rowId: "*", op: "update" });
    expect(changes.map((c) => c.tbl)).toEqual(
      expect.arrayContaining(["project", "session", "link"]),
    );
    // The save made after the restore is reported as well, and nothing is reported twice.
    expect(changes.some((c) => c.tbl === "memory" && c.op === "insert")).toBe(true);
    expect(host.pollChanges()).toEqual([]);
  });

  it("answers a bad restore as an error with a code, and the host goes on", async () => {
    const { call, store } = setup();
    const res = await call("restoreBackup", { path: join(store.dataDir, "kepler.db") });
    expect(res).toMatchObject({ ok: false, code: "invalid" });
    expect(await call("listBackups", {})).toMatchObject({ ok: true, result: [] });
  });

  it("exports into the folder it is given", async () => {
    const { call, store } = setup();
    await saveMemory(store, "user", { title: "Exported", body: "x" });
    const dir = join(freshDataDir(), "out");
    expect(await call("exportEverything", { dir })).toMatchObject({
      ok: true,
      result: { files: 2 },
    });
    expect(readdirSync(dir)).toContain("kepler-export.json");
    expect(await call("exportEverything", { dir: "relative" })).toMatchObject({
      ok: false,
      code: "invalid",
    });
  });

  it("reports the model as missing, ok, or corrupt", async () => {
    const { call, store } = setup();
    expect(await call("modelStatus", {})).toMatchObject({ result: "missing" });
    const dir = modelFilesDir(store.dataDir);
    mkdirSync(join(dir, "onnx"), { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    writeFileSync(join(dir, "tokenizer.json"), "{}");
    writeFileSync(join(dir, "onnx", "model_quantized.onnx"), "weights");
    writeModelManifest(store.dataDir);
    expect(await call("modelStatus", {})).toMatchObject({ result: "ok" });
    writeFileSync(join(dir, "onnx", "model_quantized.onnx"), "wei");
    expect(await call("modelStatus", {})).toMatchObject({ result: "corrupt" });
  });
});

describe("host: the daily backup", () => {
  it("backs up soon after it starts when there is no backup, and not again while one is fresh", async () => {
    const store = openStore({ dataDir: freshDataDir() });
    createHost(store, { backups: { delayMs: 0, checkMs: 20 } });
    await vi.waitFor(() => expect(listBackups(store.dataDir)).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 120)); // several checks later
    expect(listBackups(store.dataDir)).toHaveLength(1);
    store.close();
  });

  it("makes none when daily backups are off", async () => {
    const dataDir = freshDataDir();
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ backups: { daily: false } }));
    const store = openStore({ dataDir });
    createHost(store, { backups: { delayMs: 0, checkMs: 20 } });
    await new Promise((done) => setTimeout(done, 120));
    expect(listBackups(store.dataDir)).toEqual([]);
    store.close();
  });
});

describe("host: the summary model and the Claude Desktop instructions", () => {
  it("reads and writes summarizer.model, offering haiku and sonnet only", async () => {
    const { call, store } = setup();
    expect(await call("getSummaryModel", {})).toMatchObject({
      ok: true,
      result: { model: "haiku", choices: ["haiku", "sonnet"] },
    });
    expect(await call("setSummaryModel", { model: "sonnet" })).toMatchObject({
      ok: true,
      result: { model: "sonnet" },
    });
    expect(readConfig(store.dataDir).summarizer.model).toBe("sonnet");
    // It becomes a --model argument: nothing but the offered names is written.
    expect(await call("setSummaryModel", { model: "opus --dangerously" as never })).toMatchObject({
      ok: false,
    });
    expect(readConfig(store.dataDir).summarizer.model).toBe("sonnet");
  });

  it("shows a hand-set model as it is and leaves it alone", async () => {
    const { call, store } = setup();
    const file = join(store.dataDir, "config.json");
    writeFileSync(file, JSON.stringify({ summarizer: { model: "claude-opus-4" } }));
    expect(await call("getSummaryModel", {})).toMatchObject({
      result: { model: "claude-opus-4", choices: ["haiku", "sonnet"] },
    });
    expect(readFileSync(file, "utf8")).toBe(
      JSON.stringify({ summarizer: { model: "claude-opus-4" } }),
    );
  });

  it("refuses to write over a config.json that is not a JSON object, with a sentence", async () => {
    const { call, store } = setup();
    writeFileSync(join(store.dataDir, "config.json"), "[]");
    const answer = await call("setSummaryModel", { model: "sonnet" });
    expect(answer).toMatchObject({ ok: false, error: expect.stringMatching(/config\.json/) });
    expect(await call("setBackupSettings", { keep: 2 })).toMatchObject({ ok: false });
  });

  it("gives the paragraph for Claude Desktop's personal preferences", async () => {
    const { call } = setup();
    expect(await call("desktopInstructions", {})).toEqual(
      expect.objectContaining({ ok: true, result: DESKTOP_PREFERENCES_TEXT }),
    );
  });
});
