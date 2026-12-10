// Turns the raw maps in assets-src/textures/ into what the app ships, in
// apps/desktop/src/renderer/public/textures/:
//   <name>-2k.webp, <name>-1k.webp   grey surfaces, 2048 and 1024 wide (lossy WebP)
//   previews/<name>.webp             256 x 128
//   manifest.json                    what is there and who to credit
// Plain WebP, not KTX2 (Agreed 2026-12-04): three's Basis transcoder generates code at run time,
// which the app's content security policy refuses.
// Later the planets recolor these grey maps with a per-project ramp, so the grey level is the
// lookup value: load them as linear data, not as sRGB color.
//
//   node scripts/textures/process.mjs [--only <name>] [--out <dir>]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const rawDir = join(root, "assets-src", "textures");
const sources = JSON.parse(readFileSync(join(here, "sources.json"), "utf8"));

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = flag("--only");
const outDir =
  flag("--out") ?? join(root, "apps", "desktop", "src", "renderer", "public", "textures");

// Tuned so the whole folder stays under 8 MB (the textures test enforces it).
const WEBP_QUALITY = Number(process.env.KEPLER_TEXTURE_QUALITY ?? 80);
// Clip at the 2nd and 98th percentile, then keep headroom so nothing ends as hard black or white.
const LOW_PERCENTILE = 0.02;
const HIGH_PERCENTILE = 0.98;
const FLOOR = 40;
const CEILING = 216;
// The moon detail map is fine rock texture shared by every moon: keep only its small scale, so
// the big craters of the source don't read as blotches when it tiles.
const DETAIL = "moon-detail";
const DETAIL_BLUR_SIGMA = 16;
// A narrower range for it: it is multiplied in lightly, and its source has few grey levels.
const DETAIL_FLOOR = 56;
const DETAIL_CEILING = 200;

/**
 * Fades the top and bottom `fraction` of the rows to the grey just inside each band, rows being
 * replaced whole so the map still tiles sideways. A polar cap (a bright strip along an edge)
 * would otherwise read as a white pole on the planet. Full replacement over the outer half of the
 * band, then a smooth blend back to the original.
 */
function softenPolarBands(grey, width, height, fraction) {
  const band = Math.round(height * fraction);
  const sample = Math.round(height * 0.04);
  const rowsMean = (from, to) => {
    let sum = 0;
    for (let y = from; y < to; y++) for (let x = 0; x < width; x++) sum += grey[y * width + x];
    return sum / ((to - from) * width);
  };
  const refs = [rowsMean(band, band + sample), rowsMean(height - band - sample, height - band)];
  for (let y = 0; y < band; y++) {
    const u = Math.min(1, (1 - y / band) * 2);
    const t = u * u * (3 - 2 * u);
    for (const [row, ref] of [
      [y, refs[0]],
      [height - 1 - y, refs[1]],
    ]) {
      for (let x = 0; x < width; x++) {
        const i = row * width + x;
        grey[i] = Math.round(grey[i] * (1 - t) + ref * t);
      }
    }
  }
}

/** Greyscale, then stretch the 2nd to 98th percentile into FLOOR..CEILING. */
async function normalisedGrey(file, highPass, softenPoles = 0) {
  const { data, info } = await sharp(join(rawDir, file))
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let grey =
    info.channels === 1 ? data : Buffer.from(data.filter((_, i) => i % info.channels === 0));
  if (highPass) {
    // Blur a copy that wraps around its edges, so the result still tiles, and subtract it.
    const pad = DETAIL_BLUR_SIGMA * 4;
    const wide = await sharp(grey, { raw: { width: info.width, height: info.height, channels: 1 } })
      .extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "repeat" })
      .blur(DETAIL_BLUR_SIGMA)
      .extractChannel(0) // extend() turns a grey image into three channels
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (wide.info.channels !== 1) throw new Error("The blurred detail map is not grey");
    const blurred = Buffer.alloc(grey.length);
    for (let y = 0; y < info.height; y++) {
      const from = (y + pad) * wide.info.width + pad;
      wide.data.copy(blurred, y * info.width, from, from + info.width);
    }
    grey = Buffer.from(grey.map((v, i) => Math.min(255, Math.max(0, v - blurred[i] + 128))));
  }
  if (softenPoles > 0) softenPolarBands(grey, info.width, info.height, softenPoles);
  const histogram = new Array(256).fill(0);
  for (const v of grey) histogram[v]++;
  const at = (fraction) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += histogram[v];
      if (seen >= fraction * grey.length) return v;
    }
    return 255;
  };
  const low = at(LOW_PERCENTILE);
  const high = Math.max(at(HIGH_PERCENTILE), low + 1);
  const [floor, ceiling] = highPass ? [DETAIL_FLOOR, DETAIL_CEILING] : [FLOOR, CEILING];
  const out = Buffer.alloc(grey.length);
  for (let i = 0; i < grey.length; i++) {
    const t = Math.min(1, Math.max(0, (grey[i] - low) / (high - low)));
    out[i] = Math.round(floor + t * (ceiling - floor));
  }
  return { grey: out, width: info.width, height: info.height, low, high };
}

for (const s of sources) {
  if (!existsSync(join(rawDir, s.file))) {
    console.error(`Missing ${join(rawDir, s.file)}. Run the fetch step first (pnpm textures).`);
    process.exit(1);
  }
}

mkdirSync(join(outDir, "previews"), { recursive: true });
for (const s of sources) {
  if (only && s.name !== only) continue;
  const { grey, width, height, low, high } = await normalisedGrey(
    s.file,
    s.name === DETAIL,
    s.softenPoles,
  );
  for (const [suffix, size] of [
    ["2k", 2048],
    ["1k", 1024],
  ]) {
    let image = sharp(Buffer.from(grey), { raw: { width, height, channels: 1 } });
    if (size !== width) image = image.resize({ width: size, kernel: "lanczos3" });
    await image
      .webp({ quality: WEBP_QUALITY, effort: 5 })
      .toFile(join(outDir, `${s.name}-${suffix}.webp`));
  }
  await sharp(Buffer.from(grey), { raw: { width, height, channels: 1 } })
    .resize(256, 128, { fit: "cover", kernel: "mitchell" })
    .webp({ quality: 82 })
    .toFile(join(outDir, "previews", `${s.name}.webp`));
  console.log(
    `${s.name}: levels ${low}..${high} stretched to ${s.name === DETAIL ? `${DETAIL_FLOOR}..${DETAIL_CEILING}` : `${FLOOR}..${CEILING}`}`,
  );
}

if (!only) {
  const names = new Set(sources.map((s) => s.name));
  // Drop outputs of surfaces that are no longer listed.
  for (const dir of [outDir, join(outDir, "previews")]) {
    for (const f of readdirSync(dir)) {
      // A .ktx2 left from the first version of this script goes too.
      if (f.endsWith(".ktx2")) rmSync(join(dir, f));
      const m = /^(.+?)(-[12]k)?\.webp$/.exec(f);
      if (m && !names.has(m[1])) rmSync(join(dir, f));
    }
  }
  const moonDetail = DETAIL;
  const credits = [];
  for (const s of sources) {
    if (!credits.some((c) => c.source === s.source && c.licence === s.licence)) {
      credits.push({ source: s.source, licence: s.licence });
    }
  }
  const manifest = {
    surfaces: sources
      .filter((s) => s.name !== moonDetail)
      .map((s) => ({ name: s.name, source: s.source, licence: s.licence })),
    moonDetail,
    // Everyone who must be credited, including for the moon detail map (Settings, About).
    credits,
    // The grey levels the maps span, for the shader that stretches them onto a ramp.
    greyRange: { surfaces: [FLOOR, CEILING], moonDetail: [DETAIL_FLOOR, DETAIL_CEILING] },
  };
  // Keep the two-number ranges on one line, as Biome formats them.
  const json = JSON.stringify(manifest, null, 2).replace(/\[\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2]");
  writeFileSync(join(outDir, "manifest.json"), `${json}\n`);
}
