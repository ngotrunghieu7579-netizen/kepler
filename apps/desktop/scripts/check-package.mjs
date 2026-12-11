// The full check of the packaged build: builds everything from scratch (`pnpm build`, then
// `pack:dir`) and checks the unpacked app this machine builds (test/package-contents.test.ts with
// KEPLER_PACKAGE_TEST=1): release\win-unpacked on Windows, release/mac-arm64/Kepler.app on a Mac.
// `pnpm dist` runs it first and makes the installer from exactly that checked folder; `pnpm dist:mac`
// runs it first, then builds the dmg and zip.
// Set KEPLER_FONTS_DIR when the repo has no fonts\ folder, or the font name and content checks are skipped.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// pnpm is pnpm.cmd on Windows, which Node won't start without a shell.
const r = spawnSync("pnpm exec vitest run test/package-contents.test.ts", {
  cwd: desktop,
  shell: true,
  stdio: "inherit",
  env: { ...process.env, KEPLER_PACKAGE_TEST: "1" },
});
process.exit(r.status ?? 1);
