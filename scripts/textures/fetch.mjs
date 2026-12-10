// Downloads the raw texture maps listed in sources.json into assets-src/textures/ (git-ignored).
// Files already there are skipped. Run through `pnpm textures`, then process.mjs.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const rawDir = join(root, "assets-src", "textures");
const sources = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sources.json"), "utf8"),
);

const PAGES = {
  "Solar System Scope": "https://www.solarsystemscope.com/textures/",
  "Poly Haven": "https://polyhaven.com/a/moon_meteor_01",
  "Screaming Brain Studios": "https://opengameart.org/content/planet-surface-textures",
};

const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b) =>
  b.length > 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

function byHand(s, why) {
  const page = PAGES[s.source] ?? s.url;
  console.error(
    `Could not download ${s.file} (${why}). Download it by hand from ${page} and save it as ${join(rawDir, s.file)}, then run this again.`,
  );
  process.exit(1);
}

mkdirSync(rawDir, { recursive: true });

for (const s of sources) {
  const target = join(rawDir, s.file);
  if (existsSync(target)) {
    console.log(`have ${s.file}`);
    continue;
  }
  let res;
  try {
    res = await fetch(s.url, { headers: { "User-Agent": "Mozilla/5.0" } });
  } catch (error) {
    byHand(s, error instanceof Error ? error.message : String(error));
  }
  if (!res.ok) byHand(s, `HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  // A refusal page can come back as 200 with HTML, so check that the body is an image.
  if (!isJpeg(bytes) && !isPng(bytes)) byHand(s, "the response was not an image");
  // Write under another name first: a partial file must not count as downloaded next time.
  const partial = `${target}.part`;
  try {
    writeFileSync(partial, bytes);
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  console.log(`got  ${s.file} (${Math.round(bytes.length / 1024)} KB)`);
}
