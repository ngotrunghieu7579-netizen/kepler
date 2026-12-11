// scripts/refresh-update-files.mjs: after the installer is code signed, latest.yml, the .blockmap and the
// .sha256 are made again from the signed file, or an installed copy could not update to it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve(__dirname, "../scripts/refresh-update-files.mjs");
const NAME = "Kepler-Setup-1.2.3.exe";

let dir: string;
let releaseDir: string;
let signedDir: string;

function run(signed: string, release: string) {
  return spawnSync(process.execPath, [script, signed, release], { encoding: "utf8" });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kepler-refresh-"));
  releaseDir = join(dir, "release");
  signedDir = join(dir, "signed");
  mkdirSync(releaseDir);
  mkdirSync(signedDir);
  // A stand-in installer: pseudo-random bytes, big enough for several blocks.
  const unsigned = Buffer.alloc(300_000);
  for (let i = 0; i < unsigned.length; i++) unsigned[i] = (i * 2654435761) >>> 24;
  writeFileSync(join(releaseDir, NAME), unsigned);
  writeFileSync(join(releaseDir, `${NAME}.blockmap`), "old blockmap");
  writeFileSync(join(releaseDir, `${NAME}.sha256`), "old\n");
  writeFileSync(
    join(releaseDir, "latest.yml"),
    `version: 1.2.3\nfiles:\n  - url: ${NAME}\n    sha512: OLD==\n    size: 300000\npath: ${NAME}\nsha512: OLD==\nreleaseDate: '2026-12-11T17:48:22.630Z'\n`,
  );
  // "Signing" appends a signature to the end of the file.
  writeFileSync(join(signedDir, NAME), Buffer.concat([unsigned, Buffer.alloc(8_000, 7)]));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("refresh-update-files", () => {
  it("puts the signed installer in place and makes latest.yml, the blockmap and the sha256 from it", () => {
    const r = run(join(signedDir, NAME), releaseDir);
    expect(r.status, r.stderr).toBe(0);
    const signed = readFileSync(join(signedDir, NAME));
    expect(readFileSync(join(releaseDir, NAME)).equals(signed)).toBe(true);
    const sha512 = createHash("sha512").update(signed).digest("base64");
    const yml = readFileSync(join(releaseDir, "latest.yml"), "utf8");
    expect(yml.match(/sha512: (\S+)/g)).toEqual([`sha512: ${sha512}`, `sha512: ${sha512}`]);
    expect(yml).toContain(`size: ${signed.length}`);
    // What is not about the file stays as electron-builder wrote it.
    expect(yml).toContain("version: 1.2.3");
    expect(yml).toContain("releaseDate: '2026-12-11T17:48:22.630Z'");
    expect(readFileSync(join(releaseDir, `${NAME}.sha256`), "utf8")).toBe(
      `${createHash("sha256").update(signed).digest("hex")}  ${NAME}\n`,
    );
    expect(readFileSync(join(releaseDir, `${NAME}.blockmap`)).subarray(0, 2)).toEqual(
      Buffer.from([0x1f, 0x8b]),
    );
  });

  it("stops when latest.yml names another installer", () => {
    writeFileSync(
      join(releaseDir, "latest.yml"),
      "version: 9\nfiles:\n  - url: Other.exe\n    sha512: X\n    size: 1\npath: Other.exe\nsha512: X\n",
    );
    const r = run(join(signedDir, NAME), releaseDir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("does not name");
  });

  it("stops when there is no unsigned installer of that name to replace", () => {
    rmSync(join(releaseDir, NAME));
    const r = run(join(signedDir, NAME), releaseDir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("is missing");
  });
});
