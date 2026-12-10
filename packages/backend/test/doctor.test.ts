import { describe, expect, it } from "vitest";
import { resolveDataDir } from "../src/db/paths.js";
import { runDoctor } from "../src/doctor.js";
import { freshDataDir } from "./helpers.js";

describe("resolveDataDir", () => {
  it("uses KEPLER_DATA_DIR when set", () => {
    expect(resolveDataDir({ KEPLER_DATA_DIR: "D:\\x" }, "C:\\Users\\me")).toBe("D:\\x");
  });

  it("falls back to <home>\\Kepler", () => {
    expect(resolveDataDir({}, "C:\\Users\\me")).toBe("C:\\Users\\me\\Kepler");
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
    expect(report.keyring).toBe("ok");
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
