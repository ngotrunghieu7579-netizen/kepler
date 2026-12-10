// The full check of the packaged build: builds everything from scratch (`pnpm build`, then
// `pack:dir`) and checks release\win-unpacked (test/package-contents.test.ts with KEPLER_PACKAGE_TEST=1).
// `pnpm dist` runs it first and makes the installer from exactly that checked folder.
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
