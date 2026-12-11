import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { app } from "electron";
import { devDataDir, packagedDataDir } from "./data-dir";

export interface AppPaths {
  dataDir: string;
  hostEntry: string;
}

/**
 * Where everything lives. In development, everything stays inside the repo:
 * data in <repo>\.dev-data (never %USERPROFILE%\Kepler).
 * Installed: the back end is in <install>/resources/kepler/ (host.js beside kepler.js), data in
 * %USERPROFILE%\Kepler (KEPLER_DATA_DIR overrides it). The fonts (Chakra Petch, Martian Mono) are bundled with the page.
 */
export function resolvePaths(): AppPaths {
  if (!app.isPackaged) {
    const repo = resolve(app.getAppPath(), "..", "..");
    const dataDir = devDataDir(process.env, repo, homedir());
    return {
      dataDir,
      hostEntry: join(repo, "packages", "backend", "dist", "host.js"),
    };
  }
  const dataDir = packagedDataDir(process.env, homedir());
  return {
    dataDir,
    hostEntry: join(process.resourcesPath, "kepler", "host.js"),
  };
}
