// What the installed app must not offer: Electron's default menu (Toggle Developer Tools, Reload,
// links to electronjs.org), permissions a page could ask for, and embedded web views.
// Editing keys (Ctrl+C, V, X, A, Z) in text fields don't need a menu on Windows: Chromium
// handles them itself. Without the menu, Ctrl+R, F5 and Ctrl+Shift+I do nothing.
// A Mac is different: Cmd+C, V, X, A, Z and Cmd+Q work only through menu items with those roles, so
// the installed Mac app gets the standard menus (Kepler, Edit, Window) and nothing else.
import type { MenuItemConstructorOptions, Menu as MenuType, Session, WebContents } from "electron";

/** The only permission the window uses: writing text to the clipboard (the Copy buttons). */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write"]);

export function permissionAllowed(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/** The installed Mac app's menu bar: the app menu (About, Hide, Quit), Edit and Window, by role. */
export function macMenuTemplate(): MenuItemConstructorOptions[] {
  return [{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }];
}

/**
 * Installed: no menu at all on Windows, the standard roles on a Mac. The development build keeps
 * Electron's (Reload, DevTools).
 */
export function applyAppMenu(
  menu: Pick<typeof MenuType, "setApplicationMenu" | "buildFromTemplate">,
  packaged: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!packaged) return;
  menu.setApplicationMenu(platform === "darwin" ? menu.buildFromTemplate(macMenuTemplate()) : null);
}

export function denyPermissions(session: Session): void {
  session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permissionAllowed(permission)),
  );
  session.setPermissionCheckHandler((_contents, permission) => permissionAllowed(permission));
}

/** No <webview> may be attached to the window. */
export function refuseWebviews(contents: WebContents): void {
  contents.on("will-attach-webview", (event) => event.preventDefault());
}
