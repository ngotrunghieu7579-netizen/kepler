import { isAbsolute, join, resolve } from "node:path";

/**
 * The data folder for a development run: <repo>\.dev-data unless KEPLER_DATA_DIR names
 * another absolute folder. The real %USERPROFILE%\Kepler is refused, however it is spelled,
 * and so is the folder the app used before it was renamed (%USERPROFILE%\Loom), so a dev build
 * (which may carry a newer migration) can never touch real memories.
 */
export function devDataDir(
  env: Record<string, string | undefined>,
  repo: string,
  home: string,
): string {
  const value = env.KEPLER_DATA_DIR?.trim();
  if (!value) return join(repo, ".dev-data");
  if (!isAbsolute(value))
    throw new Error(`KEPLER_DATA_DIR must be an absolute path (got "${value}").`);
  const normalize = (p: string) =>
    resolve(p)
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  if (
    [join(home, "Kepler"), join(home, "Loom")].some((real) => normalize(value) === normalize(real))
  ) {
    throw new Error(
      `A development run refuses the real data folder (${value}). Unset KEPLER_DATA_DIR to use .dev-data.`,
    );
  }
  return value;
}
