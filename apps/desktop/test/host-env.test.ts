import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hostEnv, noClaude } from "../src/main/host-env";

describe("hostEnv", () => {
  it("gives the installed app's host its own executable and the data folder", () => {
    const env = hostEnv({ PATH: "p" }, "C:\\data", true, "C:\\app\\Kepler.exe");
    expect(env).toEqual({
      PATH: "p",
      KEPLER_DATA_DIR: "C:\\data",
      KEPLER_APP_EXE: "C:\\app\\Kepler.exe",
      KEPLER_AUTO_MODELS: "1",
    });
  });

  it("lets the installed app install its models by itself, unless told not to; development never does", () => {
    expect(hostEnv({ KEPLER_AUTO_MODELS: "0" }, "C:\\data", true, "x").KEPLER_AUTO_MODELS).toBe(
      "0",
    );
    expect(hostEnv({}, "C:\\data", false, "x").KEPLER_AUTO_MODELS).toBeUndefined();
  });

  it("leaves it out in development, even when the shell has one", () => {
    const env = hostEnv({ KEPLER_APP_EXE: "stray" }, "C:\\data", false, "C:\\electron.exe");
    expect(env.KEPLER_APP_EXE).toBeUndefined();
    expect(env.KEPLER_DATA_DIR).toBe("C:\\data");
  });

  it("points the dev checks' Claude at nothing, so they never run the real one", () => {
    for (const check of [{ KEPLER_CAPTURE_DIR: "C:\\shots" }, { KEPLER_WAIT_FOR: "Memories" }]) {
      const env = hostEnv(check, "C:\\data", false, "C:\\electron.exe");
      expect(env.KEPLER_CLAUDE_BIN).toBe(noClaude("C:\\data"));
    }
    expect(existsSync(noClaude("C:\\data"))).toBe(false);
  });

  it("keeps a Claude the caller chose, and leaves other runs alone", () => {
    const chosen = { KEPLER_CAPTURE_DIR: "C:\\shots", KEPLER_CLAUDE_BIN: "C:\\fake\\claude.exe" };
    expect(hostEnv(chosen, "C:\\data", false, "x").KEPLER_CLAUDE_BIN).toBe("C:\\fake\\claude.exe");
    expect(hostEnv({}, "C:\\data", false, "x").KEPLER_CLAUDE_BIN).toBeUndefined();
    const installed = hostEnv({ KEPLER_CAPTURE_DIR: "C:\\shots" }, "C:\\data", true, "x");
    expect(installed.KEPLER_CLAUDE_BIN).toBeUndefined();
  });

  it("treats a blank KEPLER_CLAUDE_BIN as unset: the dev checks still get a Claude that isn't there", () => {
    for (const blank of ["", "   "]) {
      const env = hostEnv(
        { KEPLER_CAPTURE_DIR: "C:\\shots", KEPLER_CLAUDE_BIN: blank },
        "C:\\data",
        false,
        "x",
      );
      expect(env.KEPLER_CLAUDE_BIN).toBe(noClaude("C:\\data"));
    }
  });
});
