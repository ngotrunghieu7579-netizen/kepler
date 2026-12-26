// What the installed app must not offer: Electron's default menu (Toggle Developer Tools, Reload,
// links to electronjs.org), permissions a page could ask for, and embedded web views.
// Editing keys (Ctrl+C, V, X, A, Z) in text fields don't need a menu on Windows: Chromium
// handles them itself. Without the menu, Ctrl+R, F5 and Ctrl+Shift+I do nothing.
// A Mac is different: Cmd+C, V, X, A, Z and Cmd+Q work only through menu items with those roles, so
// the installed Mac app gets the standard menus (Memento, File, Edit, View, Window), with the app's own
// commands where a Mac app keeps them, and nothing else.
import type { MenuItemConstructorOptions, Menu as MenuType, Session, WebContents } from "electron";
import type { MenuCommand } from "../shared/native";

/** The only permission the window uses: writing text to the clipboard (the Copy buttons). */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write"]);

export function permissionAllowed(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/**
 * The installed Mac app's menu bar. The page gets each key first and stops the ones it handles, so a
 * command with a key runs once: from the page, or from here when the menu itself is clicked. Undo
 * goes to the page, which undoes typing in a text field and the last change anywhere else.
 */
export function macMenuTemplate(
  command: (command: MenuCommand) => void,
): MenuItemConstructorOptions[] {
  const own = (label: string, key: MenuCommand): MenuItemConstructorOptions => ({
    label,
    accelerator: `Cmd+${key.toUpperCase()}`,
    click: () => command(key),
  });
  return [
    {
      role: "appMenu",
      submenu: [
        { role: "about" },
        { type: "separator" },
        own("Settings…", ","),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [own("New Memory", "n"), { type: "separator" }, { role: "close" }],
    },
    {
      label: "Edit",
      submenu: [
        own("Undo", "z"),
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [own("Search…", "k"), { type: "separator" }, { role: "togglefullscreen" }],
    },
    { role: "windowMenu" },
  ];
}

/**
 * Installed: no menu at all on Windows, the standard roles on a Mac. The development build keeps
 * Electron's (Reload, DevTools).
 */
export function applyAppMenu(
  menu: Pick<typeof MenuType, "setApplicationMenu" | "buildFromTemplate">,
  packaged: boolean,
  platform: NodeJS.Platform = process.platform,
  command: (command: MenuCommand) => void = () => {},
): void {
  if (!packaged) return;
  menu.setApplicationMenu(
    platform === "darwin" ? menu.buildFromTemplate(macMenuTemplate(command)) : null,
  );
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
