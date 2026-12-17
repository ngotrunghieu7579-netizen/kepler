// SP-2 and SP-31: a WebGL context lost after a good start, and the space failing for good. The app
// shows the List with nothing of the scene left behind, and a lost context can come back.
import { describe, expect, it } from "vitest";
import {
  type Action,
  type AppState,
  appReducer,
  initialState,
} from "../src/renderer/src/state/app-state";

const run = (state: AppState, ...actions: Action[]) => actions.reduce(appReducer, state);

const busy = () =>
  run(
    initialState(true, true),
    { type: "focusProject", id: "A" },
    { type: "lightSearch", ids: ["m1"] },
    { type: "openMoonMenu", id: "m1", x: 10, y: 10 },
  );

describe("a lost WebGL context", () => {
  it("shows the List preserving the return route but clearing search and menus", () => {
    for (const type of ["spaceStopped", "webglLost"] as const) {
      const s = appReducer(busy(), { type });
      expect(s.webgl).toBe(false);
      expect(s.sheet).toBe("list");
      expect(s.focus).toEqual(busy().focus);
      expect(s.searchLit).toEqual([]);
      expect(s.moonMenu).toBeNull();
      expect(s.spaceStopped).toBe(type === "spaceStopped");
    }
  });

  it("comes back when the context does, leaving the List open", () => {
    const s = run(busy(), { type: "spaceStopped" }, { type: "spaceRestored", show: false });
    expect(s.webgl).toBe(true);
    expect(s.spaceStopped).toBe(false);
    expect(s.sheet).toBe("list");
    // Now the List can be closed onto the space again.
    expect(appReducer(s, { type: "closeSheet" }).sheet).toBeNull();
  });

  it("comes back on Show the space again, with the List giving way", () => {
    const s = run(busy(), { type: "spaceStopped" }, { type: "spaceRestored", show: true });
    expect(s.webgl).toBe(true);
    expect(s.sheet).toBeNull();
  });

  it("never brings back a space that failed for good", () => {
    const s = run(busy(), { type: "webglLost" }, { type: "spaceRestored", show: true });
    expect(s.webgl).toBe(false);
    expect(s.sheet).toBe("list");
  });
});
