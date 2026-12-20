import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isOnboardingPatch,
  readFirstRunDone,
  readGraphicsQuality,
  readOnboarding,
  writeFirstRunDone,
  writeGraphicsQuality,
  writeOnboarding,
} from "../src/main/settings";

const fresh = () => mkdtempSync(join(tmpdir(), "kepler-settings-"));
const config = (dir: string) => JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));

describe("an old appearance key (now stored in the window profile)", () => {
  it("is ignored on read and kept on write", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ appearance: "light" }));
    expect(readGraphicsQuality(dir)).toBe("auto");
    writeGraphicsQuality(dir, "low");
    expect(config(dir)).toEqual({ appearance: "light", graphicsQuality: "low" });
  });
});

describe("graphics quality setting", () => {
  it("defaults to auto", () => {
    expect(readGraphicsQuality(fresh())).toBe("auto");
  });

  it("round-trips each tier and keeps the back end's keys", () => {
    const dir = fresh();
    const backEnd = { summarizer: { claudePath: "C:/x/claude.exe" }, backups: { keep: 2 } };
    writeFileSync(join(dir, "config.json"), JSON.stringify(backEnd));
    for (const tier of ["high", "balanced", "low", "auto"] as const) {
      writeGraphicsQuality(dir, tier);
      expect(readGraphicsQuality(dir)).toBe(tier);
    }
    expect(config(dir)).toEqual({ ...backEnd, graphicsQuality: "auto" });
  });

  it("ignores an unknown value", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ graphicsQuality: "ultra" }));
    expect(readGraphicsQuality(dir)).toBe("auto");
  });
});

describe("first-run setting", () => {
  it("is not done until it is recorded, and a broken file or value counts as not done", () => {
    const dir = fresh();
    expect(readFirstRunDone(dir)).toBe(false);
    writeFileSync(join(dir, "config.json"), "{ not json");
    expect(readFirstRunDone(dir)).toBe(false);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ firstRunDone: "yes" }));
    expect(readFirstRunDone(dir)).toBe(false);
  });

  it("is recorded in config.json and keeps the other keys", () => {
    const dir = fresh();
    const backEnd = { summarizer: { claudePath: "C:/x/claude.exe" }, graphicsQuality: "low" };
    writeFileSync(join(dir, "config.json"), JSON.stringify(backEnd));
    writeFirstRunDone(dir);
    expect(readFirstRunDone(dir)).toBe(true);
    expect(config(dir)).toEqual({ ...backEnd, firstRunDone: true });
  });

  it("refuses a config.json that is not an object, and leaves it as it was", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), "[1]");
    expect(() => writeFirstRunDone(dir)).toThrow(/config\.json.*left it alone/);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe("[1]");
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });
});

describe("writing config.json (R25)", () => {
  it("refuses a file that is not a JSON object, with a sentence, and leaves it as it was", () => {
    for (const text of ['{ "summarizer": { "claudePath": "C:/x/claude.exe" ', "[]", "7"]) {
      const dir = fresh();
      writeFileSync(join(dir, "config.json"), text);
      expect(() => writeGraphicsQuality(dir, "low")).toThrow(/config\.json.*left it alone/);
      expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(text);
    }
  });

  it("creates a missing file and folder, and leaves no temporary file behind", () => {
    const dir = join(fresh(), "data");
    writeGraphicsQuality(dir, "balanced");
    writeFirstRunDone(dir);
    expect(config(dir)).toEqual({ graphicsQuality: "balanced", firstRunDone: true });
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });
});

describe("onboarding setting", () => {
  it("reads {} from an old config.json without the key, a broken file, or a broken value", () => {
    const dir = fresh();
    expect(readOnboarding(dir)).toEqual({});
    writeFileSync(join(dir, "config.json"), JSON.stringify({ firstRunDone: true }));
    expect(readOnboarding(dir)).toEqual({});
    writeFileSync(join(dir, "config.json"), "{ not json");
    expect(readOnboarding(dir)).toEqual({});
    writeFileSync(join(dir, "config.json"), JSON.stringify({ onboarding: "yes" }));
    expect(readOnboarding(dir)).toEqual({});
  });

  it("keeps only the valid fields of what is stored", () => {
    const dir = fresh();
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        onboarding: {
          setupFinishedAt: "not a date",
          checklistDismissed: "no",
          checklistTicks: ["search", "search", "planet"],
          extra: 1,
        },
      }),
    );
    expect(readOnboarding(dir)).toEqual({ checklistTicks: ["search", "planet"] });
  });

  it("merges a patch, keeps every other key, and unions the ticks", () => {
    const dir = fresh();
    const backEnd = { summarizer: { claudePath: "C:/x/claude.exe" }, firstRunDone: true };
    writeFileSync(join(dir, "config.json"), JSON.stringify(backEnd));
    const at = "2026-12-12T10:00:00.000Z";
    writeOnboarding(dir, { setupFinishedAt: at, checklistTicks: ["search"] });
    writeOnboarding(dir, { checklistTicks: ["planet", "search"] });
    expect(writeOnboarding(dir, { checklistDismissed: true })).toEqual({
      setupFinishedAt: at,
      checklistTicks: ["search", "planet"],
      checklistDismissed: true,
    });
    expect(config(dir)).toEqual({
      ...backEnd,
      onboarding: {
        setupFinishedAt: at,
        checklistTicks: ["search", "planet"],
        checklistDismissed: true,
      },
    });
    expect(readOnboarding(dir).checklistTicks).toEqual(["search", "planet"]);
    // Undo, or Settings → About's Show it again, brings the card back.
    expect(isOnboardingPatch({ checklistDismissed: false })).toBe(true);
    expect(writeOnboarding(dir, { checklistDismissed: false }).checklistDismissed).toBe(false);
    expect(readOnboarding(dir).checklistDismissed).toBe(false);
  });

  it("refuses a patch with an unknown key or a wrong type, whole", () => {
    expect(isOnboardingPatch({ checklistDismissed: true })).toBe(true);
    expect(isOnboardingPatch({ setupFinishedAt: "2026-12-12T10:00:00.000Z" })).toBe(true);
    expect(isOnboardingPatch({ checklistTicks: ["connect", "memory"] })).toBe(true);
    expect(isOnboardingPatch({})).toBe(true);
    expect(isOnboardingPatch(null)).toBe(false);
    expect(isOnboardingPatch([])).toBe(false);
    expect(isOnboardingPatch({ checklistDismissed: "yes" })).toBe(false);
    expect(isOnboardingPatch({ setupFinishedAt: "soon" })).toBe(false);
    expect(isOnboardingPatch({ checklistTicks: "search" })).toBe(false);
    expect(isOnboardingPatch({ checklistTicks: ["Search Now"] })).toBe(false);
    expect(isOnboardingPatch({ checklistDismissed: true, firstRunDone: false })).toBe(false);
  });

  it("refuses a config.json that is not an object, and leaves it as it was", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), "[1]");
    expect(() => writeOnboarding(dir, { checklistDismissed: true })).toThrow(/left it alone/);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe("[1]");
  });
});
