// What the app does for a click on the space: the pointer finds a moon, a planet, the sun or
// nothing (picking.ts), and this says which actions that dispatches.
import type { Action } from "../state/app-state";
import type { MoonGesture } from "./picking";

export function gestureActions(
  gesture: MoonGesture,
  at: { x: number; y: number },
  selectedMemoryId: string | null,
): Action[] {
  switch (gesture.type) {
    case "select":
      return [{ type: "selectMemory", id: gesture.id }];
    case "focus":
      return [
        gesture.body.kind === "sun"
          ? { type: "focusSun" }
          : { type: "focusProject", id: gesture.body.projectId },
      ];
    case "clear":
      // A new memory being written is left alone: it has no selected id.
      return selectedMemoryId === null
        ? [{ type: "closeMoonMenu" }]
        : [{ type: "closeMoonMenu" }, { type: "selectMemory", id: null }];
    case "menu":
      return [{ type: "openMoonMenu", id: gesture.id, ...at }];
    case "closeMenu":
      return [{ type: "closeMoonMenu" }];
    case "none":
      return [];
  }
}
