import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devDataDir, instanceProfileDir } from "../src/main/data-dir";

const repo = "C:\\src\\kepler";
const home = "C:\\Users\\me";

describe("devDataDir (final review, Important 2)", () => {
  it("uses <repo>\\.dev-data when KEPLER_DATA_DIR is unset", () => {
    expect(devDataDir({}, repo, home)).toBe(join(repo, ".dev-data"));
  });

  it("accepts another explicit folder", () => {
    expect(devDataDir({ KEPLER_DATA_DIR: "D:\\scratch\\kepler" }, repo, home)).toBe(
      "D:\\scratch\\kepler",
    );
  });

  it("refuses the real data folder, however it is spelled", () => {
    for (const value of [
      "C:\\Users\\me\\Kepler",
      "c:\\users\\ME\\kepler\\",
      "C:/Users/me/Kepler",
      // The folder from before the rename holds the real data until it has been copied.
      "C:\\Users\\me\\Loom",
      "c:/users/ME/loom/",
    ]) {
      expect(() => devDataDir({ KEPLER_DATA_DIR: value }, repo, home), value).toThrow(/real data/);
    }
  });

  it("refuses a relative folder", () => {
    expect(() => devDataDir({ KEPLER_DATA_DIR: "rel" }, repo, home)).toThrow(/absolute/);
  });
});

describe("instanceProfileDir: one Kepler per data folder (A-M4)", () => {
  const real = join(home, "Kepler");

  it("an installed Kepler on the real folder keeps the global profile, so a second launch hands off", () => {
    expect(instanceProfileDir({ packaged: true, dataDir: real, home })).toBeNull();
    // However the same folder is spelled.
    expect(
      instanceProfileDir({ packaged: true, dataDir: "c:\\users\\me\\kepler\\", home }),
    ).toBeNull();
  });

  it("an installed Kepler on another folder gets that folder's own profile and lock", () => {
    const sandbox = "D:\\sandbox\\kepler";
    expect(instanceProfileDir({ packaged: true, dataDir: sandbox, home })).toBe(
      join(sandbox, "electron"),
    );
    // Two launches on the same sandbox share it, so the second still hands off.
    expect(instanceProfileDir({ packaged: true, dataDir: `${sandbox}\\`, home })).toBe(
      instanceProfileDir({ packaged: true, dataDir: sandbox, home }),
    );
  });

  it("a development build always uses its data folder's own profile", () => {
    expect(instanceProfileDir({ packaged: false, dataDir: join(repo, ".dev-data"), home })).toBe(
      join(repo, ".dev-data", "electron"),
    );
  });
});
