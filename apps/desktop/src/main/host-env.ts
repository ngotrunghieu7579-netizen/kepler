import { join } from "node:path";

/**
 * The environment the back-end host starts with. The installed app also tells it its own
 * executable (KEPLER_APP_EXE), which is what Connect puts in Claude's configs: the host runs
 * inside Kepler.exe, and Kepler.exe acts as Node for `kepler.js` with ELECTRON_RUN_AS_NODE=1.
 * A development run leaves it out, so Connect there uses a Node found on the PC.
 *
 * A development run with dev checks (KEPLER_CAPTURE_DIR or KEPLER_WAIT_FOR, see dev-checks.ts) gets a
 * KEPLER_CLAUDE_BIN that points at nothing unless the caller set one, so nothing the checks click can
 * start the real `claude` on the user's subscription: the back end then says Claude isn't found.
 */
export function hostEnv(
  base: Record<string, string | undefined>,
  dataDir: string,
  packaged: boolean,
  appExe: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base, KEPLER_DATA_DIR: dataDir };
  if (packaged) env.KEPLER_APP_EXE = appExe;
  else delete env.KEPLER_APP_EXE;
  // The installed app downloads the search and detection models by itself when they are missing.
  // A development run does only when asked (KEPLER_AUTO_MODELS=1), so no test pulls 485 MB.
  if (packaged && base.KEPLER_AUTO_MODELS === undefined) env.KEPLER_AUTO_MODELS = "1";
  const devChecks = !packaged && (base.KEPLER_CAPTURE_DIR || base.KEPLER_WAIT_FOR);
  // A blank value counts as unset: the back end would ignore it and look for the real `claude`.
  if (devChecks && !base.KEPLER_CLAUDE_BIN?.trim()) env.KEPLER_CLAUDE_BIN = noClaude(dataDir);
  return env;
}

/** A path that is never a file: the dev checks' "Claude isn't installed". */
export function noClaude(dataDir: string): string {
  return join(dataDir, "dev-checks-no-claude", "claude.exe");
}
