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

/**
 * The installed app's data folder: %USERPROFILE%\Kepler, or KEPLER_DATA_DIR when it names an absolute
 * folder (a tester's sandbox). A relative one is refused: the back end would refuse it too, and
 * the app could not start.
 */
export function packagedDataDir(env: Record<string, string | undefined>, home: string): string {
  const value = env.KEPLER_DATA_DIR?.trim();
  if (!value) return join(home, "Kepler");
  if (!isAbsolute(value))
    throw new Error(`KEPLER_DATA_DIR must be an absolute path (got "${value}").`);
  return value;
}

/**
 * Where Electron keeps its profile, which also keys the one-Kepler-at-a-time lock (A-M4). Null keeps
 * the global profile: the installed app on the real %USERPROFILE%\Kepler, so a second launch hands
 * off to the open window. An installed app on any other folder (a tester's KEPLER_DATA_DIR), and
 * every development build, use `<data>\electron`: a launch on another folder never hands off to a
 * Kepler that works on different data, and two launches on the same folder still share one lock.
 */
export function instanceProfileDir(input: {
  packaged: boolean;
  dataDir: string;
  home: string;
}): string | null {
  const own = join(input.dataDir, "electron");
  if (!input.packaged) return own;
  const normalize = (p: string) => resolve(p).replace(/[/]+$/, "").toLowerCase();
  return normalize(input.dataDir) === normalize(join(input.home, "Kepler")) ? null : own;
}
