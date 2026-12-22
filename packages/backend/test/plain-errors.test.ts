// A-I3: an error that isn't a KeplerError never reaches the window as raw text. The host sends a
// code and one plain sentence, and the raw text goes to the log only.
import * as fs from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewerSchemaError } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import type { HostResponse } from "../src/host/protocol.js";
import { recoveryHandler } from "../src/host/recovery.js";
import { plainError } from "../src/plain-errors.js";
import { freshDataDir, freshStore } from "./helpers.js";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    writeFileSync: vi.fn(real.writeFileSync),
    mkdirSync: vi.fn(real.mkdirSync),
    readFileSync: vi.fn(real.readFileSync),
  };
});

const RAW = /EACCES|EPERM|ENOSPC|EBUSY|SQLITE_|errno|operation not permitted|C:\\Users/;
const nodeError = (code: string, path = "C:\\Users\\someone\\Kepler\\x") =>
  Object.assign(new Error(`${code}: raw text, open '${path}'`), { code, errno: -1, path });

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.writeFileSync).mockReset();
  vi.mocked(fs.mkdirSync).mockReset();
  vi.mocked(fs.readFileSync).mockReset();
  const real = vi.importActual<typeof import("node:fs")>("node:fs");
  void real.then((r) => {
    vi.mocked(fs.writeFileSync).mockImplementation(r.writeFileSync);
    vi.mocked(fs.mkdirSync).mockImplementation(r.mkdirSync);
    vi.mocked(fs.readFileSync).mockImplementation(r.readFileSync);
  });
});

const fail = (r: HostResponse) => r as { ok: false; error: string; code?: string };

describe("the host sends a code and a plain sentence (A-I3)", () => {
  it("Export into a folder Windows won't let Kepler write names the folder, not the raw error", async () => {
    const logged: Error[] = [];
    const host = createHost(freshStore(), { onError: (e) => logged.push(e) });
    const dir = join(freshDataDir(), "Exports");
    vi.mocked(fs.writeFileSync).mockImplementation(() => {
      throw nodeError("EACCES", join(dir, "kepler-export.json"));
    });
    const r = fail(await host.handle({ id: 1, method: "exportEverything", params: { dir } }));
    expect(r.ok).toBe(false);
    expect(r.code).toBe("denied");
    expect(r.error).toContain(dir);
    expect(r.error).not.toMatch(/EACCES|raw text/);
    host.close();
  });

  it("Back up now onto a full or locked disk says so in a sentence, and logs the raw text", async () => {
    for (const [code, expected] of [
      ["ENOSPC", "disk_full"],
      ["SQLITE_FULL", "disk_full"],
      ["EBUSY", "in_use"],
      ["EPERM", "denied"],
    ] as const) {
      const logged: Error[] = [];
      const host = createHost(freshStore(), { onError: (e) => logged.push(e) });
      const spy = vi.spyOn(Database.prototype, "backup").mockRejectedValue(nodeError(code));
      const r = fail(await host.handle({ id: 1, method: "backupNow", params: {} }));
      spy.mockRestore();
      expect(r.code).toBe(expected);
      expect(r.error).not.toMatch(RAW);
      expect(logged.map((e) => e.message).join("\n")).toContain(code);
      host.close();
    }
  });

  it("an error with no code Kepler knows gets one generic sentence", async () => {
    const host = createHost(freshStore());
    const r = fail(await host.handle({ id: 1, method: "noSuchMethod" as "countAll", params: {} }));
    expect(r.code).toBe("failed");
    expect(r.error).toBe("Something went wrong. The details are in Memento's log.");
    host.close();
  });

  it("a config.json Windows won't let Kepler read says so in a sentence, without its path (M-a)", async () => {
    const logged: Error[] = [];
    const store = freshStore();
    const host = createHost(store, { onError: (e) => logged.push(e) });
    const real = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(fs.readFileSync).mockImplementation(((
      path: fs.PathOrFileDescriptor,
      ...rest: unknown[]
    ) => {
      if (String(path).endsWith("config.json")) throw nodeError("EACCES", String(path));
      return (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.readFileSync);
    const r = fail(
      await host.handle({
        id: 1,
        method: "setAi",
        params: { provider: "claude-code", model: "sonnet" },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.code).toBe("denied");
    expect(r.error).toMatch(/config\.json/);
    expect(r.error).not.toMatch(RAW);
    expect(r.error).not.toContain(store.dataDir);
    expect(logged.map((e) => e.message).join(" ")).toContain("EACCES");
    host.close();
  });

  it("a newer or changing schema keeps its own sentence, with a code (N-2)", () => {
    // Being updated or restored: try again in a moment. Newer: restart the Claude app.
    for (const [error, code] of [
      [new NewerSchemaError(1, false), "in_use"],
      [new NewerSchemaError(9999), "failed"],
    ] as const) {
      const plain = plainError(error);
      expect(plain.code).toBe(code);
      expect(plain.message).toBe(error.message);
    }
  });

  it("the recovery screen's calls never send raw text either", async () => {
    const dataDir = freshDataDir();
    const answer = recoveryHandler(dataDir, {
      kind: "unreadable",
      message: "x",
      path: join(dataDir, "kepler.db"),
      canRestore: true,
    });
    // A "backup" that SQLite can't read: its own text ("file is not a database") stays in the log.
    const backup = join(dataDir, "backups", "kepler-20261208-090000-000.db");
    fs.mkdirSync(join(dataDir, "backups"), { recursive: true });
    fs.writeFileSync(backup, "not a database ".repeat(400));
    const r = fail(await answer({ id: 1, method: "restoreBackup", params: { path: backup } }));
    expect(r).toMatchObject({
      ok: false,
      code: "invalid",
      error: "This backup can't be read: it may be damaged. Choose another one.",
    });
  });
});
