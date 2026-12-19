// SP-2 and SP-31: a WebGL context lost after a good start, and the space failing for good. The app
// shows All projects with nothing of the scene left behind, and a lost context can come back.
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
  it("shows All projects with no focus, lit search or moon menu left over", () => {
    for (const type of ["spaceStopped", "webglLost"] as const) {
      const s = appReducer(busy(), { type });
      expect(s.webgl).toBe(false);
      expect(s.sheet).toBeNull();
      expect(s.focus).toEqual({ kind: "system" });
      expect(s.searchLit).toEqual([]);
      expect(s.moonMenu).toBeNull();
      expect(s.spaceStopped).toBe(type === "spaceStopped");
    }
  });

  it("comes back when the context does, leaving All projects showing", () => {
    const s = run(busy(), { type: "spaceStopped" }, { type: "spaceRestored", show: false });
    expect(s.webgl).toBe(true);
    expect(s.spaceStopped).toBe(false);
    expect(s.sheet).toBeNull();
  });

  it("comes back on Show the space again, with All projects still showing", () => {
    const s = run(busy(), { type: "spaceStopped" }, { type: "spaceRestored", show: true });
    expect(s.webgl).toBe(true);
    expect(s.sheet).toBeNull();
  });

  it("never brings back a space that failed for good", () => {
    const s = run(busy(), { type: "webglLost" }, { type: "spaceRestored", show: true });
    expect(s.webgl).toBe(false);
    expect(s.sheet).toBeNull();
  });
});
