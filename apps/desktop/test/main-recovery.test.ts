// The main process's parts of the beta fixes that need no window: the restart cap (G-1), the log
// (G-12, G-30), Copy diagnostics (G-13), the packaged data folder (G-35), and the menu and
// permission rules (G-16, G-34).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const { afterExit, errorLine, FRESH_INSTALL_MS, isFreshInstall, MAX_FAILED_STARTS, restartDelay } =
  await import("../src/main/host");
const { createLog, LOG_FILE } = await import("../src/main/log");
const { diagnosticsText, redactPaths } = await import("../src/main/diagnostics");
const { packagedDataDir } = await import("../src/main/data-dir");
const { applyAppMenu, permissionAllowed } = await import("../src/main/hardening");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "kepler-main-"));
  dirs.push(d);
  return d;
};

describe("the host restart cap (G-1)", () => {
  it("gives up after three failed starts in a row", () => {
    let count = 0;
    const seen: boolean[] = [];
    for (let i = 0; i < MAX_FAILED_STARTS; i++) {
      const next = afterExit(count, false);
      count = next.failedStarts;
      seen.push(next.giveUp);
    }
    expect(seen).toEqual([false, false, true]);
  });

  it("starts counting again after a host that was up dies", () => {
    expect(afterExit(2, true)).toEqual({ failedStarts: 0, giveUp: false });
  });

  it("never gives up while an installer may still be writing the files", () => {
    expect(afterExit(MAX_FAILED_STARTS + 5, false, true)).toEqual({
      failedStarts: MAX_FAILED_STARTS + 6,
      giveUp: false,
    });
  });

  it("waits 1 s, then doubles, but never more than 5 s", () => {
    expect([1, 2, 3, 4, 20].map(restartDelay)).toEqual([1000, 2000, 4000, 5000, 5000]);
  });
});

describe("a Kepler opened during an update's install", () => {
  const now = Date.parse("2026-12-11T17:15:00Z");

  it("counts back-end files written in the last ten minutes as a fresh install", () => {
    expect(isFreshInstall(now - 30_000, now)).toBe(true);
    expect(isFreshInstall(now - FRESH_INSTALL_MS, now)).toBe(false);
    expect(isFreshInstall(undefined, now)).toBe(false);
  });

  it("shows the error line, not the Node.js version Node prints after it", () => {
    const stderr = [
      "node:internal/modules/package_json_reader:331",
      "  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);",
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'sqlite-vec' imported from C:\\x\\chunk.js",
      "    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:331:9)",
      "}",
      "",
      "Node.js v24.22.3",
    ].join("\r\n");
    expect(errorLine(stderr)).toMatch(
      /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package 'sqlite-vec'/,
    );
    expect(errorLine("Node.js v24.22.3")).toBeUndefined();
  });
});

describe("the app log (G-12, G-30)", () => {
  it("writes lines to <data>\\logs\\app.log and reads the last ones back", () => {
    const data = tempDir();
    const log = createLog(data);
    log.write("[host] error one");
    log.write("[host] error two");
    expect(readFileSync(join(data, "logs", LOG_FILE), "utf8")).toMatch(/error one\n.*error two\n$/);
    expect(log.tail(1)[0]).toMatch(/error two$/);
  });

  it("keeps three files when it is full", () => {
    const data = tempDir();
    const log = createLog(data, 200);
    for (let i = 0; i < 40; i++) log.write(`line ${i} ${"x".repeat(40)}`);
    expect(readdirSync(join(data, "logs")).sort()).toEqual(["app.1.log", "app.2.log", "app.log"]);
    expect(log.tail(1)[0]).toMatch(/line 39 /);
  });
});

describe("Copy diagnostics (G-13)", () => {
  it("names the version, Windows, the back end and the extra lines, with every path replaced", () => {
    const text = diagnosticsText({
      version: "0.0.0",
      packaged: true,
      host: {
        status: "failed",
        problem: {
          kind: "unreadable",
          message: "Memento can't open its data file. It may be damaged.",
          path: "C:\\Users\\me\\Kepler\\kepler.db",
          detail: "file is not a database",
          canRestore: true,
        },
      },
      extra: "Claude Code: connected\nJobs: 1 waiting, 0 running, 0 failed",
      logLines: [
        "2026-12-08T00:00:00Z [host] error could not read C:\\Users\\me\\Kepler\\projects\\secret-plan\\Launch notes.md",
      ],
      osRelease: "10.0.26200",
    });
    expect(text).toContain("Memento version: 0.0.0");
    expect(text).toContain("Windows version: 10.0.26200");
    expect(text).toContain("Back end: failed (unreadable): file is not a database");
    expect(text).toContain("Claude Code: connected");
    expect(text).toContain("Jobs: 1 waiting");
    expect(text).not.toContain("secret-plan");
    expect(text).toContain("<path>");
  });

  it("keeps only the last 50 log lines", () => {
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i}`);
    const text = diagnosticsText({
      version: "1",
      packaged: false,
      host: { status: "ready" },
      logLines: lines,
    });
    expect(text).toContain("line 79");
    expect(text).toContain("line 30");
    expect(text).not.toContain("line 29\n");
  });

  it("leaves nothing of a path with spaces: a user name, a project folder, a document title", () => {
    const roots = { dataDir: "C:\\Users\\John Smith\\Kepler", home: "C:\\Users\\John Smith" };
    const cases = [
      "could not read C:\\Users\\me\\Kepler\\projects\\secret-plan\\Launch notes for Acme deal.md",
      "open C:\\Users\\John Smith\\Kepler\\kepler.db failed",
      'read "C:\\Users\\alex\\Memory app dev\\docs\\x.md" ok',
      "open 'C:\\Users\\me\\Kepler\\projects\\Acme merger.md'",
      "watch c:/users/john smith/kepler/projects/Board pack/Q3 plan.md",
      "home is C:\\Users\\John Smith and data is c:/users/JOHN SMITH/Kepler",
      "at /home/John Smith/Kepler/projects/Acme deal/notes.md",
    ];
    for (const line of cases) {
      const out = redactPaths(line, roots);
      for (const secret of [
        "John",
        "Smith",
        "secret-plan",
        "Launch",
        "Acme",
        "Memory app",
        "Board",
        "Q3",
        "merger",
      ]) {
        expect(out, `${line} -> ${out}`).not.toMatch(new RegExp(secret, "i"));
      }
    }
    expect(redactPaths('read "C:\\Users\\alex\\Memory app dev\\docs\\x.md" ok', roots)).toBe(
      'read "<path>" ok',
    );
    expect(
      redactPaths("home is C:\\Users\\John Smith and data is c:/users/JOHN SMITH/Kepler", roots),
    ).toBe("home is <home> and data is <data>");
  });

  it("uses the data folder it is given in the whole text", () => {
    const text = diagnosticsText({
      version: "1",
      packaged: true,
      host: { status: "ready" },
      dataDir: "D:\\Kepler data\\Jane Doe",
      logLines: ["moved D:\\Kepler data\\Jane Doe\\projects\\Top secret\\Plan A.md"],
    });
    expect(text).not.toMatch(/Jane|Top secret|Plan A/);
  });

  it("replaces UNC and forward-slash paths too", () => {
    // An unquoted path runs to the end of the line: its names may hold spaces.
    expect(redactPaths("at \\\\server\\share\\x.md")).toBe("at <path>");
    expect(redactPaths("at /home/me/notes.md")).toBe("at <path>");
    expect(redactPaths('from "\\\\server\\share\\x.md" and "/home/me/my notes.md" ok')).toBe(
      'from "<path>" and "<path>" ok',
    );
    // A '-quoted path (Node's ENOENT and EPERM messages) may hold an apostrophe: it runs to the
    // end of the line too.
    expect(redactPaths("from '\\\\server\\share\\x.md' and more")).toBe("from '<path>");
  });

  it("leaves nothing of a '-quoted path with an apostrophe in it (fix round 2)", () => {
    const cases = [
      "ENOENT: no such file or directory, open 'D:\\Work\\Acme\\John's plan.md'",
      "EPERM: operation not permitted, open 'D:\\Work\\Acme\\Don't forget launch plan.md'",
      "open '/home/me/Acme deal/John's plan.md'",
    ];
    for (const line of cases) {
      const out = redactPaths(line);
      expect(out, `${line} -> ${out}`).not.toMatch(/Acme|John|plan|forget|launch|deal/);
      expect(out).toMatch(/open '<path>$/);
    }
    // Not paths: a fraction, a time, a count.
    expect(redactPaths("1/2 done at 10:30, 3 of 4")).toBe("1/2 done at 10:30, 3 of 4");
  });
});

describe("the installed app's data folder (G-35)", () => {
  // Each OS with its own paths: the code follows the host's path rules.
  const win = process.platform === "win32";
  const home = win ? "C:\\Users\\me" : "/Users/me";
  const sandbox = win ? "D:\\sandbox\\data" : "/Volumes/sandbox/data";

  it("uses %USERPROFILE%\\Kepler, an absolute KEPLER_DATA_DIR, and refuses a relative one", () => {
    expect(packagedDataDir({}, home)).toBe(join(home, "Kepler"));
    expect(packagedDataDir({ KEPLER_DATA_DIR: sandbox }, home)).toBe(sandbox);
    expect(() => packagedDataDir({ KEPLER_DATA_DIR: "data" }, home)).toThrow(
      /must be an absolute path/,
    );
  });
});

describe("menu and permissions (G-16, G-34)", () => {
  it("removes the menu only when installed, on Windows", () => {
    const setApplicationMenu = vi.fn();
    const buildFromTemplate = vi.fn();
    applyAppMenu({ setApplicationMenu, buildFromTemplate }, false, "win32");
    expect(setApplicationMenu).not.toHaveBeenCalled();
    applyAppMenu({ setApplicationMenu, buildFromTemplate }, true, "win32");
    expect(setApplicationMenu).toHaveBeenCalledWith(null);
    expect(buildFromTemplate).not.toHaveBeenCalled();
  });

  it("gives the installed Mac app the standard menus, so Cmd+C, V and Q work", () => {
    const built = { menu: true };
    const setApplicationMenu = vi.fn();
    const buildFromTemplate = vi.fn(() => built);
    applyAppMenu(
      { setApplicationMenu, buildFromTemplate } as unknown as Parameters<typeof applyAppMenu>[0],
      true,
      "darwin",
    );
    // What is in them: native-menu.test.ts.
    const template = (
      buildFromTemplate.mock.calls as unknown as [{ role?: string; label?: string }[]][]
    )[0]?.[0];
    expect(template?.map((m) => m.role ?? m.label)).toEqual([
      "appMenu",
      "File",
      "Edit",
      "View",
      "windowMenu",
    ]);
    expect(setApplicationMenu).toHaveBeenCalledWith(built);
  });

  it("denies every permission but writing to the clipboard", () => {
    for (const p of ["media", "notifications", "geolocation", "openExternal", "clipboard-read"]) {
      expect(permissionAllowed(p)).toBe(false);
    }
    expect(permissionAllowed("clipboard-sanitized-write")).toBe(true);
  });
});
