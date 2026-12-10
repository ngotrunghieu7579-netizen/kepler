// What the pointer is over, shared between the canvas (which finds it), the planet view's list
// (which lights the row) and the hover card (which shows its details). Tiny external stores:
// setting them is event-driven, never per frame.
import { useSyncExternalStore } from "react";

function createStore<T>(initial: T, same: (a: T, b: T) => boolean) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: (): T => value,
    set(next: T): void {
      if (same(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The moon (memory id) under the pointer, or the list row the pointer is on. */
export const hoverStore = createStore<string | null>(null, (a, b) => a === b);

export const useHoveredMoon = (): string | null =>
  useSyncExternalStore(hoverStore.subscribe, hoverStore.get);

/**
 * Marks an element that sets the hover itself (the planet names, the planet view's list). React
 * fires its enter from the canvas's `pointerout`, before the canvas's own `pointerleave`, so the
 * canvas must not clear the hover when the pointer leaves for one of these.
 */
export const HOVER_SOURCE = "data-hover-source";

/** Whether the canvas, left for `to`, should clear the hover: not when `to` sets its own. */
export function clearsHoverOnLeave(to: EventTarget | null): boolean {
  return !(to instanceof Element && to.closest(`[${HOVER_SOURCE}]`) !== null);
}

/** The sun or a planet under the pointer (on the canvas or its name label). */
export type HoveredBody = { kind: "sun" } | { kind: "planet"; projectId: string } | null;

const bodyKey = (b: HoveredBody) => (b === null ? "" : b.kind === "sun" ? "sun" : b.projectId);

export const bodyHoverStore = createStore<HoveredBody>(null, (a, b) => bodyKey(a) === bodyKey(b));

/**
 * Forgets what was hovered. The view changing under a still pointer (a focus, a memory opened or
 * closed) sends no pointer event, so a card would otherwise stay over a view that moved on.
 */
export function clearHover(): void {
  hoverStore.set(null);
  bodyHoverStore.set(null);
}

export const useHoveredBody = (): HoveredBody =>
  useSyncExternalStore(bodyHoverStore.subscribe, bodyHoverStore.get);
