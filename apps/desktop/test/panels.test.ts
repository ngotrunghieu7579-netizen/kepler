// The Mac's panel windows (Search, Settings, the notices): which the page may open, where they go.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));

const { createPanels } = await import("../src/main/panels");

type Handler = (...args: unknown[]) => void;
class FakeWindow {
  static made: FakeWindow[] = [];
  listeners = new Map<string, Handler>();
  zoom = 1;
  focused = false;
  destroyed = false;
  webContents = {
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    on: (name: string, handler: Handler) => void this.listeners.set(`contents:${name}`, handler),
    setZoomFactor: (z: number) => {
      this.zoom = z;
    },
    getZoomFactor: () => this.zoom,
  };
  setBounds = vi.fn();
  setSize = vi.fn();
  show = vi.fn();
  showInactive = vi.fn();
  hide = vi.fn();
  close = vi.fn();
  center = vi.fn();
  focus = vi.fn();
  isFocused = () => this.focused;
  isDestroyed = () => this.destroyed;
  isVisible = () => false;
  getContentBounds = () => ({ x: 100, y: 50, width: 1000, height: 700 });
  getBounds = this.getContentBounds;
  on = (name: string, handler: Handler) => void this.listeners.set(name, handler);
  once = (name: string, handler: Handler) => void this.listeners.set(name, handler);
  constructor() {
    FakeWindow.made.push(this);
  }
}

const main = () => new FakeWindow();
let glass: ReturnType<typeof vi.fn>;
let harden: ReturnType<typeof vi.fn>;
function setup(platform: NodeJS.Platform = "darwin") {
  const win = main();
  const panels = createPanels({ glass, harden, platform } as never);
  panels.serve(win as never);
  const open = (url: string, frameName: string) => panels.open(win as never, { url, frameName });
  const create = (frameName: string) => {
    const child = new FakeWindow();
    win.listeners.get("contents:did-create-window")?.(child, { frameName });
    return child;
  };
  return { win, panels, open, create };
}
beforeEach(() => {
  glass = vi.fn();
  harden = vi.fn();
});

describe("what the page may open", () => {
  it("is a known panel on an empty page, sandboxed and without the preload", () => {
    const { open } = setup();
    const answer = open("about:blank", "memento-search");
    expect(answer).toMatchObject({
      action: "allow",
      overrideBrowserWindowOptions: {
        show: false,
        frame: false,
        transparent: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      },
    });
    const options = (answer as { overrideBrowserWindowOptions: { webPreferences: object } })
      .overrideBrowserWindowOptions;
    expect(options.webPreferences).toHaveProperty("preload", undefined);
  });

  it.each([
    ["another name", "about:blank", "memento-other"],
    ["no name", "about:blank", ""],
    ["a web page", "https://example.com/", "memento-search"],
    ["a file", "file:///etc/hosts", "memento-search"],
  ])("is not %s", (_what, url, name) => {
    expect(setup().open(url, name)).toEqual({ action: "deny" });
  });

  it("is nothing on Windows", () => {
    expect(setup("win32").open("about:blank", "memento-search")).toEqual({ action: "deny" });
  });
});

describe("a panel window", () => {
  it("gets glass, the same guards and the window's zoom, and isn't one of the app's windows", () => {
    const { win, panels, create } = setup();
    win.zoom = 1.5;
    const child = create("memento-search");
    expect(glass).toHaveBeenCalledWith(child, 20);
    expect(harden).toHaveBeenCalledWith(child);
    expect(child.zoom).toBe(1.5);
    expect(panels.isPanel(child as never)).toBe(true);
    expect(panels.isPanel(win as never)).toBe(false);
  });

  it("closes search only when its native panel loses focus", () => {
    const { win, create } = setup();
    const search = create("memento-search");
    search.listeners.get("contents:blur")?.();
    expect(win.webContents.send).not.toHaveBeenCalled();
    search.listeners.get("blur")?.();
    expect(win.webContents.send).toHaveBeenCalledWith("kepler:palette-blur");
  });

  it("goes where the page says, in the page's zoomed pixels, and only Search takes the keys", () => {
    const { win, panels, create } = setup();
    win.zoom = 1.5;
    const search = create("memento-search");
    const toast = create("memento-toast");
    const bounds = { x: 10, y: 20, width: 100.4, height: 40 };
    panels.place(win as never, { name: "memento-search", open: true, focus: true, bounds });
    expect(search.setBounds).toHaveBeenCalledWith({ x: 115, y: 80, width: 151, height: 60 });
    expect(search.show).toHaveBeenCalled();
    panels.place(win as never, { name: "memento-toast", open: true, bounds });
    expect(toast.showInactive).toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("gives the window the keys back when it closes with them", () => {
    const { win, panels, create } = setup();
    const child = create("memento-search");
    panels.place(win as never, { name: "memento-search", open: false });
    expect(win.focus).not.toHaveBeenCalled();
    child.focused = true;
    panels.place(win as never, { name: "memento-search", open: false });
    expect(child.hide).toHaveBeenCalledTimes(2);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("closes with the main window", () => {
    const { win, create } = setup();
    const child = create("memento-settings");
    expect(glass).toHaveBeenCalledWith(child, 0, "sidebar");
    win.listeners.get("closed")?.();
    expect(child.close).toHaveBeenCalled();
  });

  it.each([
    [null],
    [{ name: "other", open: true }],
    [{ name: "memento-toast", open: true, bounds: { x: 0, y: 0, width: Number.NaN, height: 1 } }],
    [{ name: "memento-toast", open: true, bounds: { x: 0, y: 0, width: 99999, height: 1 } }],
  ])("refuses %j", (request) => {
    const { win, panels } = setup();
    expect(() => panels.place(win as never, request)).toThrow("Unknown panel");
  });
});
