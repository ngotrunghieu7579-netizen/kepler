import { type FocusEvent, useEffect, useRef } from "react";
import { documentOf, isElement } from "./realm";

/**
 * When the control that had focus inside a block goes away (a button that is replaced by
 * progress, a block that unmounts once its work is done), focus would fall to <body> and a
 * keyboard or screen-reader user would be lost. This keeps it: put `onFocus` on the block's
 * wrapper and `holder` on a line with tabIndex -1 that stays (a status line). After each render,
 * if the last focused element in the block is gone and nothing else has focus, the line takes it.
 * Focus the person moved elsewhere is never taken back. The same pattern as AgentsSection's and
 * first run's summaries line (B-I1).
 */
export function useKeepFocus<T extends HTMLElement>() {
  const holder = useRef<T>(null);
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    const was = focused.current;
    if (!was || was.isConnected) return;
    focused.current = null;
    const page = documentOf(holder.current);
    const active = page.activeElement;
    if (active === null || active === page.body) holder.current?.focus();
  });
  const onFocus = (e: FocusEvent) => {
    focused.current = isElement(e.target) ? e.target : null;
  };
  return { holder, onFocus };
}
