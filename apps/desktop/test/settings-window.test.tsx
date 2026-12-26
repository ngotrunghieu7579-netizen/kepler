// Settings is a window of its own on a Mac: opening it leaves the workspace where it was.
import { afterEach, describe, expect, it, vi } from "vitest";
import { appReducer, initialState } from "../src/renderer/src/state/app-state";

const start = { ...initialState(true), sheet: "handoffs" as const, sheetTarget: "h1" };
const settings = { type: "openSheet", sheet: "settings", target: "agents" } as const;
const mac = () =>
  Object.assign(window, {
    kepler: { platform: "darwin", placePanel: vi.fn(), focusMain: vi.fn() },
  });
afterEach(() => Reflect.deleteProperty(window, "kepler"));

describe("Settings on a Mac", () => {
  it("opens beside the page, and asking again goes to the section", () => {
    mac();
    const once = appReducer(start, settings);
    expect(once).toMatchObject({ sheet: "handoffs", sheetTarget: "h1" });
    expect(once.settingsWindow).toEqual({ target: "agents", seq: 1 });
    const twice = appReducer(once, { type: "openSheet", sheet: "settings" });
    expect(twice.settingsWindow).toEqual({ target: undefined, seq: 2 });
    expect(appReducer(twice, { type: "openSheet", sheet: "skills" })).toMatchObject({
      sheet: "skills",
      settingsWindow: { seq: 2 },
    });
    expect(appReducer(twice, { type: "closeSettings" }).settingsWindow).toBeUndefined();
  });

  it("keeps a new memory's text, and doesn't ask about it", () => {
    mac();
    const writing = { ...start, editing: "new" as const, draftDirty: true };
    const next = appReducer(writing, settings);
    expect(next).toMatchObject({ editing: "new", draftDirty: true, confirmDiscard: false });
    expect(next.settingsWindow?.seq).toBe(1);
  });

  it("stays shut during setup", () => {
    mac();
    const setup = { ...start, firstRun: { step: "welcome" as const, importStep: false } };
    expect(appReducer(setup, settings).settingsWindow).toBeUndefined();
  });
});

it("stays a page over the workspace on Windows", () => {
  const next = appReducer(start, settings);
  expect(next).toMatchObject({ sheet: "settings", sheetTarget: "agents" });
  expect(next.settingsWindow).toBeUndefined();
});
