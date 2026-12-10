// Level of detail (space spec §4, §6.2): a planet's moons fade in as the camera nears the planet.
// Their titles never show by distance: only in the hover card (HoverCard.tsx). The moon material (moon-material.ts) runs the same
// fade in its vertex shader, so a glide fades moons with no per-frame work in JavaScript; this is
// the tested twin of that shader, as ramp.ts is for the planets'.

/** Under this distance (camera to planet) a planet's moons are fully shown. */
export const MOONS_FULL = 24;
/** Beyond this distance they are not drawn at all. */
export const MOONS_GONE = 34;

/** 0 beyond 34, 1 under 24, a smoothstep between. A focused planet's moons are always 1 (the caller's). */
export function moonOpacity(cameraToPlanet: number): number {
  const t = Math.min(1, Math.max(0, (MOONS_GONE - cameraToPlanet) / (MOONS_GONE - MOONS_FULL)));
  return t * t * (3 - 2 * t);
}
