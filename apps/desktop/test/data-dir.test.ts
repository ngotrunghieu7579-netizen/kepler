import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devDataDir, instanceProfileDir } from "../src/main/data-dir";

// Each OS with its own paths: the code follows the host's path rules (path.join, resolve).
const win = process.platform === "win32";
const repo = win ? "C:\\src\\kepler" : "/Users/me/src/kepler";
const home = win ? "C:\\Users\\me" : "/Users/me";
const scratch = win ? "D:\\scratch\\kepler" : "/Volumes/scratch/kepler";
const sandbox = win ? "D:\\sandbox\\kepler" : "/Volumes/sandbox/kepler";
const sep = win ? "\\" : "/";
// The real folders, spelled in every way the guard must still see through.
const realSpellings = win
  ? [
      "C:\\Users\\me\\Kepler",
      "c:\\users\\ME\\kepler\\",
      "C:/Users/me/Kepler",
      // The folder from before the rename holds the real data until it has been copied.
      "C:\\Users\\me\\Loom",
      "c:/users/ME/loom/",
    ]
  : [
      "/Users/me/Kepler",
      "/users/ME/kepler/",
      "/Users/me//Kepler",
      "/Users/me/Loom",
      "/users/me/loom/",
    ];
const realOtherCase = win ? "c:\\users\\me\\kepler\\" : "/users/me/kepler/";

describe("devDataDir (final review, Important 2)", () => {
  it("uses <repo>\\.dev-data when KEPLER_DATA_DIR is unset", () => {
    expect(devDataDir({}, repo, home)).toBe(join(repo, ".dev-data"));
  });

  it("accepts another explicit folder", () => {
    expect(devDataDir({ KEPLER_DATA_DIR: scratch }, repo, home)).toBe(scratch);
  });

  it("refuses the real data folder, however it is spelled", () => {
    for (const value of realSpellings) {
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
    expect(instanceProfileDir({ packaged: true, dataDir: realOtherCase, home })).toBeNull();
  });

  it("an installed Kepler on another folder gets that folder's own profile and lock", () => {
    expect(instanceProfileDir({ packaged: true, dataDir: sandbox, home })).toBe(
      join(sandbox, "electron"),
    );
    // Two launches on the same sandbox share it, so the second still hands off.
    expect(instanceProfileDir({ packaged: true, dataDir: `${sandbox}${sep}`, home })).toBe(
      instanceProfileDir({ packaged: true, dataDir: sandbox, home }),
    );
  });

  it("a development build always uses its data folder's own profile", () => {
    expect(instanceProfileDir({ packaged: false, dataDir: join(repo, ".dev-data"), home })).toBe(
      join(repo, ".dev-data", "electron"),
    );
  });
});
