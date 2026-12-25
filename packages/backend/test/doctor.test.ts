import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { resolveDataDir } from "../src/db/paths.js";
import { runDoctor } from "../src/doctor.js";
import { freshDataDir } from "./helpers.js";

describe("resolveDataDir", () => {
  const win = process.platform === "win32";
  const home = win ? "C:\\Users\\me" : "/Users/me";

  it("uses KEPLER_DATA_DIR when set", () => {
    const dir = win ? "D:\\x" : "/Volumes/x";
    expect(resolveDataDir({ KEPLER_DATA_DIR: dir }, home)).toBe(dir);
  });

  it("falls back to <home>\\Kepler", () => {
    expect(resolveDataDir({}, home)).toBe(win ? "C:\\Users\\me\\Kepler" : "/Users/me/Kepler");
  });
});

describe("runDoctor", () => {
  it("reports the data folder, SQLite, sqlite-vec, the keyring and the embedding stack", async () => {
    const dir = freshDataDir();
    const report = await runDoctor({ dataDir: dir });
    expect(report.dataDir).toBe(dir);
    expect(report.node).toBe(process.versions.node);
    expect(report.sqlite).toMatch(/^3\.\d+\.\d+$/);
    expect(report.sqliteVec).toBe("v0.1.9");
    // The test home can lack a default keychain even on a developer's Mac.
    const missingKeychain =
      process.platform === "darwin" &&
      spawnSync("/usr/bin/security", ["default-keychain", "-d", "user"], {
        encoding: "utf8",
      }).stderr?.includes("A default keychain could not be found");
    if (missingKeychain)
      expect(report.keyring).toBe(
        "failed: Platform failure: A default keychain could not be found.",
      );
    else expect(report.keyring).toBe("ok");
    expect(report.embedding).toEqual({ loads: true, model: { present: false, ok: false } });
  });
});

describe("runDoctor without the keyring (final review)", () => {
  it("skips the keyring probe when asked, so the app never writes a credential at start-up", async () => {
    const report = await runDoctor({ dataDir: freshDataDir(), keyring: false, embedding: false });
    expect(report.keyring).toBe("skipped");
    expect(report.embedding.skipped).toBe(true);
    expect(report.sqliteVec).toBe("v0.1.9");
  });
});

describe("resolveDataDir safety (final review, Important 2)", () => {
  it("rejects a relative KEPLER_DATA_DIR, which would give one database per working folder", () => {
    expect(() => resolveDataDir({ KEPLER_DATA_DIR: "rel-kepler" }, "C:\\Users\\me")).toThrow(
      /must be an absolute path/,
    );
  });
});
