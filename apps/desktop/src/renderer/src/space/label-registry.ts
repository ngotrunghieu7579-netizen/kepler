// What ties the labels' DOM (Labels.tsx, outside the canvas) to the projector (LabelDriver.tsx,
// inside it): the nodes by label id, and which labels are shown. The projector moves the nodes by
// writing their transform directly, so no React state changes while the camera moves; the shown
// set changes only when the camera settles or the scene does.
import { useSyncExternalStore } from "react";

export interface CardInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface LabelRegistry {
  nodes: Map<string, HTMLElement>;
  /** The hover card, and the anchor (label id) it sits above, or null when nothing is hovered. */
  card: { node: HTMLElement | null; anchor: string | null };
  /**
   * What the window's chrome covers at each edge, in pixels: the hover card stays clear of it
   * (the top bar, and the planet view's list or the reading panel on the right).
   */
  cardInsets: CardInsets;
  /** Writes every node's position now. The projector sets it; Labels calls it after it renders new nodes. */
  refresh: (() => void) | null;
}

export const createLabelRegistry = (): LabelRegistry => ({
  nodes: new Map(),
  card: { node: null, anchor: null },
  cardInsets: { top: 64, right: 0, bottom: 0, left: 0 },
  refresh: null,
});

const NONE: ReadonlySet<string> = new Set();
let shown: ReadonlySet<string> = NONE;
const listeners = new Set<() => void>();

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
};

/** The labels that were placed on the last pass. */
export const shownLabels = {
  get: (): ReadonlySet<string> => shown,
  /** Notifies only when the set changed. */
  set(next: ReadonlySet<string>): void {
    if (same(shown, next)) return;
    shown = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export const useShownLabels = (): ReadonlySet<string> =>
  useSyncExternalStore(shownLabels.subscribe, shownLabels.get);
