import { useEffect, useRef } from "react";

/**
 * The "steps back out" ladder inside a sheet: a session page, a project page and a documents page
 * each register their Back here while they show. When Esc would close the sheet, the newest step
 * runs instead, so Esc goes back one level at a time and closes the sheet only from its top page.
 */
const steps: { current: () => void }[] = [];

/** Runs the newest back step, if a page registered one. True when one ran. */
export function stepBack(): boolean {
  const step = steps[steps.length - 1];
  if (!step) return false;
  step.current();
  return true;
}

/** While mounted, Esc that would close the sheet calls `back` instead. */
export function useBackStep(back: () => void): void {
  const ref = useRef(back);
  ref.current = back;
  useEffect(() => {
    const entry = ref;
    steps.push(entry);
    return () => {
      const at = steps.indexOf(entry);
      if (at >= 0) steps.splice(at, 1);
    };
  }, []);
}
