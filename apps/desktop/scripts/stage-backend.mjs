// Stages the back end for the installer: a standalone folder with kepler.js and host.js side by
// side and the production node_modules next to them. scripts/after-pack.cjs copies it to
// the app's resources folder, kepler/ (electron-builder leaves node_modules out of its own copy rules),
// outside app.asar, so the native modules (better-sqlite3, sqlite-vec, onnxruntime-node, keyring) load
// as plain files. It stages for the machine it runs on: each OS builds its own app (no cross-builds).
//
// Run `pnpm --filter @kepler/backend build` first (the root `pnpm build` and `pnpm dist` do).
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(desktop, "..", "..");
const stage = join(desktop, "stage");
const deployDir = join(stage, "deploy");
const out = join(stage, "kepler");

const dist = join(repo, "packages", "backend", "dist");
for (const file of ["kepler.js", "host.js"]) {
  if (!existsSync(join(dist, file))) {
    console.error(
      `${join(dist, file)} is missing. Run \`pnpm --filter @kepler/backend build\` first.`,
    );
    process.exit(1);
  }
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// pnpm is pnpm.cmd on Windows, which Node won't start without a shell. The one path is quoted by hand.
// Hoisted: a flat node_modules (no .pnpm folder of links) that copies like any other folder.
const deploy = spawnSync(
  `pnpm --filter @kepler/backend deploy --prod --legacy --ignore-scripts --config.node-linker=hoisted "${deployDir}"`,
  { cwd: repo, shell: true, stdio: "inherit", windowsHide: true },
);
if (deploy.status !== 0) {
  console.error("pnpm deploy failed.");
  process.exit(1);
}

mkdirSync(out, { recursive: true });
// node_modules/.bin holds only command shims: symlinks on a Mac (.cmd files on Windows), which the
// app never runs. A copied link would point back into stage/deploy, deleted below, and a dangling
// link inside Kepler.app fails `codesign --verify --strict`. Any other link is copied as it is.
rmSync(join(deployDir, "node_modules", ".bin"), { recursive: true, force: true });
cpSync(join(deployDir, "dist"), out, { recursive: true, verbatimSymlinks: true });
cpSync(join(deployDir, "node_modules"), join(out, "node_modules"), {
  recursive: true,
  verbatimSymlinks: true,
});
// The bundles are ES modules: Node needs this to read the .js files that way.
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify({ name: "kepler-backend", private: true, type: "module" }, null, 2)}\n`,
);
rmSync(deployDir, { recursive: true, force: true });
writeFileSync(join(out, "THIRD-PARTY-LICENSES.txt"), bundledLicences());

// This machine's platform and architecture only (win32-x64, darwin-arm64): drop the other
// platforms' native binaries (about 250 MB). sqlite-vec and keyring install only this machine's
// package already.
const nm = join(out, "node_modules");
const host = { platform: process.platform, arch: process.arch };
const ort = join(nm, "onnxruntime-node", "bin", "napi-v6");
for (const platform of existsSync(ort) ? readdirSync(ort) : []) {
  for (const arch of readdirSync(join(ort, platform))) {
    if (platform !== host.platform || arch !== host.arch)
      rmSync(join(ort, platform, arch), { recursive: true, force: true });
  }
  if (platform !== host.platform) rmSync(join(ort, platform), { recursive: true, force: true });
}
const prebuilds = join(nm, "better-sqlite3", "prebuilds");
for (const file of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
  if (file !== `${host.platform}-${host.arch}.node`) rmSync(join(prebuilds, file), { force: true });
}

const { removed, left } = pruneNodeModules(nm);
console.log(`Staged the back end in ${out} (${left} files; ${removed} unused files left out)`);

/**
 * Leaves out of node_modules what the back end never loads, so the installer has fewer files to
 * write: every file of an install and an update is unpacked, copied and scanned one by one, and
 * the file count, not the size, is what made an update take a minute or more (2026-12-17: 6,822
 * files, 3,815 of them maps, typings, TypeScript sources and readmes). Licences stay.
 */
function pruneNodeModules(root) {
  // Whole folders the back end never loads:
  // - onnxruntime-web: transformers' Node build carries its own copy inline and loads onnxruntime-node.
  // - transformers' src: the package's exports point at dist/ only.
  // - better-sqlite3's C sources: it loads its prebuilt .node file.
  // - @types: typings only.
  const unusedDirs = [
    "onnxruntime-web",
    join("@huggingface", "transformers", "src"),
    join("better-sqlite3", "deps"),
    join("better-sqlite3", "src"),
    "@types",
  ];
  let removed = 0;
  for (const dir of unusedDirs) {
    const path = join(root, dir);
    if (!existsSync(path)) continue;
    removed += countFiles(path);
    rmSync(path, { recursive: true, force: true });
  }
  let left = 0;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (isUnusedFile(entry.name)) {
        rmSync(path, { force: true });
        removed++;
      } else left++;
    }
  };
  visit(root);
  return { removed, left };
}

/**
 * The licences of the packages tsup bundled into the .js files (the AI SDKs and what they use): those
 * have no folder in node_modules to carry their own.
 */
function bundledLicences() {
  const { inputs } = JSON.parse(readFileSync(join(dist, "metafile-esm.json"), "utf8"));
  const folders = new Map();
  for (const input of Object.keys(inputs)) {
    const match = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(input);
    if (match) folders.set(match[0], resolve(repo, "packages", "backend", match[0]));
  }
  const texts = [...folders.values()].map((folder) => {
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((f) => f.isFile() && /^(licen[cs]e|copying|notice)/i.test(f.name))
      .map((f) => readFileSync(join(folder, f.name), "utf8").trim());
    const licence = typeof pkg.license === "string" ? pkg.license : "see below";
    return [`${pkg.name} ${pkg.version} (${licence})`, ...files].join("\n\n");
  });
  return `${texts.sort().join(`\n\n${"-".repeat(80)}\n\n`)}\n`;
}

/** Source maps, TypeScript typings and sources, and readmes and changelogs; never a licence. */
function isUnusedFile(name) {
  if (/licen[cs]e|copying|notice/i.test(name)) return false;
  return /\.(map|ts|mts|cts|md|markdown)$/i.test(name);
}

function countFiles(dir) {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    n += entry.isDirectory() ? countFiles(join(dir, entry.name)) : 1;
  }
  return n;
}
