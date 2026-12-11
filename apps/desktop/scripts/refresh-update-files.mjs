// Run after the installer has been code-signed (release.yml, the SignPath step).
//
// Signing changes the installer's bytes, so what electron-builder wrote beside the unsigned one no
// longer matches it: latest.yml (sha512 and size, which electron-updater checks after a download), the
// .blockmap (what a differential update downloads against) and the .sha256 file. This script puts the
// signed installer in place and makes those three again, with the same blockmap code electron-builder
// itself uses, so an installed copy can still update.
//
//   node scripts/refresh-update-files.mjs <signed installer> <release folder>
//
// <release folder> holds the unsigned installer of the same name, latest.yml, the .blockmap and the
// .sha256 file (apps/desktop/release). The signed installer replaces the unsigned one there.
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";

const [signedArg, releaseArg] = process.argv.slice(2);
if (!signedArg || !releaseArg) {
  console.error("Usage: node scripts/refresh-update-files.mjs <signed installer> <release folder>");
  process.exit(2);
}
const signed = resolve(signedArg);
const releaseDir = resolve(releaseArg);
const name = basename(signed);
const target = join(releaseDir, name);
const ymlFile = join(releaseDir, "latest.yml");

function fail(message) {
  console.error(`refresh-update-files: ${message}`);
  process.exit(1);
}

// The unsigned installer must be there: the signed one has to have the same name, or latest.yml and
// the release would name different files.
try {
  statSync(target);
} catch {
  fail(`${target} is missing: the signed installer must have the unsigned installer's name.`);
}
const signedSize = statSync(signed).size;
if (signedSize < statSync(target).size) {
  fail("the signed installer is smaller than the unsigned one; signing only adds a signature.");
}
if (signed !== target) copyFileSync(signed, target);

const sha512 = await new Promise((done, failed) => {
  const hash = createHash("sha512");
  createReadStream(target)
    .on("data", (chunk) => hash.update(chunk))
    .on("end", () => done(hash.digest("base64")))
    .on("error", failed);
});
const size = statSync(target).size;

// The same block map code electron-builder runs for the NSIS installer: this is what writes
// <installer>.blockmap. (differentialPackage is true, not "store-asar", so there are no regions.)
const requireFromBuilder = createRequire(
  createRequire(import.meta.url).resolve("electron-builder"),
);
const { buildBlockMap } = requireFromBuilder("app-builder-lib/out/targets/blockmap/blockmap");
const info = await buildBlockMap(target, "gzip", `${target}.blockmap`, undefined);
if (info.sha512 !== sha512 || info.size !== size)
  fail("the block map and the installer disagree about its hash or size.");

// latest.yml: change only the hash and the size; the version, the file name and releaseDate stay.
// Its shape is fixed by electron-builder (a files list of one, then path and sha512), so a changed
// shape is an error, not a guess.
const yml = readFileSync(ymlFile, "utf8");
if (!yml.includes(`path: ${name}`) || !yml.includes(`url: ${name}`))
  fail(`latest.yml does not name ${name}.`);
const lines = yml.split("\n");
let hashes = 0;
let sizes = 0;
const out = lines.map((line) => {
  if (/^\s*sha512: /.test(line)) {
    hashes++;
    return line.replace(/sha512: .*$/, `sha512: ${sha512}`);
  }
  if (/^\s*size: \d+\s*$/.test(line)) {
    sizes++;
    return line.replace(/size: \d+/, `size: ${size}`);
  }
  return line;
});
if (hashes !== 2 || sizes !== 1)
  fail(`latest.yml has ${hashes} sha512 and ${sizes} size lines; expected 2 and 1.`);
writeFileSync(ymlFile, out.join("\n"));

const sha256 = createHash("sha256").update(readFileSync(target)).digest("hex");
writeFileSync(`${target}.sha256`, `${sha256}  ${name}\n`, "ascii");

console.log(
  `${name}: ${size} bytes, sha512 ${sha512.slice(0, 16)}..., blockmap, latest.yml and .sha256 refreshed`,
);
