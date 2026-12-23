// The keys and Esc around the space's focus, as the reducer keeps it (app-state.ts).
import { describe, expect, it } from "vitest";
import {
  type Action,
  type AppState,
  appReducer,
  focusedProjectId,
  initialState,
} from "../src/renderer/src/state/app-state";

const run = (state: AppState, ...actions: Action[]) => actions.reduce(appReducer, state);

describe("keys and Esc around the focus", () => {
  const planets = ["a", "b", "c"];
  const base = run(initialState(true, true), { type: "setPlanetOrder", ids: planets });

  it("Esc steps a planet out to the system", () => {
    const s = run(base, { type: "focusProject", id: "b" });
    expect(run(s, { type: "escape" }).focus).toEqual({ kind: "system" });
  });

  it("] from the last planet wraps to the first", () => {
    const last = run(base, { type: "focusProject", id: "c" });
    expect(focusedProjectId(run(last, { type: "stepPlanet", dir: 1 }))).toBe("a");
  });

  it("Home from a focused moon goes to the system", () => {
    const s = run(base, { type: "focusProject", id: "b" }, { type: "selectMemory", id: "m1" });
    const home = run(s, { type: "home" });
    expect(home.focus).toEqual({ kind: "system" });
    expect(home.selectedMemoryId).toBeNull();
    expect(home.nav).toMatchObject({ to: { kind: "system" }, home: true });
  });
});
