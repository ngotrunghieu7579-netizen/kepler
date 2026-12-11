// What the installed app must not offer: Electron's default menu (Toggle Developer Tools, Reload,
// links to electronjs.org), permissions a page could ask for, and embedded web views.
// Editing keys (Ctrl+C, V, X, A, Z) in text fields don't need a menu on Windows: Chromium
// handles them itself. Without the menu, Ctrl+R, F5 and Ctrl+Shift+I do nothing.
import type { Menu as MenuType, Session, WebContents } from "electron";

/** The only permission the window uses: writing text to the clipboard (the Copy buttons). */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write"]);

export function permissionAllowed(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/** No menu at all when installed; the development build keeps Electron's (Reload, DevTools). */
export function applyAppMenu(
  menu: Pick<typeof MenuType, "setApplicationMenu">,
  packaged: boolean,
): void {
  if (packaged) menu.setApplicationMenu(null);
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
