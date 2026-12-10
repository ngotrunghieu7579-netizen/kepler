// Stages the back end for the installer: a standalone folder with kepler.js and host.js side by
// side and the production node_modules next to them. scripts/after-pack.cjs copies it to
// <install>\resources\kepler\ (electron-builder leaves node_modules out of its own copy rules), outside app.asar, so the
// native modules (better-sqlite3, sqlite-vec, onnxruntime-node, keyring) load as plain files.
//
// Run `pnpm --filter @kepler/backend build` first (the root `pnpm build` and `pnpm dist` do).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
cpSync(join(deployDir, "dist"), out, { recursive: true });
cpSync(join(deployDir, "node_modules"), join(out, "node_modules"), { recursive: true });
// The bundles are ES modules: Node needs this to read the .js files that way.
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify({ name: "kepler-backend", private: true, type: "module" }, null, 2)}\n`,
);
rmSync(deployDir, { recursive: true, force: true });

// Windows x64 only: drop the other platforms' native binaries (about 250 MB).
const nm = join(out, "node_modules");
const ort = join(nm, "onnxruntime-node", "bin", "napi-v6");
for (const platform of existsSync(ort) ? readdirSync(ort) : []) {
  for (const arch of readdirSync(join(ort, platform))) {
    if (platform !== "win32" || arch !== "x64")
      rmSync(join(ort, platform, arch), { recursive: true, force: true });
  }
  if (platform !== "win32") rmSync(join(ort, platform), { recursive: true, force: true });
}
const prebuilds = join(nm, "better-sqlite3", "prebuilds");
for (const file of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
  if (file !== "win32-x64.node") rmSync(join(prebuilds, file), { force: true });
}
console.log(`Staged the back end in ${out}`);
