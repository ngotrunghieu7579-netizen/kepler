import { afterEach, describe, expect, it, vi } from "vitest";
import { openStore, writeTx } from "../src/db/open.js";
import { runModelCommand } from "../src/embed/cli.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { createHost } from "../src/host/host.js";
import { deleteDoc, restoreDoc, writeDoc } from "../src/ops/docs.js";
import { createProject } from "../src/ops/projects.js";
import { runKepler } from "./cli.js";
import { freshDataDir, freshStore } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

describe("kepler model download", () => {
  it("starts the worker after a successful download", async () => {
    const dataDir = freshDataDir();
    vi.stubEnv("KEPLER_DATA_DIR", dataDir);
    const download = vi.fn(async () => {});
    const startWorker = vi.fn();
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await runModelCommand("download", ["--yes"], { download, startWorker })).toBe(0);
    } finally {
      out.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(download).toHaveBeenCalledOnce();
    expect(startWorker).toHaveBeenCalledOnce();
  });
});

describe("app host", () => {
  it("saveMemory never calls the embedder, and kicks the worker once per interval", async () => {
    const embedder = vi.fn(async () => {
      throw new Error("the host must not load the model");
    });
    setEmbedderForTests(embedder);
    const kickWorker = vi.fn();
    let t = 0;
    const host = createHost(freshStore(), { kickWorker, now: () => t });
    const first = await host.handle({
      id: 1,
      method: "saveMemory",
      params: { title: "A", body: "a" },
    });
    expect(first).toMatchObject({ ok: true, result: { status: "saved" } });
    const dup = await host.handle({
      id: 2,
      method: "saveMemory",
      params: { title: "A", body: "a" },
    });
    expect(dup).toMatchObject({ ok: true, result: { status: "duplicate" } });
    t = 10_000;
    await host.handle({ id: 3, method: "saveMemory", params: { title: "B", body: "b" } });
    expect(kickWorker).toHaveBeenCalledOnce(); // throttled
    t = 40_000;
    await host.handle({ id: 4, method: "saveMemory", params: { title: "C", body: "c" } });
    expect(kickWorker).toHaveBeenCalledTimes(2);
    expect(embedder).not.toHaveBeenCalled();
  });
});

describe("restoreDoc", () => {
  it("enqueues embed_doc", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" } as never);
    writeDoc(s, "user", { project: "P", path: "a.md", content: "x" });
    deleteDoc(s, "user", { project: "P", path: "a.md" });
    writeTx(s, () => s.db.prepare("delete from job").run());
    restoreDoc(s, "user", { project: "P", path: "a.md" });
    const kinds = s.db.prepare("select kind from job").all();
    expect(kinds).toEqual([{ kind: "embed_doc" }]);
    s.close();
  });
});

describe("worker on a newer schema", () => {
  it("exits cleanly with a one-line message", () => {
    const dir = freshDataDir();
    const t = openStore({ dataDir: dir });
    t.db.pragma("user_version = 9999");
    t.close();
    const r = runKepler(["worker", "--drain"], { dataDir: dir });
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/^kepler worker: .*\n$/);
  });
});

describe("writeTx", () => {
  it("rejects a callback that returns a promise", () => {
    const s = freshStore();
    expect(() => writeTx(s, (async () => 1) as never)).toThrow(/synchronous/);
    s.close();
  });
});
