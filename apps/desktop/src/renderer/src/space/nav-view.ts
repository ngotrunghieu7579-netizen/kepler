// Where the camera goes for the app's errands (state/app-state.ts `Nav`), from the scene alone:
// the sun's and the planets' bands and places, the moons' places and the system's extent. A body
// is framed in the room its side list leaves; a memory in the room the reading panel leaves.
import type { SceneMoon, SpaceScene } from "@kepler/backend/protocol";
import type { Nav, SpaceFocus } from "../state/app-state";
import { bodyView, limitsFor, moonView, panelFraction, systemView, type View } from "./camera";

/** The planets by size, largest first (the order `[` and `]` step through). */
export function planetsBySize(planets: SpaceScene["planets"]): string[] {
  return [...planets]
    .sort(
      (a, b) =>
        b.radius - a.radius ||
        b.memoryCount - a.memoryCount ||
        (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0),
    )
    .map((p) => p.projectId);
}

/** The body a moon belongs to: the sun for About me, else its project's planet. */
const bodyOf = (moon: Pick<SceneMoon, "projectId">): SpaceFocus =>
  moon.projectId === null ? { kind: "sun" } : { kind: "planet", projectId: moon.projectId };

/**
 * In a planet view, a memory of another body (from Ctrl+K, a link, the List) moves the view to
 * that body, so its list is the one the panel goes back to. Null: nothing to change (no body in
 * focus, no such moon, or the moon is the focused body's own).
 */
export function refocusFor(
  focus: SpaceFocus,
  moon: Pick<SceneMoon, "projectId"> | undefined,
): SpaceFocus | null {
  if (focus.kind === "system" || !moon) return null;
  if (moon.projectId === null) return focus.kind === "sun" ? null : bodyOf(moon);
  return focus.kind === "planet" && focus.projectId === moon.projectId ? null : bodyOf(moon);
}

/**
 * Where the camera goes for the app's last errand (`nav`). A missing body (a project archived
 * meanwhile, a memory not in the scene) gives null: the camera stays where it is. In a planet view
 * (`focus` on the sun or a planet), a memory of that body keeps the body's framing: its reading
 * panel takes the side list's place, so the room is the same.
 */
export function viewForNav(
  nav: Nav,
  scene: SpaceScene | null,
  frame: { azimuth: number; width: number; height: number },
  focus: SpaceFocus = { kind: "system" },
): View | null {
  const extent = scene?.extent ?? 0;
  const limits = limitsFor(extent).distance;
  const { to } = nav;
  if (to.kind === "system") return systemView(extent);
  if (!scene) return null;
  // The side list and the reading panel take the same place on the right.
  const room = {
    fraction: panelFraction(frame.width),
    aspect: frame.height > 0 ? frame.width / frame.height : 0,
  };
  if (to.kind === "sun") {
    return bodyView({ x: 0, z: 0, band: scene.sun.band }, limits, room, frame.azimuth);
  }
  if (to.kind === "planet") {
    const planet = scene.planets.find((p) => p.projectId === to.projectId);
    return planet ? bodyView(planet, limits, room, frame.azimuth) : null;
  }
  const moon = scene.moons.find((m) => m.id === to.id);
  if (!moon) return null;
  const ownBody =
    (focus.kind === "sun" && moon.projectId === null) ||
    (focus.kind === "planet" && moon.projectId === focus.projectId);
  if (ownBody) return viewForNav({ ...nav, to: focus }, scene, frame, focus);
  return moonView(moon, room, frame.azimuth, limits);
}
