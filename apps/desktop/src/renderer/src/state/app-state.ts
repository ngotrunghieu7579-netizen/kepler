// The one place that says what is open on screen. Esc walks this state from the top.
import { createContext, type Dispatch, useContext } from "react";
import { nextStep, type SetupStep } from "../first-run/steps";

export type Sheet = "list" | "sessions" | "projects" | "settings";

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

/** First-run setup is showing, at this step. `importStep`: whether this run has the Import history step. */
export interface FirstRunState {
  step: SetupStep;
  importStep: boolean;
}

export interface AppState {
  /**
   * The space can be drawn. Without WebGL the List sheet is the base layer: nothing closes it
   * into an empty void (space spec §11).
   */
  webgl: boolean;
  /** The flat sheet over the space, or null when the space itself is showing. */
  sheet: Sheet | null;
  /** Where inside the sheet to land, e.g. the Settings section "claude-code". */
  sheetTarget?: string;
  paletteOpen: boolean;
  /** The Activity popover over the status chip: what background work is doing. */
  activityOpen: boolean;
  selectedMemoryId: string | null;
  /** "new" is the reading panel on an empty memory; it has no selected id. */
  editing: "none" | "existing" | "new";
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
  /** The right-click menu of a moon, at the pointer. */
  moonMenu: { id: string; x: number; y: number } | null;
  /** Link to… was chosen on this memory: the panel opens its Links picker (and says so with `linkPickerShown`). */
  linkPickerFor?: string | null;
}

/** The actions that close a new memory's draft, so they ask first when it has text. */
type DiscardingAction =
  | { type: "selectMemory"; id: string | null; intent?: MemoryIntent }
  | { type: "newMemory" };

/** Why a memory is opened: to edit it, or to link it to another. */
export type MemoryIntent = "edit" | "link";

export type Action =
  | { type: "openSheet"; sheet: Sheet; target?: string }
  | { type: "closeSheet" }
  | { type: "openPalette" }
  | { type: "closePalette" }
  | { type: "toggleActivity" }
  | { type: "closeActivity" }
  | { type: "selectMemory"; id: string | null; intent?: MemoryIntent }
  | { type: "openMoonMenu"; id: string; x: number; y: number }
  | { type: "closeMoonMenu" }
  /** The panel opened its Links picker for a "Link to…". */
  | { type: "linkPickerShown" }
  | { type: "newMemory" }
  /** The reading panel's memory goes into edit mode (E, or a click on its text). */
  | { type: "editMemory" }
  /** Back to reading: saved, or the edit cancelled. */
  | { type: "stopEditing" }
  /** Without WebGL there is no planet to focus: the project's page opens instead. */
  | { type: "focusProject"; id: string | null }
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
  /** The first launch: show setup from its first step. */
  | { type: "startFirstRun"; importStep: boolean }
  /** Go on to the next step: Skip, Next, Esc. After the last step this does nothing. */
  | { type: "firstRunNext" }
  /** Setup is over (Done, Skip setup, or closed after a failed save). The List is what's left showing. */
  | { type: "endFirstRun" }
  /**
   * The space failed after the WebGL check passed (no context after all, a bad token, its code
   * didn't load): from now on the app behaves as it does without WebGL.
   */
  | { type: "webglLost" };

/**
 * Until milestone 4 the space has nothing to show, and without WebGL it cannot be drawn:
 * both open on the List sheet.
 */
export function initialState(webgl: boolean, milestone4: boolean): AppState {
  return {
    webgl,
    sheet: webgl && milestone4 ? null : "list",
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

/** The space is behind something that takes the input: a sheet, the palette or a dialog. */
export function spaceDimmed(s: AppState): boolean {
  return s.sheet !== null || s.paletteOpen || s.confirmDiscard || s.firstRun !== null;
}

/** A memory was picked (or let go): the camera goes to its moon, or back to the focus. */
const opened = (s: AppState, id: string | null): AppState =>
  id === null ? leaveMoon(s) : navTo(s, { kind: "moon", id });

/** What closing the sheet leaves: the space, or without WebGL the List under it. */
const sheetClosed = (s: AppState): AppState => ({
  ...s,
  sheet: s.webgl ? null : "list",
  sheetTarget: undefined,
});

/** Without WebGL the List is the floor: Esc goes on past it to what is under it. */
const closesSheet = (s: AppState) => s.sheet !== null && (s.webgl || s.sheet !== "list");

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

/** A new memory with text is never thrown away without asking. */
const asksFirst = (s: AppState) => s.editing === "new" && s.draftDirty;

/** Esc closes one thing: the discard question, palette, Activity, panel, sheet, focused planet, search lighting. */
function closeTopmost(s: AppState): AppState {
  // Esc skips the step; on the last one it does nothing, because Done is what records setup as done.
  if (s.firstRun) return appReducer(s, { type: "firstRunNext" });
  if (s.moonMenu) return { ...s, moonMenu: null };
  if (s.confirmDiscard) return { ...s, confirmDiscard: false, afterDiscard: undefined };
  if (s.paletteOpen) return { ...s, paletteOpen: false };
  if (s.activityOpen) return { ...s, activityOpen: false };
  if (panelOpen(s)) {
    if (s.editing === "new" && s.draftDirty) return { ...s, confirmDiscard: true };
    return closePanel(s);
  }
  if (closesSheet(s)) return sheetClosed(s);
  if (s.focus.kind !== "system") return navTo({ ...s, focus: SYSTEM }, SYSTEM);
  if (s.searchLit.length > 0) return { ...s, searchLit: [] };
  return s;
}

/** What can't happen while setup is over the window: the dock, the palette and the shortcuts are all stopped here. */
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
]);

export function appReducer(state: AppState, action: Action): AppState {
  if (state.firstRun && BLOCKED_BY_FIRST_RUN.has(action.type)) return state;
  switch (action.type) {
    case "openSheet":
      return {
        ...state,
        sheet: action.sheet,
        sheetTarget: action.target,
        paletteOpen: false,
        activityOpen: false,
        moonMenu: null,
      };
    case "closeSheet":
      return closesSheet(state) ? sheetClosed(state) : state;
    case "openPalette":
      return { ...state, paletteOpen: true, activityOpen: false, moonMenu: null };
    case "closePalette":
      return { ...state, paletteOpen: false };
    case "toggleActivity":
      return { ...state, activityOpen: !state.activityOpen, paletteOpen: false, moonMenu: null };
    case "closeActivity":
      return state.activityOpen ? { ...state, activityOpen: false } : state;
    case "selectMemory":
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
      return navTo({ ...sheetClosed(state), focus, moonMenu: null }, focus);
    }
    case "focusSun":
      return state.webgl
        ? navTo({ ...state, focus: { kind: "sun" }, moonMenu: null }, { kind: "sun" })
        : state;
    case "home": {
      const kept = asksFirst(state) ? state : closePanel(state);
      return navTo({ ...kept, focus: SYSTEM, moonMenu: null }, SYSTEM, true);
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
      const closed = closePanel(state);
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
      const step = nextStep(state.firstRun.step, state.firstRun.importStep);
      return step ? { ...state, firstRun: { ...state.firstRun, step } } : state;
    }
    case "endFirstRun":
      return { ...state, firstRun: null, sheet: "list", sheetTarget: undefined };
    case "webglLost":
      return state.sheet === null
        ? { ...state, webgl: false, sheet: "list", sheetTarget: undefined }
        : { ...state, webgl: false };
  }
}

export const AppStateContext = createContext<[AppState, Dispatch<Action>] | null>(null);

export function useAppState(): [AppState, Dispatch<Action>] {
  const value = useContext(AppStateContext);
  if (!value) throw new Error("useAppState needs an AppStateProvider above it");
  return value;
}
