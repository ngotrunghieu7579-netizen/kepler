// The material behind the Mac windows: which one, and what happens when it can't be had.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGlass, glassPath } from "../src/main/glass";

const handle = Buffer.alloc(8, 1);
const window = () => ({ getNativeWindowHandle: () => handle, setVibrancy: vi.fn() });
const log = () => ({ write: vi.fn() });

describe("the glass behind a window", () => {
  it("is Liquid Glass when macOS has it, else the older blur", () => {
    for (const [kind, name] of [
      [2, "glass"],
      [1, "blur"],
    ] as const) {
      const attach = vi.fn(() => kind);
      const win = window();
      const glass = createGlass("/x", log(), {
        platform: "darwin",
        blur: false,
        load: () => ({ attach }),
      });
      expect(glass(win, 22)).toBe(name);
      expect(attach).toHaveBeenCalledWith(handle, 22, false);
      expect(win.setVibrancy).not.toHaveBeenCalled();
    }
  });

  it("uses behind-window blending only for the main sidebar", () => {
    const attach = vi.fn(() => 1);
    const glass = createGlass("/x", log(), {
      platform: "darwin",
      blur: false,
      load: () => ({ attach }),
    });
    glass(window(), 0, "sidebar");
    expect(attach).toHaveBeenLastCalledWith(handle, 0, true);
    glass(window(), 0);
    expect(attach).toHaveBeenLastCalledWith(handle, 0, false);
  });

  it("falls back to Electron's blur, and says why, when the module is missing or fails", () => {
    const missing = log();
    const win = window();
    const none = createGlass("/x", missing, {
      platform: "darwin",
      load: () => {
        throw new Error("no such file");
      },
    });
    expect(none(win)).toBe("blur");
    expect(win.setVibrancy).toHaveBeenCalledWith("sidebar");
    expect(missing.write.mock.calls[0]?.[0]).toContain("no such file");

    const broken = log();
    const fails = createGlass("/x", broken, {
      platform: "darwin",
      load: () => ({
        attach: () => {
          throw new Error("no view");
        },
      }),
    });
    expect(fails(win, 22)).toBe("blur");
    expect(win.setVibrancy).toHaveBeenLastCalledWith("popover");
    expect(broken.write.mock.calls[0]?.[0]).toContain("no view");
  });

  it("does nothing on Windows", () => {
    const load = vi.fn();
    const win = window();
    expect(createGlass("/x", log(), { platform: "win32", load })(win)).toBe("none");
    expect(load).not.toHaveBeenCalled();
    expect(win.setVibrancy).not.toHaveBeenCalled();
  });

  it("is beside the back end when installed", () => {
    expect(glassPath(true, join("/R"), "/a")).toBe(join("/R", "glass.node"));
    expect(glassPath(false, "/R", join("/a"))).toBe(
      join("/a", "native", "mac", "build", "glass.node"),
    );
  });

  const built = resolve(__dirname, "..", "native", "mac", "build", "glass.node");
  it.runIf(process.platform === "darwin" && existsSync(built))(
    "refuses anything that isn't a window handle",
    () => {
      const module = createRequire(__filename)(built) as { attach(...args: unknown[]): number };
      expect(module.attach()).toBe(0);
      expect(module.attach("window", 0, false)).toBe(0);
      expect(module.attach(Buffer.alloc(3), 0, false)).toBe(0);
      expect(module.attach(Buffer.alloc(8), 0, false)).toBe(0);
    },
  );
});
