import { describe, expect, it } from "vitest";
import {
  type Action,
  type AppState,
  appReducer,
  firstRunWelcome,
  focusedProjectId,
  initialState,
  spaceDimmed,
  TOUR_STOPS,
  tourOpen,
} from "../src/renderer/src/state/app-state";

const everythingOpen: AppState = {
  webgl: true,
  sheet: "sessions",
  sheetTarget: "abc",
  paletteOpen: true,
  activityOpen: false,
  selectedMemoryId: "m1",
  editing: "none",
  focus: { kind: "planet", projectId: "p1" },
  nav: { seq: 0, to: { kind: "system" }, home: false },
  planetOrder: ["p1", "p2", "p3"],
  searchLit: ["m1", "m2"],
  draftDirty: false,
  confirmDiscard: false,
  firstRun: null,
  moonMenu: null,
};

const run = (state: AppState, ...actions: Action[]) => actions.reduce(appReducer, state);

describe("initialState", () => {
  it("opens on All projects, with or without WebGL; there is no global memories page", () => {
    expect(initialState(false, false).sheet).toBeNull();
    expect(initialState(true, false).sheet).toBeNull();
    expect(initialState(false, true).sheet).toBeNull();
    expect(initialState(true, true).sheet).toBeNull();
  });
});

describe("without WebGL All projects is the base layer", () => {
  const noWebGL = initialState(false, true);

  it("remembers whether WebGL is there", () => {
    expect(noWebGL.webgl).toBe(false);
    expect(initialState(true, false).webgl).toBe(true);
  });

  it("Esc on All projects leaves it as it is, and clears the search lighting", () => {
    expect(run(noWebGL, { type: "escape" }).sheet).toBeNull();
    const lit = { ...noWebGL, searchLit: ["m1"] };
    expect(run(lit, { type: "escape" })).toMatchObject({ sheet: null, searchLit: [] });
  });

  it("closes Settings back to the same project tab, even after another settings target", () => {
    const project = run(noWebGL, {
      type: "openSheet",
      sheet: "projects",
      target: "p1",
      projectTab: "knowledge",
    });
    const modal = run(
      project,
      { type: "openSheet", sheet: "settings" },
      { type: "openSheet", sheet: "settings", target: "backup" },
    );
    expect(run(modal, { type: "escape" })).toEqual(project);
    expect(run(modal, { type: "closeSheet" })).toEqual(project);
  });
  it("closing a sheet goes back to All projects", () => {
    const settings = run(noWebGL, { type: "openSheet", sheet: "settings", target: "graphics" });
    expect(run(settings, { type: "escape" })).toMatchObject({
      sheet: null,
      sheetTarget: undefined,
    });
    expect(run(settings, { type: "closeSheet" })).toMatchObject({
      sheet: null,
      sheetTarget: undefined,
    });
    const sessions = run(noWebGL, { type: "openSheet", sheet: "sessions" });
    expect(run(sessions, { type: "escape" }).sheet).toBeNull();
    expect(run(sessions, { type: "closeSheet" }).sheet).toBeNull();
  });

  it("with WebGL, All projects is the same floor", () => {
    const withWebGL = initialState(true, false);
    expect(run(withWebGL, { type: "escape" }).sheet).toBeNull();
    expect(run(withWebGL, { type: "closeSheet" }).sheet).toBeNull();
  });
});

describe("webglLost", () => {
  it("turns into the no-WebGL state and leaves the sheet as it is", () => {
    const space = initialState(true, true);
    expect(run(space, { type: "webglLost" })).toMatchObject({ webgl: false, sheet: null });
    const settings = run(space, { type: "openSheet", sheet: "settings", target: "graphics" });
    expect(run(settings, { type: "webglLost" })).toMatchObject({
      webgl: false,
      sheet: "settings",
      sheetTarget: "graphics",
    });
    // From then on All projects is the base layer.
    expect(run(space, { type: "webglLost" }, { type: "escape" }).sheet).toBeNull();
  });
});

describe("spaceDimmed", () => {
  it("dims the space under a sheet, the palette or a dialog, not beside the reading panel", () => {
    const space = initialState(true, true);
    expect(spaceDimmed(space)).toBe(false);
    expect(spaceDimmed({ ...space, sheet: "sessions" })).toBe(true);
    expect(spaceDimmed({ ...space, paletteOpen: true })).toBe(true);
    expect(spaceDimmed({ ...space, confirmDiscard: true })).toBe(true);
    expect(spaceDimmed({ ...space, selectedMemoryId: "m1" })).toBe(false);
  });
});

describe("escape", () => {
  it("closes in order: palette, panel, sheet, focused planet, search lighting", () => {
    const afterPalette = run(everythingOpen, { type: "escape" });
    expect(afterPalette.paletteOpen).toBe(false);
    expect(afterPalette.selectedMemoryId).toBe("m1");

    const afterPanel = run(afterPalette, { type: "escape" });
    expect(afterPanel.selectedMemoryId).toBeNull();
    expect(afterPanel.sheet).toBe("sessions");

    const afterSheet = run(afterPanel, { type: "escape" });
    expect(afterSheet.sheet).toBeNull();
    expect(afterSheet.sheetTarget).toBeUndefined();
    expect(focusedProjectId(afterSheet)).toBe("p1");

    const afterPlanet = run(afterSheet, { type: "escape" });
    expect(focusedProjectId(afterPlanet)).toBeNull();
    expect(afterPlanet.focus).toEqual({ kind: "system" });
    expect(afterPlanet.searchLit).toEqual(["m1", "m2"]);

    const afterLighting = run(afterPlanet, { type: "escape" });
    expect(afterLighting.searchLit).toEqual([]);
  });

  it("does nothing, and returns the same state, when nothing is open", () => {
    const quiet = initialState(true, true);
    expect(appReducer(quiet, { type: "escape" })).toBe(quiet);
  });

  it("closes a panel that is editing a new memory with no text", () => {
    const state = run(initialState(true, true), { type: "newMemory" }, { type: "escape" });
    expect(state.editing).toBe("none");
    expect(state.confirmDiscard).toBe(false);
  });

  it("asks to discard instead of closing when a new memory has text", () => {
    const writing = run(
      initialState(true, true),
      { type: "newMemory" },
      { type: "setDraftDirty", dirty: true },
    );
    const asked = run(writing, { type: "escape" });
    expect(asked.confirmDiscard).toBe(true);
    expect(asked.editing).toBe("new");
    expect(asked.draftDirty).toBe(true);
  });

  it("closes the question first, keeping the draft, when asked again", () => {
    const asked = run(
      initialState(true, true),
      { type: "newMemory" },
      { type: "setDraftDirty", dirty: true },
      { type: "escape" },
      { type: "escape" },
    );
    expect(asked.confirmDiscard).toBe(false);
    expect(asked.editing).toBe("new");
    expect(asked.draftDirty).toBe(true);
  });

  it("closes the panel on discard and keeps the draft on cancel", () => {
    const asked = run(
      initialState(true, true),
      { type: "newMemory" },
      { type: "setDraftDirty", dirty: true },
      { type: "escape" },
    );
    const kept = run(asked, { type: "cancelDiscard" });
    expect(kept).toMatchObject({ editing: "new", draftDirty: true, confirmDiscard: false });
    const gone = run(asked, { type: "confirmDiscard" });
    expect(gone).toMatchObject({ editing: "none", draftDirty: false, confirmDiscard: false });
  });

  it("another sheet replaces a new memory's page: it asks first when there is text, and goes when empty (UI-44)", () => {
    const empty = run(initialState(true, true), { type: "newMemory" });
    expect(run(empty, { type: "openSheet", sheet: "sessions" })).toMatchObject({
      sheet: "sessions",
      editing: "none",
      confirmDiscard: false,
    });
    const typed = run(empty, { type: "setDraftDirty", dirty: true });
    const asked = run(typed, { type: "openSheet", sheet: "projects", target: "p1" });
    expect(asked).toMatchObject({ editing: "new", sheet: null, confirmDiscard: true });
    expect(run(asked, { type: "cancelDiscard" })).toMatchObject({
      editing: "new",
      sheet: null,
      confirmDiscard: false,
    });
    expect(run(asked, { type: "confirmDiscard" })).toMatchObject({
      editing: "none",
      sheet: "projects",
      sheetTarget: "p1",
      confirmDiscard: false,
    });
  });

  it("Esc while editing a memory leaves edit mode first, and closes the panel on the next Esc (UI-26)", () => {
    const editing = {
      ...initialState(true, true),
      selectedMemoryId: "m1",
      editing: "existing",
    } as const;
    const left = run(editing, { type: "escape" });
    expect(left).toMatchObject({ editing: "none", selectedMemoryId: "m1", confirmDiscard: false });
    expect(run(left, { type: "escape" })).toMatchObject({ selectedMemoryId: null });
  });

  it("asks the discard question when the edit changed the text, and Discard stays in the panel (UI-26, UI-46)", () => {
    const dirty = run(
      { ...initialState(true, true), selectedMemoryId: "m1", editing: "existing" },
      { type: "setDraftDirty", dirty: true },
    );
    for (const leave of [{ type: "escape" }, { type: "cancelEdit" }] as Action[]) {
      const asked = run(dirty, leave);
      expect(asked).toMatchObject({ editing: "existing", confirmDiscard: true });
      expect(run(asked, { type: "cancelDiscard" })).toMatchObject({
        editing: "existing",
        draftDirty: true,
        confirmDiscard: false,
      });
      expect(run(asked, { type: "confirmDiscard" })).toMatchObject({
        editing: "none",
        selectedMemoryId: "m1",
        draftDirty: false,
        confirmDiscard: false,
      });
    }
  });

  it("opening another memory from a changed edit asks first, and goes there on Discard", () => {
    const dirty = run(
      { ...initialState(true, true), selectedMemoryId: "m1", editing: "existing" },
      { type: "setDraftDirty", dirty: true },
    );
    const asked = run(dirty, { type: "selectMemory", id: "m2" });
    expect(asked).toMatchObject({ selectedMemoryId: "m1", confirmDiscard: true });
    expect(run(asked, { type: "confirmDiscard" })).toMatchObject({
      selectedMemoryId: "m2",
      editing: "none",
    });
    // The same memory again (its own moon, say) is no reason to ask.
    expect(run(dirty, { type: "selectMemory", id: "m1" })).toBe(dirty);
  });
});

describe("a new memory with text is never dropped without asking", () => {
  const writing = run(
    initialState(true, true),
    { type: "newMemory" },
    { type: "setDraftDirty", dirty: true },
  );

  it("selecting another memory asks first, then opens it on Discard", () => {
    const asked = run(writing, { type: "selectMemory", id: "m2" });
    expect(asked).toMatchObject({ editing: "new", confirmDiscard: true, selectedMemoryId: null });
    const opened = run(asked, { type: "confirmDiscard" });
    expect(opened).toMatchObject({
      selectedMemoryId: "m2",
      editing: "none",
      draftDirty: false,
      confirmDiscard: false,
    });
    expect(opened.afterDiscard).toBeUndefined();
  });

  it("New memory asks first, then starts a clean one on Discard", () => {
    const asked = run({ ...writing, paletteOpen: true }, { type: "newMemory" });
    expect(asked).toMatchObject({ editing: "new", confirmDiscard: true, paletteOpen: false });
    const fresh = run(asked, { type: "confirmDiscard" });
    expect(fresh).toMatchObject({ editing: "new", draftDirty: false, confirmDiscard: false });
  });

  it("Keep writing, or Esc, forgets what was asked for", () => {
    const asked = run(writing, { type: "selectMemory", id: "m2" });
    for (const answer of [{ type: "cancelDiscard" }, { type: "escape" }] as Action[]) {
      const kept = run(asked, answer);
      expect(kept).toMatchObject({ editing: "new", draftDirty: true, confirmDiscard: false });
      expect(kept.afterDiscard).toBeUndefined();
      // Esc then closes the panel by asking again; Discard now only closes it.
      expect(run(kept, { type: "escape" }, { type: "confirmDiscard" })).toMatchObject({
        editing: "none",
        selectedMemoryId: null,
      });
    }
  });

  it("an empty new memory is left without asking", () => {
    const empty = run(initialState(true, true), { type: "newMemory" });
    expect(run(empty, { type: "selectMemory", id: "m2" })).toMatchObject({
      selectedMemoryId: "m2",
      editing: "none",
      confirmDiscard: false,
    });
  });
});

describe("editing in the panel", () => {
  it("E edits the selected memory, and stopping returns to reading", () => {
    const reading = run(initialState(true, true), { type: "selectMemory", id: "m1" });
    const editing = run(reading, { type: "editMemory" });
    expect(editing.editing).toBe("existing");
    expect(run(editing, { type: "stopEditing" }).editing).toBe("none");
  });

  it("does nothing with no memory selected, or while writing a new one", () => {
    const quiet = initialState(true, true);
    expect(appReducer(quiet, { type: "editMemory" })).toBe(quiet);
    const writing = run(quiet, { type: "newMemory" });
    expect(appReducer(writing, { type: "editMemory" })).toBe(writing);
    expect(appReducer(writing, { type: "stopEditing" })).toBe(writing);
  });
});

describe("other actions", () => {
  it("opens a sheet at a place and closes it", () => {
    const open = run(initialState(true, true), {
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
    expect(open).toMatchObject({ sheet: "settings", sheetTarget: "agents" });
    expect(run(open, { type: "closeSheet" })).toMatchObject({
      sheet: null,
      sheetTarget: undefined,
    });
  });

  it("closes the palette when a sheet opens", () => {
    const state = run(
      initialState(true, true),
      { type: "openPalette" },
      {
        type: "openSheet",
        sheet: "sessions",
      },
    );
    expect(state.paletteOpen).toBe(false);
  });

  it("selecting a memory shows it for reading", () => {
    const state = run(initialState(true, true), { type: "selectMemory", id: "m9" });
    expect(state).toMatchObject({ selectedMemoryId: "m9", editing: "none" });
  });

  it("opens a new memory with no selection and a clean draft", () => {
    const state = run(
      { ...initialState(true, true), selectedMemoryId: "m1", draftDirty: true },
      { type: "newMemory" },
    );
    expect(state).toMatchObject({
      editing: "new",
      selectedMemoryId: null,
      draftDirty: false,
      confirmDiscard: false,
    });
  });

  it("focuses a project and lights search matches", () => {
    const state = run(
      initialState(true, true),
      { type: "focusProject", id: "p2" },
      { type: "lightSearch", ids: ["a"] },
    );
    expect(state).toMatchObject({ focus: { kind: "planet", projectId: "p2" }, searchLit: ["a"] });
    expect(focusedProjectId(state)).toBe("p2");
  });
});

describe("first-run setup", () => {
  const started = run(initialState(true, false), { type: "startFirstRun", importStep: true });

  it("starts on the welcome, which still takes the input, over All projects", () => {
    expect(started.firstRun).toEqual({ step: "welcome", importStep: true });
    expect(started.sheet).toBeNull();
    // The shortcuts and the Get started card still count the space as covered…
    expect(spaceDimmed(started)).toBe(true);
    // …but the canvas is told it is the welcome, so the scene keeps moving under it.
    expect(firstRunWelcome(started)).toBe(true);
    expect(firstRunWelcome(run(started, { type: "firstRunNext" }))).toBe(false);
  });

  const walk = (s: AppState, type: "firstRunNext" | "firstRunBack") => {
    const seen = [s.firstRun?.step];
    for (let i = 0; i < 6; i++) {
      s = run(s, { type });
      seen.push(s.firstRun?.step);
    }
    return { seen: [...new Set(seen)], last: s };
  };

  it("has the same four steps whether or not the import applies", () => {
    for (const importStep of [true, false]) {
      const s = run(initialState(true, false), { type: "startFirstRun", importStep });
      expect(walk(s, "firstRunNext").seen).toEqual(["welcome", "connect", "smarter", "done"]);
    }
  });

  it("Back goes to the step before, and does nothing on the first", () => {
    const { last } = walk(started, "firstRunNext");
    expect(last.firstRun?.step).toBe("done");
    expect(walk(last, "firstRunBack").seen).toEqual(["done", "smarter", "connect", "welcome"]);
    expect(run(started, { type: "firstRunBack" })).toBe(started);
  });

  it("Esc does nothing while setup shows (CF-10)", () => {
    expect(run(started, { type: "escape" })).toBe(started);
    const { last } = walk(started, "firstRunNext");
    expect(run(last, { type: "escape" })).toBe(last);
  });

  it("stops everything that would open something else, and still lets the space fail over", () => {
    for (const action of [
      { type: "openPalette" },
      { type: "openSheet", sheet: "settings" },
      { type: "closeSheet" },
      { type: "newMemory" },
      { type: "selectMemory", id: "m1" },
      { type: "focusProject", id: "p1" },
    ] as const) {
      expect(run(started, action), action.type).toBe(started);
    }
    expect(run(started, { type: "webglLost" }).firstRun).toEqual(started.firstRun);
  });

  it("ends on the space, and asks the top bar's search to take focus (CF-34, UI-28)", () => {
    const withSpace = run(initialState(true, true), { type: "startFirstRun", importStep: false });
    const ended = run(withSpace, { type: "endFirstRun" });
    expect(ended.firstRun).toBeNull();
    expect(ended.sheet).toBeNull();
    expect(spaceDimmed(ended)).toBe(false);
    expect(ended.focusSearch).toBe(1);
    // A List left open under setup closes too: the space is the main screen.
    const fromList = run(started, { type: "endFirstRun" });
    expect(fromList.sheet).toBeNull();
  });

  it("without WebGL ends on All projects", () => {
    const flat = run(initialState(false, true), { type: "startFirstRun", importStep: false });
    const ended = run(flat, { type: "endFirstRun" });
    expect(ended).toMatchObject({ firstRun: null, sheet: null, sheetTarget: undefined });
    expect(ended.focusSearch).toBe(1);
  });
});

describe("the moon menu", () => {
  const base = initialState(true, true);
  const open = run(base, { type: "openMoonMenu", id: "m1", x: 120, y: 80 });

  it("opens at the pointer, for one moon", () => {
    expect(open.moonMenu).toEqual({ id: "m1", x: 120, y: 80 });
    expect(run(open, { type: "closeMoonMenu" }).moonMenu).toBeNull();
  });

  it("Esc closes it before the panel", () => {
    const withPanel = run(
      open,
      { type: "selectMemory", id: "m2" },
      {
        type: "openMoonMenu",
        id: "m1",
        x: 1,
        y: 1,
      },
    );
    const once = run(withPanel, { type: "escape" });
    expect(once.moonMenu).toBeNull();
    expect(once.selectedMemoryId).toBe("m2");
    expect(run(once, { type: "escape" }).selectedMemoryId).toBeNull();
  });

  it("closes when anything else opens", () => {
    for (const action of [
      { type: "openSheet", sheet: "sessions" },
      { type: "openPalette" },
      { type: "selectMemory", id: "m9" },
      { type: "newMemory" },
      { type: "focusProject", id: "p1" },
    ] as Action[]) {
      expect(run(open, action).moonMenu, action.type).toBeNull();
    }
  });

  it("does not open while first-run setup shows", () => {
    const setup = run(base, { type: "startFirstRun", importStep: false });
    expect(run(setup, { type: "openMoonMenu", id: "m1", x: 1, y: 1 }).moonMenu).toBeNull();
  });
});

describe("selecting a memory with an intent", () => {
  const base = initialState(true, true);

  it("Edit opens the panel in edit mode", () => {
    const s = run(base, { type: "selectMemory", id: "m1", intent: "edit" });
    expect(s).toMatchObject({ selectedMemoryId: "m1", editing: "existing" });
  });

  it("Link to… asks the panel to open its Links picker, once", () => {
    const s = run(base, { type: "selectMemory", id: "m1", intent: "link" });
    expect(s).toMatchObject({ selectedMemoryId: "m1", editing: "none", linkPickerFor: "m1" });
    expect(run(s, { type: "linkPickerShown" }).linkPickerFor).toBeNull();
  });

  it("a plain select clears an intent that was never used", () => {
    const s = run(base, { type: "selectMemory", id: "m1", intent: "link" });
    expect(run(s, { type: "selectMemory", id: "m2" }).linkPickerFor).toBeNull();
  });

  it("an intent that has to wait for the discard question is kept", () => {
    const writing = { ...base, editing: "new" as const, draftDirty: true };
    const asked = run(writing, { type: "selectMemory", id: "m1", intent: "edit" });
    expect(asked.confirmDiscard).toBe(true);
    expect(run(asked, { type: "confirmDiscard" })).toMatchObject({
      selectedMemoryId: "m1",
      editing: "existing",
    });
  });
});

describe("focus levels", () => {
  const base = initialState(true, true);
  const planet = (projectId: string) => ({ kind: "planet", projectId }) as const;

  it("starts on the system, with the camera asked for nothing yet", () => {
    expect(base.focus).toEqual({ kind: "system" });
    expect(base.nav).toEqual({ seq: 0, to: { kind: "system" }, home: false });
    expect(focusedProjectId(base)).toBeNull();
  });

  it("focusedProjectId is the planet's id, null for the system and the sun", () => {
    expect(focusedProjectId(run(base, { type: "focusProject", id: "p2" }))).toBe("p2");
    expect(focusedProjectId(run(base, { type: "focusSun" }))).toBeNull();
    expect(run(base, { type: "focusSun" }).focus).toEqual({ kind: "sun" });
    expect(focusedProjectId(run(base, { type: "focusProject", id: null }))).toBeNull();
  });

  it("every focus change asks the camera to go, even to where it already is", () => {
    const a = run(base, { type: "focusProject", id: "p1" });
    expect(a.nav).toEqual({ seq: 1, to: planet("p1"), home: false });
    // The same planet again is another errand: the user may have zoomed away from it.
    expect(run(a, { type: "focusProject", id: "p1" }).nav.seq).toBe(2);
    expect(run(base, { type: "home" }).nav).toEqual({ seq: 1, to: { kind: "system" }, home: true });
    expect(run(base, { type: "focusSun" }).nav.to).toEqual({ kind: "sun" });
  });

  it("a planet focused from a sheet closes the sheet, so it can be seen", () => {
    const withSheet = run(base, { type: "openSheet", sheet: "projects", target: "p1" });
    expect(run(withSheet, { type: "focusProject", id: "p1" })).toMatchObject({
      sheet: null,
      focus: planet("p1"),
    });
  });

  it("without WebGL a project opens its page instead", () => {
    const flat = initialState(false, false);
    expect(run(flat, { type: "focusProject", id: "p1" })).toMatchObject({
      sheet: "projects",
      sheetTarget: "p1",
      focus: { kind: "system" },
    });
    expect(run(flat, { type: "focusSun" })).toBe(flat);
  });

  it("selecting a memory asks for its moon, and closing the panel goes back to the focus", () => {
    const focused = run(base, { type: "focusProject", id: "p1" });
    const selected = run(focused, { type: "selectMemory", id: "m1" });
    expect(selected.nav).toMatchObject({ seq: 2, to: { kind: "moon", id: "m1" } });
    // Another memory is another errand, at once.
    expect(run(selected, { type: "selectMemory", id: "m2" }).nav).toMatchObject({
      seq: 3,
      to: { kind: "moon", id: "m2" },
    });
    const closed = run(selected, { type: "escape" });
    expect(closed.selectedMemoryId).toBeNull();
    expect(closed.nav).toMatchObject({ seq: 3, to: planet("p1") });
    // Nothing to leave: no new errand.
    expect(run(closed, { type: "selectMemory", id: null }).nav.seq).toBe(3);
  });

  it("Home goes to the system from a focused moon, and closes the panel", () => {
    const onMoon = run(
      base,
      { type: "focusProject", id: "p1" },
      { type: "selectMemory", id: "m1" },
    );
    const home = run(onMoon, { type: "home" });
    expect(home).toMatchObject({
      focus: { kind: "system" },
      selectedMemoryId: null,
      nav: { to: { kind: "system" }, home: true },
    });
  });

  it("Home leaves a new memory with text alone, and still goes home", () => {
    const writing = run(base, { type: "newMemory" }, { type: "setDraftDirty", dirty: true });
    const home = run(writing, { type: "home" });
    expect(home.editing).toBe("new");
    expect(home.nav.home).toBe(true);
  });

  it("the focus is stepped out of one level at a time: planet to system", () => {
    const onPlanet = run(base, { type: "focusProject", id: "p2" });
    const out = run(onPlanet, { type: "escape" });
    expect(out.focus).toEqual({ kind: "system" });
    expect(out.nav).toMatchObject({ to: { kind: "system" }, home: false });
    expect(run(out, { type: "escape" })).toBe(out);
    const sun = run(base, { type: "focusSun" }, { type: "escape" });
    expect(sun.focus).toEqual({ kind: "system" });
  });

  describe("stepping through the planets", () => {
    const ordered = run(base, { type: "setPlanetOrder", ids: ["big", "mid", "small"] });
    const at = (s: AppState) => focusedProjectId(s);

    it("] goes to the next planet by size and wraps from the last to the first", () => {
      const a = run(ordered, { type: "stepPlanet", dir: 1 });
      expect(at(a)).toBe("big");
      const b = run(a, { type: "stepPlanet", dir: 1 });
      expect(at(b)).toBe("mid");
      const last = run(b, { type: "stepPlanet", dir: 1 });
      expect(at(last)).toBe("small");
      expect(at(run(last, { type: "stepPlanet", dir: 1 }))).toBe("big");
    });

    it("[ goes back, wrapping from the first to the last, and from the system to the last", () => {
      expect(at(run(ordered, { type: "stepPlanet", dir: -1 }))).toBe("small");
      const first = run(ordered, { type: "focusProject", id: "big" });
      expect(at(run(first, { type: "stepPlanet", dir: -1 }))).toBe("small");
      expect(
        at(run(run(first, { type: "stepPlanet", dir: 1 }), { type: "stepPlanet", dir: -1 })),
      ).toBe("big");
    });

    it("from the sun it takes the biggest planet, and with no planets it does nothing", () => {
      expect(at(run(ordered, { type: "focusSun" }, { type: "stepPlanet", dir: 1 }))).toBe("big");
      expect(run(base, { type: "stepPlanet", dir: 1 })).toBe(base);
    });

    it("a new order that is the same changes nothing; a focused planet that is gone leaves the system", () => {
      expect(run(ordered, { type: "setPlanetOrder", ids: ["big", "mid", "small"] })).toBe(ordered);
      const onMid = run(ordered, { type: "focusProject", id: "mid" });
      const without = run(onMid, { type: "setPlanetOrder", ids: ["big", "small"] });
      expect(without.focus).toEqual({ kind: "system" });
      expect(without.nav.seq).toBe(onMid.nav.seq + 1);
      expect(without.planetOrder).toEqual(["big", "small"]);
    });
  });

  it("first-run setup blocks every camera action", () => {
    const setup = run(base, { type: "startFirstRun", importStep: false });
    for (const action of [
      { type: "focusSun" },
      { type: "home" },
      { type: "stepPlanet", dir: 1 },
    ] as const) {
      expect(run(setup, action), action.type).toBe(setup);
    }
  });
});

describe("the tour", () => {
  const space = initialState(true, true);

  it("starts at the first stop with the whole system in view, closing what was open", () => {
    const started = run(everythingOpen, { type: "startTour" });
    expect(started).toMatchObject({
      tour: 0,
      sheet: null,
      paletteOpen: false,
      activityOpen: false,
      selectedMemoryId: null,
      editing: "none",
      moonMenu: null,
      focus: { kind: "system" },
      searchLit: [],
    });
    expect(started.nav).toMatchObject({ to: { kind: "system" }, home: true });
    expect(started.nav.seq).toBe(everythingOpen.nav.seq + 1);
  });

  it("keeps a new memory's draft with text, under the tour", () => {
    const writing = run(space, { type: "newMemory" }, { type: "setDraftDirty", dirty: true });
    expect(run(writing, { type: "startTour" })).toMatchObject({ tour: 0, editing: "new" });
  });

  it("without WebGL keeps All projects as the base layer", () => {
    expect(run(initialState(false, true), { type: "startTour" })).toMatchObject({
      tour: 0,
      sheet: null,
    });
  });

  it("steps within its stops", () => {
    const started = run(space, { type: "startTour" });
    expect(run(started, { type: "tourStep", to: 3 }).tour).toBe(3);
    expect(run(started, { type: "tourStep", to: TOUR_STOPS + 4 }).tour).toBe(TOUR_STOPS - 1);
    expect(run(started, { type: "tourStep", to: -2 }).tour).toBe(0);
    // Not while it isn't showing.
    expect(run(space, { type: "tourStep", to: 2 }).tour).toBeNull();
  });

  it("ends on endTour and on Esc", () => {
    const started = run(space, { type: "startTour" }, { type: "tourStep", to: 2 });
    expect(run(started, { type: "endTour" }).tour).toBeNull();
    expect(run(started, { type: "escape" }).tour).toBeNull();
    expect(run(space, { type: "endTour" })).toBe(space);
  });

  it("holds every other action while it shows", () => {
    const started = run(space, { type: "startTour" });
    for (const action of [
      { type: "openPalette" },
      { type: "openSheet", sheet: "settings" },
      { type: "newMemory" },
      { type: "selectMemory", id: "m1" },
      { type: "focusProject", id: "p1" },
      { type: "focusSun" },
      { type: "home" },
      { type: "stepPlanet", dir: 1 },
      { type: "toggleActivity" },
      { type: "openMoonMenu", id: "m1", x: 1, y: 1 },
    ] as Action[]) {
      expect(run(started, action), action.type).toBe(started);
    }
  });

  it("can't start during first-run setup, and isn't counted as dimming the space", () => {
    const setup = run(space, { type: "startFirstRun", importStep: false });
    expect(run(setup, { type: "startTour" }).tour ?? null).toBeNull();
    // The space keeps drawing under the tour, so the spotlight follows the planets.
    expect(spaceDimmed(run(space, { type: "startTour" }))).toBe(false);
  });

  it("an old state without the field reads as no tour", () => {
    expect(tourOpen(everythingOpen)).toBe(false);
    expect(run(everythingOpen, { type: "openSheet", sheet: "sessions" }).sheet).toBe("sessions");
  });
});
