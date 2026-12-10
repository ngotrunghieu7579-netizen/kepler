import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

// The planet surface maps (space spec §6.4): grey WebP at 2K and 1K, plus small previews, made by
// `pnpm textures`. The raw downloads are never committed; only these processed files are.
const TEXTURES = fileURLToPath(new URL("../src/renderer/public/textures/", import.meta.url));
const SOURCES = fileURLToPath(new URL("../../../scripts/textures/sources.json", import.meta.url));

type Manifest = {
  surfaces: { name: string; source: string; licence: string }[];
  moonDetail: string;
  credits: { source: string; licence: string }[];
};

const manifest: Manifest = JSON.parse(readFileSync(join(TEXTURES, "manifest.json"), "utf8"));
const REAL_NAME = /mercury|venus|earth|mars|jupiter|saturn|uranus|neptune|pluto|moon$/i;

function folderBytes(dir: string): number {
  return readdirSync(dir, { withFileTypes: true }).reduce(
    (sum, e) =>
      sum + (e.isDirectory() ? folderBytes(join(dir, e.name)) : statSync(join(dir, e.name)).size),
    0,
  );
}

const ids = [...manifest.surfaces.map((s) => s.name), manifest.moonDetail];

describe("planet textures", () => {
  it("lists 8 to 12 surfaces and the moon detail map", () => {
    expect(manifest.surfaces.length).toBeGreaterThanOrEqual(8);
    expect(manifest.surfaces.length).toBeLessThanOrEqual(12);
    expect(manifest.moonDetail).toBe("moon-detail");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names no surface after a real planet", () => {
    // `moon-detail` is the one allowed name that ends in moon-like text.
    for (const s of manifest.surfaces) {
      expect(s.name, s.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(s.name, s.name).not.toMatch(REAL_NAME);
      expect(s.name, s.name).not.toBe("moon");
    }
  });

  it("keeps no raw file name in the shipped manifest", () => {
    expect(JSON.stringify(manifest)).not.toMatch(/\.(jpg|jpeg|png|tif)|2k_/i);
  });

  it("gives every surface a 2K and a 1K WebP and a preview", async () => {
    const isPowerOfTwo = (n = 0) => n > 0 && (n & (n - 1)) === 0;
    for (const name of ids) {
      for (const [suffix, width] of [
        ["2k", 2048],
        ["1k", 1024],
      ] as const) {
        const file = join(TEXTURES, `${name}-${suffix}.webp`);
        expect(existsSync(file), file).toBe(true);
        const meta = await sharp(file).metadata();
        expect(meta.format, file).toBe("webp");
        expect(meta.width, file).toBe(width);
        // Power-of-two sides: the surfaces are 2:1, the moon detail map is square.
        expect(isPowerOfTwo(meta.height), file).toBe(true);
        expect(meta.height, file).toBe(name === manifest.moonDetail ? width : width / 2);
        // Grey: the channels agree, so the red channel is the lookup value the ramp reads.
        const { channels } = await sharp(file).stats();
        const means = channels.slice(0, 3).map((c) => c.mean);
        expect(Math.max(...means) - Math.min(...means), file).toBeLessThan(1);
      }
      expect(existsSync(join(TEXTURES, "previews", `${name}.webp`)), name).toBe(true);
    }
  });

  it("ships no KTX2 file and no Basis transcoder", () => {
    // Plain WebP (Agreed 2026-12-04): the transcoder needs run-time code generation, which the
    // content security policy refuses.
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
      );
    expect(files(TEXTURES).filter((f) => /.ktx2?$|basis/i.test(f))).toEqual([]);
  });

  it("makes every preview a 256 by 128 grey WebP", async () => {
    for (const name of ids) {
      const { width, height, format } = await sharp(
        join(TEXTURES, "previews", `${name}.webp`),
      ).metadata();
      expect([name, format, width, height]).toEqual([name, "webp", 256, 128]);
    }
  });

  it("keeps every preview grey and soft: no hard black or white", async () => {
    for (const name of ids) {
      const { channels } = await sharp(join(TEXTURES, "previews", `${name}.webp`))
        .greyscale()
        .stats();
      const grey = channels[0];
      expect(grey?.min, name).toBeGreaterThanOrEqual(24);
      expect(grey?.max, name).toBeLessThanOrEqual(235);
    }
  });

  it("keeps the whole folder within 8 MB", () => {
    expect(folderBytes(TEXTURES)).toBeLessThanOrEqual(8 * 1024 * 1024);
  });

  it("credits every source it uses, with its licence", () => {
    const used = new Set(manifest.surfaces.map((s) => `${s.source}|${s.licence}`));
    const credited = new Set(manifest.credits.map((c) => `${c.source}|${c.licence}`));
    for (const u of used) expect(credited.has(u), u).toBe(true);
    // The moon detail map is Poly Haven's.
    expect(manifest.credits).toContainEqual({ source: "Poly Haven", licence: "CC0" });
    // Solar System Scope's maps are CC BY 4.0, so their credit must exist.
    expect(manifest.credits).toContainEqual({
      source: "Solar System Scope",
      licence: "CC BY 4.0",
    });
  });

  it("matches the source list the script reads", () => {
    const sources: { name: string; file: string; source: string; licence: string }[] = JSON.parse(
      readFileSync(SOURCES, "utf8"),
    );
    expect(sources.map((s) => s.name).sort()).toEqual([...ids].sort());
    for (const s of manifest.surfaces) {
      const src = sources.find((x) => x.name === s.name);
      expect([s.source, s.licence]).toEqual([src?.source, src?.licence]);
    }
  });
});
