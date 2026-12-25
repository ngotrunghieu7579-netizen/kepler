import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it.runIf(process.platform === "win32")(
  "manual install stops only local Memento and legacy Kepler MCP servers",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "Memento test "));
    const children: ChildProcess[] = [];
    try {
      const backend = join(dir, "resources", "kepler");
      mkdirSync(backend, { recursive: true });
      const script = join(backend, "kepler.js");
      writeFileSync(script, "setInterval(() => {}, 1000)");
      for (const name of ["Memento", "Kepler", "Claude"]) {
        copyFileSync(process.execPath, join(dir, `${name}.exe`));
      }
      function launch(name: string, command: string) {
        const child = spawn(join(dir, `${name}.exe`), [script, command], { windowsHide: true });
        children.push(child);
        return child;
      }
      const servers = [launch("Memento", "mcp"), launch("Kepler", "mcp")];
      const others = [launch("Claude", "mcp"), launch("Memento", "worker")];
      await Promise.all(children.map((child) => once(child, "spawn")));
      execFileSync("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve("build/stop-mcp.ps1"),
        dir,
      ]);
      await expect.poll(() => servers.every((child) => child.exitCode !== null)).toBe(true);
      for (const child of others) expect(child.exitCode).toBeNull();
    } finally {
      await Promise.all(
        children.map(async (child) => {
          if (child.exitCode === null && child.kill()) await once(child, "exit");
        }),
      );
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  20000,
);
