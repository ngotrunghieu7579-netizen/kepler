import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Before the app was renamed its data lived in the old folder (db/previous-name.ts names it). The back end's
 * `kepler migrate-data` moves it over (db/previous-name.ts in the back end owns every rule); main only
 * starts it, and only when the database is not already in place. Main does no database work itself
 * (blueprint section 8), so this runs the command the way Claude's configs do: the app's own
 * executable acting as Node. Rejects with the command's message, which says what was left untouched.
 */
export function moveLegacyData(hostEntry: string, dataDir: string): Promise<void> {
  if (existsSync(join(dataDir, "kepler.db"))) return Promise.resolve();
  const keplerJs = join(dirname(hostEntry), "kepler.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [keplerJs, "migrate-data"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", KEPLER_DATA_DIR: dataDir },
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `kepler migrate-data exited with ${code}`));
    });
  });
}
