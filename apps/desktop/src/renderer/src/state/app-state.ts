// The one place that says what is open on screen. Esc walks this state from the top.

import { createContext, type Dispatch, useContext } from "react";
import { nativePanels } from "../components/GlassPanel";
import { nextStep, previousStep, type SetupStep } from "../first-run/steps";

export type ProjectTab =
  | "overview"
  | "sessions"
  | "knowledge"
  | "handoffs"
  | "code"
  | "skills"
  | "docs"
  | "settings";
/** Keep sidebar shortcuts in sync with the current project page. */
export const ReportProjectTab = createContext<(tab: ProjectTab | null) => void>(() => {});
export type Sheet = "sessions" | "projects" | "skills" | "handoffs" | "settings";

/** The Projects sheet target that opens its New project form. */
export const NEW_PROJECT = "new";

/** What the space is focused on: the whole system, the sun (About me) or one planet. */
export type SpaceFocus =
  | { kind: "system" }
  | { kind: "sun" }
  | { kind: "planet"; projectId: string };

/** Where the camera was last asked to go: a focus, or one memory's moon. */
export type NavTarget = SpaceFocus | { kind: "moon"; id: string };

/**
 * The camera's errand. Every action that moves the camera bumps `seq`, so the space glides on each
 * one, even when the state it leaves behind is the same as before (Home when already at the
 * system but zoomed in, a click on the planet that is already focused). `home`: also turn back to
 * the home angles.
 */
export interface Nav {
  seq: number;
  to: NavTarget;
  home: boolean;
}

/**
 * First-run setup is showing, at this step. `importStep`: the import hasn't run (decided when setup
 * starts, so Make it smarter's import row doesn't vanish once it is queued; first-run/steps.ts).
 */
export interface FirstRunState {
  step: SetupStep;
  importStep: boolean;
}

export interface AppState {
  /** The space can be drawn. Without it the app behaves the same: All projects is the floor. */
  webgl: boolean;
  /**
   * The space's WebGL context was lost after a good start (sleep, a driver reset): the app runs
   * as without WebGL, and the space comes back when the context does or when asked to.
   */
  spaceStopped?: boolean;
  /** The flat sheet over the space, or null when the space itself is showing. */
  sheet: Sheet | null;
  /** Keep the current route mounted and unchanged behind the Settings dialog. */
  underSettings?: Pick<
    AppState,
    "sheet" | "sheetTarget" | "sheetSeq" | "projectTab" | "sessionParent"
  >;
  /** Where inside the sheet to land, e.g. the Settings section "claude-code". */
  sheetTarget?: string;
  /** Return from a session or handoff to its project tab. */
  projectTab?: ProjectTab;
  sessionParent?: string;
  /** Counts every openSheet, so asking for the same target again still goes there (UI-14). */
  sheetSeq?: number;
  /** On a Mac Settings is a window of its own, beside whatever page is open. `seq` as sheetSeq. */
  settingsWindow?: { target?: string; seq: number };
  paletteOpen: boolean;
  /** The Activity popover over the status chip: what background work is doing. */
  activityOpen: boolean;
  selectedMemoryId: string | null;
  /** "new" is the reading panel on an empty memory; it has no selected id. */
  editing: "none" | "existing" | "new";
  newSectionId?: string;
  newProjectId?: string | null;
  focus: SpaceFocus;
  nav: Nav;
  /** The planets by size, largest first: what `[` and `]` step through. The scene sets it. */
  planetOrder: string[];
  /** Memories lit in the space while the palette searches. */
  searchLit: string[];
  /** The new-memory draft has text. The editor sets it. */
  draftDirty: boolean;
  /** Esc was pressed on a new memory with text: the panel asks before throwing it away. */
  confirmDiscard: boolean;
  /** What was asked for when the question came up (open another memory, start a new one). Done on Discard. */
  afterDiscard?: DiscardingAction;
  /** First-run setup is over everything. While it shows, nothing else opens (see `appReducer`). */
  firstRun: FirstRunState | null;
  /** Counts each end of first-run setup: the title bar's search takes focus when it changes. */
  focusSearch?: number;
  /** The right-click menu of a moon, at the pointer. */
  moonMenu: { id: string; x: number; y: number } | null;
  /** Link to… was chosen on this memory: the panel opens its Links picker (and says so with `linkPickerShown`). */
  linkPickerFor?: string | null;
  /**
   * The tour ("Show me around") is at this stop, 0 to TOUR_STOPS - 1, or null when it isn't
   * showing. While it shows, the rest of the window is inert and nothing else opens.
   */
  tour?: number | null;
}

/** The tour is showing. */
export const tourOpen = (s: Pick<AppState, "tour">): boolean => typeof s.tour === "number";

/** How many stops the tour has (tour/tour-copy.ts has one entry for each). */
export const TOUR_STOPS = 5;

/** The actions that close a new memory's draft, so they ask first when it has text. */
type DiscardingAction =
  | { type: "selectMemory"; id: string | null; intent?: MemoryIntent }
  | { type: "newMemory"; sectionId?: string; projectId?: string | null }
  | { type: "closeSheet" }
  | { type: "openSheet"; sheet: Sheet; target?: string; projectTab?: ProjectTab };

/** Why a memory is opened: to edit it, or to link it to another. */
export type MemoryIntent = "edit" | "link";

export type Action =
  | { type: "openSheet"; sheet: Sheet; target?: string; projectTab?: ProjectTab }
  | { type: "closeSheet" }
  /** The Mac's Settings window closed. */
  | { type: "closeSettings" }
  | { type: "openPalette" }
  | { type: "closePalette" }
  | { type: "toggleActivity" }
  | { type: "closeActivity" }
  /** Focus the title bar's search (a focused control in the title bar went away). */
  | { type: "focusSearch" }
  | { type: "selectMemory"; id: string | null; intent?: MemoryIntent }
  | { type: "openMoonMenu"; id: string; x: number; y: number }
  | { type: "closeMoonMenu" }
  /** The panel opened its Links picker for a "Link to…". */
  | { type: "linkPickerShown" }
  | { type: "newMemory"; sectionId?: string; projectId?: string | null }
  /** The reading panel's memory goes into edit mode (E, or a click on its text). */
  | { type: "editMemory" }
  /** Cancel or Esc in the editor: leaves edit mode, asking first if the text changed. */
  | { type: "cancelEdit" }
  /** Back to reading: saved, or the edit cancelled. */
  | { type: "stopEditing" }
  /** Without WebGL there is no planet to focus: the project's page opens instead. */
  | {
      type: "focusProject";
      id: string | null;
      /** The space follows a memory opened from a sheet: the sheet stays open. */
      keepSheet?: boolean;
    }
  | { type: "focusSun" }
  /** The whole system again, turned back to the home angles. The panel closes. */
  | { type: "home" }
  | { type: "stepPlanet"; dir: 1 | -1 }
  | { type: "setPlanetOrder"; ids: string[] }
  | { type: "lightSearch"; ids: string[] }
  | { type: "setDraftDirty"; dirty: boolean }
  /** Throw the draft away and close the panel, or do what was asked for instead. */
  | { type: "confirmDiscard" }
  /** Keep writing. */
  | { type: "cancelDiscard" }
  | { type: "escape" }
  /** The first launch: show setup from its first step, the welcome over the live space. */
  | { type: "startFirstRun"; importStep: boolean }
  /** Go on to the next step: Skip, Next. After the last step this does nothing. */
  | { type: "firstRunNext" }
  /** Back to the step before. On the first step this does nothing. */
  | { type: "firstRunBack" }
  /**
   * Setup is over (Done, Skip setup, or closed after a failed save): All projects shows, and the
   * title bar's search takes focus.
   */
  | { type: "endFirstRun" }
  /**
   * The space failed after the WebGL check passed (no context after all, a bad token, its code
   * didn't load): from now on the app behaves as it does without WebGL.
   */
  | { type: "webglLost" }
  /** The space's WebGL context was lost: as without WebGL until it is back. */
  | { type: "spaceStopped" }
  /** The context is back, or the person asked for the space. */
  | { type: "spaceRestored"; show: boolean }
  /**
   * Show me around: closes the palette, the sheet, Activity and the panel (a draft with text keeps
   * its panel, under the tour), takes the camera home, and shows the first stop. Not during setup.
   */
  | { type: "startTour" }
  /** Go to this stop (clamped to the tour). */
  | { type: "tourStep"; to: number }
  /** Done, Close or Esc. */
  | { type: "endTour" };

/**
 * The window opens on All projects (no sheet). The second argument is what an earlier build used
 * to open on a global Memories page; it is kept so callers don't change, and ignored.
 */
export function initialState(webgl: boolean, _milestone4 = true): AppState {
  return {
    webgl,
    sheet:
      import.meta.env.VITE_KEPLER_BRIDGE && globalThis.location?.hash === "#handoffs"
        ? "handoffs"
        : null,
    paletteOpen: false,
    activityOpen: false,
    selectedMemoryId: null,
    editing: "none",
    focus: SYSTEM,
    nav: { seq: 0, to: SYSTEM, home: false },
    planetOrder: [],
    searchLit: [],
    draftDirty: false,
    confirmDiscard: false,
    firstRun: null,
    moonMenu: null,
    linkPickerFor: null,
    tour: null,
  };
}

const SYSTEM: SpaceFocus = { kind: "system" };

/** The planet the space is focused on, for the new-memory default and the moons' brightness. */
export function focusedProjectId(s: Pick<AppState, "focus">): string | null {
  return s.focus.kind === "planet" ? s.focus.projectId : null;
}

/** The camera is asked to go to `to`. */
const navTo = (s: AppState, to: NavTarget, home = false): AppState => ({
  ...s,
  nav: { seq: s.nav.seq + 1, to, home },
});

/** Back from a memory's moon to where the focus is. */
const leaveMoon = (s: AppState): AppState => (s.nav.to.kind === "moon" ? navTo(s, s.focus) : s);

/**
 * First run's welcome shows: it takes the input like any setup step (so `spaceDimmed` stays true
 * for the shortcuts and the Get started card), but the space under it keeps moving, its bodies'
 * screen rects stay fresh for the spotlight, and the camera frames the system right of the text.
 */
export const firstRunWelcome = (s: AppState): boolean => s.firstRun?.step === "welcome";

/** The space is behind something that takes the input: a sheet, the palette or a dialog. */
export function spaceDimmed(s: AppState): boolean {
  return (
    s.sheet !== null ||
    s.editing === "new" ||
    s.paletteOpen ||
    s.confirmDiscard ||
    s.firstRun !== null
  );
}

/** A memory was picked (or let go): the camera goes to its moon, or back to the focus. */
const opened = (s: AppState, id: string | null): AppState =>
  id === null ? leaveMoon(s) : navTo(s, { kind: "moon", id });

/** What closing the sheet leaves: All projects (redesign 2026-12-18), or the space with WebGL. */
const sheetClosed = (s: AppState): AppState => ({
  ...s,
  underSettings: undefined,
  sheet: null,
  sheetTarget: undefined,
  projectTab: undefined,
  sessionParent: undefined,
});

export function workspaceUnderSettings(s: AppState): AppState {
  if (s.sheet !== "settings") return s;
  return s.underSettings ? { ...s, ...s.underSettings, underSettings: undefined } : sheetClosed(s);
}

/** Esc closes whatever page is open, back to All projects. */
const closesSheet = (s: AppState) => s.sheet !== null;

export const panelOpen = (s: AppState) => s.selectedMemoryId !== null || s.editing !== "none";

const closePanel = (s: AppState): AppState =>
  leaveMoon({
    ...s,
    selectedMemoryId: null,
    editing: "none",
    draftDirty: false,
    confirmDiscard: false,
    afterDiscard: undefined,
  });

/** Text that was typed and isn't saved (a new memory, or an edit that changed the text) is never thrown away without asking. */
const asksFirst = (s: AppState) => s.editing !== "none" && s.draftDirty;

/** Esc would close the sheet now: nothing above it is open. A page inside it may step back first. */
export const escapeClosesSheet = (s: AppState) =>
  !s.firstRun &&
  !tourOpen(s) &&
  !s.moonMenu &&
  !s.confirmDiscard &&
  !s.paletteOpen &&
  !s.activityOpen &&
  !panelOpen(s) &&
  s.sheet !== "settings" &&
  s.sheet !== null;

/** Esc closes one thing: the discard question, palette, Activity, panel, sheet, focused planet, search lighting. */
function closeTopmost(s: AppState): AppState {
  // Esc does nothing during setup (CF-10): it would skip a step silently, or lose a result.
  if (s.firstRun) return s;
  if (tourOpen(s)) return { ...s, tour: null };
  if (s.moonMenu) return { ...s, moonMenu: null };
  if (s.confirmDiscard) return { ...s, confirmDiscard: false, afterDiscard: undefined };
  if (s.paletteOpen) return { ...s, paletteOpen: false };
  if (s.activityOpen) return { ...s, activityOpen: false };
  if (s.sheet === "settings") return workspaceUnderSettings(s);
  if (panelOpen(s)) {
    // Esc leaves edit mode first; the panel closes on the next Esc (UI-26).
    if (s.editing === "existing") return appReducer(s, { type: "cancelEdit" });
    if (s.editing === "new" && s.draftDirty) return { ...s, confirmDiscard: true };
    return closePanel(s);
  }
  if (closesSheet(s)) return sheetClosed(s);
  if (s.focus.kind !== "system") return navTo({ ...s, focus: SYSTEM }, SYSTEM);
  if (s.searchLit.length > 0) return { ...s, searchLit: [] };
  return s;
}

/** What can't happen while setup is over the window: the rail, the palette and the shortcuts are all stopped here. */
const BLOCKED_BY_FIRST_RUN: ReadonlySet<Action["type"]> = new Set([
  "openSheet",
  "closeSheet",
  "openPalette",
  "toggleActivity",
  "newMemory",
  "editMemory",
  "selectMemory",
  "focusProject",
  "focusSun",
  "home",
  "stepPlanet",
  "openMoonMenu",
  // First run ends setup itself, then starts the tour.
  "startTour",
]);

/**
 * What can't happen while the tour is up: it says what things are, and the rest of the window is
 * inert under it. A shortcut can't open the palette over it (which would also tick "Search").
 */
const BLOCKED_BY_TOUR: ReadonlySet<Action["type"]> = new Set([
  "openSheet",
  "openPalette",
  "toggleActivity",
  "newMemory",
  "editMemory",
  "selectMemory",
  "focusProject",
  "focusSun",
  "home",
  "stepPlanet",
  "openMoonMenu",
]);

export function appReducer(state: AppState, action: Action): AppState {
  if (state.firstRun && BLOCKED_BY_FIRST_RUN.has(action.type)) return state;
  if (tourOpen(state) && BLOCKED_BY_TOUR.has(action.type)) return state;
  switch (action.type) {
    case "openSheet":
      if (action.sheet === "settings" && nativePanels())
        return {
          ...state,
          settingsWindow: { target: action.target, seq: (state.settingsWindow?.seq ?? 0) + 1 },
          paletteOpen: false,
          activityOpen: false,
          moonMenu: null,
        };
      // A new memory's page takes over the stage, so another sheet replaces it: with text in it,
      // that asks first (UI-44); empty, it just goes.
      if (state.editing === "new") {
        if (state.draftDirty) return { ...state, confirmDiscard: true, afterDiscard: action };
        return appReducer(closePanel(state), action);
      }
      return {
        ...state,
        underSettings:
          action.sheet === "settings"
            ? state.sheet === "settings"
              ? state.underSettings
              : {
                  sheet: state.sheet,
                  sheetTarget: state.sheetTarget,
                  projectTab: state.projectTab,
                  sessionParent: state.sessionParent,
                  sheetSeq: state.sheetSeq,
                }
            : undefined,
        sheet: action.sheet,
        sheetTarget: action.target,
        projectTab: action.projectTab,
        sessionParent:
          action.sheet === "sessions" && action.target && state.sheet === "projects"
            ? state.sheetTarget
            : undefined,
        sheetSeq: (state.sheetSeq ?? 0) + 1,
        paletteOpen: false,
        activityOpen: false,
        moonMenu: null,
      };
    case "closeSheet":
      if (state.sheet === "settings") return workspaceUnderSettings(state);
      if (state.editing === "new")
        return state.draftDirty
          ? { ...state, confirmDiscard: true, afterDiscard: action }
          : sheetClosed(closePanel(state));
      return closesSheet(state) ? sheetClosed(state) : state;
    case "closeSettings":
      return { ...state, settingsWindow: undefined };
    case "openPalette":
      return { ...state, paletteOpen: true, activityOpen: false, moonMenu: null };
    case "closePalette":
      return { ...state, paletteOpen: false };
    case "toggleActivity":
      return { ...state, activityOpen: !state.activityOpen, paletteOpen: false, moonMenu: null };
    case "closeActivity":
      return state.activityOpen ? { ...state, activityOpen: false } : state;
    case "focusSearch":
      // Setup covers the window: its own focus rules hold there.
      return state.firstRun ? state : { ...state, focusSearch: (state.focusSearch ?? 0) + 1 };
    case "selectMemory":
      // The memory being edited again (its own moon, say) is no reason to ask or to leave.
      if (state.editing === "existing" && action.id === state.selectedMemoryId) return state;
      if (asksFirst(state)) return { ...state, confirmDiscard: true, afterDiscard: action };
      return opened(
        {
          ...state,
          selectedMemoryId: action.id,
          editing: action.id !== null && action.intent === "edit" ? "existing" : "none",
          linkPickerFor: action.id !== null && action.intent === "link" ? action.id : null,
          draftDirty: false,
          confirmDiscard: false,
          moonMenu: null,
        },
        action.id,
      );
    case "openMoonMenu":
      return { ...state, moonMenu: { id: action.id, x: action.x, y: action.y } };
    case "closeMoonMenu":
      return state.moonMenu ? { ...state, moonMenu: null } : state;
    case "linkPickerShown":
      return state.linkPickerFor ? { ...state, linkPickerFor: null } : state;
    case "newMemory":
      if (asksFirst(state)) {
        return { ...state, paletteOpen: false, confirmDiscard: true, afterDiscard: action };
      }
      return {
        ...state,
        selectedMemoryId: null,
        editing: "new",
        newSectionId: action.sectionId,
        newProjectId: action.projectId,
        paletteOpen: false,
        activityOpen: false,
        draftDirty: false,
        confirmDiscard: false,
        moonMenu: null,
      };
    case "editMemory":
      return state.selectedMemoryId !== null && state.editing === "none"
        ? { ...state, editing: "existing" }
        : state;
    case "cancelEdit":
      if (state.editing !== "existing") return state;
      return state.draftDirty
        ? { ...state, confirmDiscard: true, afterDiscard: undefined }
        : { ...state, editing: "none", draftDirty: false };
    case "stopEditing":
      return state.editing === "existing"
        ? { ...state, editing: "none", draftDirty: false }
        : state;
    case "focusProject": {
      if (action.id === null) return navTo({ ...state, focus: SYSTEM, moonMenu: null }, SYSTEM);
      if (!state.webgl)
        return appReducer(state, { type: "openSheet", sheet: "projects", target: action.id });
      const focus: SpaceFocus = { kind: "planet", projectId: action.id };
      // A sheet over the space would hide the planet this asks to show.
      const base = action.keepSheet ? state : sheetClosed(state);
      return navTo({ ...base, focus, moonMenu: null }, focus);
    }
    case "focusSun":
      return state.webgl
        ? navTo({ ...state, focus: { kind: "sun" }, moonMenu: null }, { kind: "sun" })
        : state;
    case "home": {
      const kept = asksFirst(state) ? state : closePanel(state);
      const base = state.webgl ? kept : sheetClosed(kept);
      return navTo({ ...base, focus: SYSTEM, moonMenu: null }, SYSTEM, true);
    }
    case "stepPlanet": {
      const ids = state.planetOrder;
      if (ids.length === 0) return state;
      const at = state.focus.kind === "planet" ? ids.indexOf(state.focus.projectId) : -1;
      const next =
        at < 0
          ? action.dir === 1
            ? 0
            : ids.length - 1
          : (at + action.dir + ids.length) % ids.length;
      const focus: SpaceFocus = { kind: "planet", projectId: ids[next] as string };
      return navTo({ ...state, focus, moonMenu: null }, focus);
    }
    case "setPlanetOrder": {
      const same =
        state.planetOrder.length === action.ids.length &&
        state.planetOrder.every((id, i) => id === action.ids[i]);
      const gone = state.focus.kind === "planet" && !action.ids.includes(state.focus.projectId);
      if (same && !gone) return state;
      const next = same ? state : { ...state, planetOrder: action.ids };
      return gone ? navTo({ ...next, focus: SYSTEM }, SYSTEM) : next;
    }
    case "lightSearch":
      return { ...state, searchLit: action.ids };
    case "setDraftDirty":
      return state.draftDirty === action.dirty ? state : { ...state, draftDirty: action.dirty };
    case "confirmDiscard": {
      // A changed edit that is thrown away stays in the panel, reading; a new memory goes.
      const closed =
        state.editing === "existing"
          ? {
              ...state,
              editing: "none" as const,
              draftDirty: false,
              confirmDiscard: false,
              afterDiscard: undefined,
            }
          : closePanel(state);
      return state.afterDiscard ? appReducer(closed, state.afterDiscard) : closed;
    }
    case "cancelDiscard":
      return { ...state, confirmDiscard: false, afterDiscard: undefined };
    case "escape":
      return closeTopmost(state);
    case "startFirstRun":
      return {
        ...state,
        firstRun: { step: "welcome", importStep: action.importStep },
        paletteOpen: false,
        activityOpen: false,
      };
    case "firstRunNext": {
      if (!state.firstRun) return state;
      const step = nextStep(state.firstRun.step);
      return step ? { ...state, firstRun: { ...state.firstRun, step } } : state;
    }
    case "firstRunBack": {
      if (!state.firstRun) return state;
      const step = previousStep(state.firstRun.step);
      return step ? { ...state, firstRun: { ...state.firstRun, step } } : state;
    }
    case "endFirstRun":
      return {
        ...state,
        firstRun: null,
        sheet: null,
        sheetTarget: undefined,
        focusSearch: (state.focusSearch ?? 0) + 1,
      };
    case "webglLost":
    case "spaceStopped": {
      // Nothing of the scene stays behind: no focus, no lit search, no moon menu.
      const flat: AppState = {
        ...state,
        webgl: false,
        spaceStopped: action.type === "spaceStopped",
        focus: SYSTEM,
        searchLit: [],
        moonMenu: null,
      };
      return flat;
    }
    case "startTour": {
      // The whole system in view: the tour points at the sun and a planet.
      const kept = asksFirst(state) ? state : closePanel(state);
      return navTo(
        {
          ...sheetClosed(kept),
          settingsWindow: undefined,
          paletteOpen: false,
          activityOpen: false,
          moonMenu: null,
          focus: SYSTEM,
          searchLit: [],
          tour: 0,
        },
        SYSTEM,
        true,
      );
    }
    case "tourStep":
      if (!tourOpen(state)) return state;
      return { ...state, tour: Math.max(0, Math.min(TOUR_STOPS - 1, Math.round(action.to))) };
    case "endTour":
      return tourOpen(state) ? { ...state, tour: null } : state;
    case "spaceRestored":
      if (!state.spaceStopped) return state;
      return { ...state, webgl: true, spaceStopped: false };
  }
}

export const AppStateContext = createContext<[AppState, Dispatch<Action>] | null>(null);

export function useAppState(): [AppState, Dispatch<Action>] {
  const value = useContext(AppStateContext);
  if (!value) throw new Error("useAppState needs an AppStateProvider above it");
  return value;
}
