// SP-1 and SP-3: opening a memory of another body moves the planet view to that body once; what
// the person chooses after that (another planet, the sun, Esc) is never undone by the open
// memory, and a sheet open over the space stays open.
import { act, renderHook } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { useRefocusOnOpen } from "../src/renderer/src/space/refocus";
import { type Action, appReducer, initialState } from "../src/renderer/src/state/app-state";

const MOONS = [
  { id: "a1", projectId: "A" },
  { id: "b1", projectId: "B" },
  { id: "me", projectId: null },
];

/** The real reducer with the hook on top, as SpaceCanvas wires them. */
function setup(moons: typeof MOONS | null = MOONS) {
  return renderHook(
    ({ moons: m }) => {
      const [state, dispatch] = useReducer(appReducer, initialState(true, true));
      useRefocusOnOpen(state.nav, state.focus, m ?? undefined, dispatch);
      return { state, dispatch };
    },
    { initialProps: { moons } },
  );
}

const send = (r: ReturnType<typeof setup>, action: Action) =>
  act(() => r.result.current.dispatch(action));

describe("useRefocusOnOpen", () => {
  it("moves a planet view to the opened memory's planet once", () => {
    const r = setup();
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "selectMemory", id: "b1" });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "B" });
    expect(r.result.current.state.selectedMemoryId).toBe("b1");
  });

  it("never undoes a planet, the sun or Esc chosen after the memory opened", () => {
    const r = setup();
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "selectMemory", id: "b1" });
    send(r, { type: "focusProject", id: "A" });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "A" });
    send(r, { type: "focusSun" });
    expect(r.result.current.state.focus).toEqual({ kind: "sun" });
    send(r, { type: "stepPlanet", dir: 1 });
    send(r, { type: "setPlanetOrder", ids: ["A", "B"] });
    send(r, { type: "stepPlanet", dir: 1 });
    expect(r.result.current.state.focus.kind).toBe("planet");
    expect(r.result.current.state.selectedMemoryId).toBe("b1");
  });

  it("changes nothing when the scene is read again", () => {
    const r = setup();
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "selectMemory", id: "b1" });
    send(r, { type: "focusProject", id: "A" });
    r.rerender({ moons: [...MOONS] });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "A" });
  });

  it("waits for the scene when the memory isn't in it yet", () => {
    const r = setup(null);
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "selectMemory", id: "b1" });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "A" });
    r.rerender({ moons: MOONS });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "B" });
  });

  it("keeps a sheet open when a memory of another planet is opened from it", () => {
    const r = setup();
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "openSheet", sheet: "sessions" });
    send(r, { type: "selectMemory", id: "b1" });
    expect(r.result.current.state.sheet).toBe("sessions");
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "B" });
  });

  it("leaves the whole system alone, and a memory of the body in view", () => {
    const r = setup();
    send(r, { type: "selectMemory", id: "b1" });
    expect(r.result.current.state.focus).toEqual({ kind: "system" });
    send(r, { type: "focusProject", id: "A" });
    send(r, { type: "selectMemory", id: "a1" });
    expect(r.result.current.state.focus).toEqual({ kind: "planet", projectId: "A" });
  });
});
