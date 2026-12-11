// A memory of another body opened in a planet view (from Ctrl+K, a link, the List) moves the view
// to that body once, so the panel's Back lands on that body's list. Only the opening does: the
// errand to the memory's moon (`nav.to.kind === "moon"`) is answered once per errand. A planet,
// the sun or Esc chosen after it is never undone by the memory that is still open (SP-1), a scene
// that is read again changes nothing, and a sheet open over the space stays open (SP-3).
import type { SceneMoon } from "@kepler/backend/protocol";
import { type Dispatch, useEffect, useRef } from "react";
import type { Action, Nav, SpaceFocus } from "../state/app-state";
import { refocusFor } from "./nav-view";

export function useRefocusOnOpen(
  nav: Nav,
  focus: SpaceFocus,
  moons: readonly Pick<SceneMoon, "id" | "projectId">[] | undefined,
  dispatch: Dispatch<Action>,
): void {
  /** The last errand answered. */
  const answered = useRef<number | null>(null);
  useEffect(() => {
    if (answered.current === nav.seq) return;
    if (nav.to.kind !== "moon") {
      answered.current = nav.seq;
      return;
    }
    // The scene may not be read yet, or not hold the memory yet: answered when it does.
    if (!moons) return;
    const id = nav.to.id;
    const moon = moons.find((m) => m.id === id);
    if (!moon) return;
    answered.current = nav.seq;
    const next = refocusFor(focus, moon);
    if (next?.kind === "sun") dispatch({ type: "focusSun" });
    else if (next?.kind === "planet")
      dispatch({ type: "focusProject", id: next.projectId, keepSheet: true });
  }, [nav, focus, moons, dispatch]);
}
