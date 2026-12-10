import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const KEPLER_JS = fileURLToPath(new URL("../dist/kepler.js", import.meta.url));

/** Runs the built `kepler` command with system Node. */
export function runKepler(
  args: string[],
  opts: { dataDir: string; stdin?: string; env?: NodeJS.ProcessEnv },
) {
  const started = performance.now();
  const r = spawnSync(process.execPath, [KEPLER_JS, ...args], {
    input: opts.stdin ?? "",
    env: { ...process.env, ...opts.env, KEPLER_DATA_DIR: opts.dataDir },
    encoding: "utf8",
    timeout: 15_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, ms: performance.now() - started };
}
