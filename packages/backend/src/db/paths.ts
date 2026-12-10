import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/**
 * The one rule every process uses to find the data folder:
 * KEPLER_DATA_DIR first, then %USERPROFILE%\Kepler.
 * A relative KEPLER_DATA_DIR is refused: hooks run in each project's folder, so it would
 * quietly give every project its own database.
 */
export function resolveDataDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const fromEnv = env.KEPLER_DATA_DIR?.trim();
  if (!fromEnv) return join(home, "Kepler");
  if (!isAbsolute(fromEnv)) {
    throw new Error(`KEPLER_DATA_DIR must be an absolute path (got "${fromEnv}").`);
  }
  return fromEnv;
}

export const DB_FILE = "kepler.db";

/**
 * When `kepler` runs from a development checkout (a folder above it holds pnpm-workspace.yaml
 * and packages/backend), its default data folder is <repo>\.dev-data, never the real
 * %USERPROFILE%\Kepler. Returns null for an installed copy.
 */
export function devCheckoutDataDir(scriptFile: string): string | null {
  let dir = dirname(scriptFile);
  for (;;) {
    if (
      existsSync(join(dir, "pnpm-workspace.yaml")) &&
      existsSync(join(dir, "packages", "backend"))
    ) {
      return join(dir, ".dev-data");
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
