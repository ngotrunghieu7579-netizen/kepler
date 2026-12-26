// The workspace and Settings use AppKit's behind-window blur. Floating panels use Liquid Glass on macOS 26+
// and the same blur fallback on earlier versions.
// The page decides where it shows by being transparent there, and covers it when the person asked
// macOS for less transparency or more contrast (tokens.css). Nothing here on Windows.
import { createRequire } from "node:module";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import type { AppLog } from "./log";

interface GlassModule {
  attach(handle: Buffer, radius: number, blur: boolean): number;
}

export type Material = "glass" | "blur" | "none";

/** Beside the back end in an installed app; where scripts/build-mac-glass.mjs leaves it otherwise. */
export function glassPath(packaged: boolean, resources: string, appPath: string): string {
  return packaged
    ? join(resources, "glass.node")
    : join(appPath, "native", "mac", "build", "glass.node");
}

export function createGlass(
  path: string,
  log: Pick<AppLog, "write">,
  {
    platform = process.platform,
    // For checking the look before macOS 26 on a newer Mac.
    blur = process.env.KEPLER_GLASS === "blur",
    load = (file: string) => createRequire(__filename)(file) as GlassModule,
  } = {},
): (
  win: Pick<BrowserWindow, "getNativeWindowHandle" | "setVibrancy">,
  radius?: number,
  material?: "sidebar" | "panel",
) => Material {
  let module: GlassModule | null = null;
  if (platform === "darwin") {
    try {
      module = load(path);
    } catch (error) {
      log.write(`[glass] not loaded: ${(error as Error).message}`);
    }
  }
  return (win, radius = 0, material = "panel") => {
    if (platform !== "darwin") return "none";
    try {
      const kind =
        module?.attach(win.getNativeWindowHandle(), radius, blur || material === "sidebar") ?? 0;
      if (kind > 0) return kind === 2 ? "glass" : "blur";
    } catch (error) {
      log.write(`[glass] not attached: ${(error as Error).message}`);
    }
    // Electron's own blur, so a page made to be seen through is never over nothing.
    win.setVibrancy(radius > 0 ? "popover" : "sidebar");
    return "blur";
  };
}
