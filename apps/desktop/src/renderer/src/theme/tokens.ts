import type { ProjectRamp } from "@kepler/backend/protocol";

/** The color tokens in tokens.css. The app is dark only, so each has one value. */
const COLOR_TOKENS = [
  "void",
  "sheet",
  "panel",
  "raised",
  "popover",
  "text",
  "body",
  "text-secondary",
  "tertiary",
  "muted",
  "accent",
  "accent-strong",
  "accent-tint",
  "accent-line",
  "hairline",
  "divider",
  "line-strong",
  "focus",
  "link",
  "primary",
  "primary-hover",
  "on-primary",
  "selected",
  "selected-ring",
  "mark",
  "success",
  "agent-claude-code",
  "agent-claude-desktop",
  "agent-codex",
  "agent-you",
  "failure",
  "failure-text",
  "failure-fill",
  "failure-line",
  "sun",
  "sun-bright",
  "sun-mid",
  "sun-limb",
  "sun-edge",
  "sun-halo",
  "about-me",
  "no-project",
  "ring",
  "ring-on",
  "dim",
  "rim",
  "shadow-scene",
  "moon-about",
  "no-project",
] as const;

/** Shadow tokens: CSS only, not for the scene. */
const SHADOW_TOKENS = [
  "elevation-island",
  "elevation-popover",
  "elevation-window",
  "ring-hairline",
] as const;

/**
 * The scene's numbers for how the space is lit (the sun's key, fill and
 * rim intensities) and how far each planet is lifted toward the light end of its ramp (none in the dark).
 */
const SCENE_NUMBER_TOKENS = ["planet-lift", "sun-key", "sun-fill", "sun-rim"] as const;

export type SceneNumberToken = (typeof SCENE_NUMBER_TOKENS)[number];

/** Every color, shadow and scene-number token. */
export const THEMED_TOKENS = [...COLOR_TOKENS, ...SHADOW_TOKENS, ...SCENE_NUMBER_TOKENS] as const;

/** The project ramps, in the order projects are given them (first unused, then cycling). */
export const RAMP_NAMES = [
  "slate-blue",
  "sage",
  "mauve",
  "steel-teal",
  "dusty-rose",
  "iris",
  "deep-ocean",
  "plum",
  "moss",
  "glacier",
] as const satisfies readonly ProjectRamp[];

// The list above must name every member of the back end's ProjectRamp; this fails to compile if not.
type MissingRamp = Exclude<ProjectRamp, (typeof RAMP_NAMES)[number]>;
const rampListIsComplete: [MissingRamp] extends [never] ? true : never = true;
void rampListIsComplete;

type RampStep = "dark" | "mid" | "light";

export type TokenName = (typeof THEMED_TOKENS)[number] | `ramp-${ProjectRamp}-${RampStep}`;

/** The tokens that are colors: all the scene may ask for. */
export type ColorToken = (typeof COLOR_TOKENS)[number] | `ramp-${ProjectRamp}-${RampStep}`;

/** The current value of a color token as the browser resolves it. For the scene. */
export function readToken(name: ColorToken): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
}

/** The current value of a scene number token (follows the theme). A missing one throws. */
export function readNumberToken(name: SceneNumberToken): number {
  const text = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  const value = Number.parseFloat(text);
  if (!Number.isFinite(value)) throw new Error(`The scene can't read --${name} ("${text}").`);
  return value;
}

/** A ramp's three colors: the planet texture runs from dark through mid to light. */
export function rampColors(ramp: ProjectRamp): Record<RampStep, string> {
  return {
    dark: readToken(`ramp-${ramp}-dark`),
    mid: readToken(`ramp-${ramp}-mid`),
    light: readToken(`ramp-${ramp}-light`),
  };
}
