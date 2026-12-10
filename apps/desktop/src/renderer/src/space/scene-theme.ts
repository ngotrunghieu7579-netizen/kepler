// The scene's colors: the same tokens as the window (tokens.css), read from the CSS variables at
// run time. The app is dark only, so they are read once.
import { useState } from "react";
import { Color, SRGBColorSpace } from "three";
import { type ColorToken, readNumberToken, readToken } from "../theme/tokens";

/** A token's color: sRGB channels 0–255, and its alpha (the rings and the dim are translucent). */
export interface SceneColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

// Some Chromium builds hand back a translucent token as 8-digit hex (red, green, blue, alpha), so 4 and 8 digits
// are read too.
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTIONAL = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

/** Reads a token value in the forms tokens.css uses. three.js's own parser drops the alpha. */
export function parseColor(value: string): SceneColor {
  const text = value.trim();
  const hex = HEX.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    const channel = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    const alpha = full.length === 8 ? Math.round((channel(6) / 255) * 1000) / 1000 : 1;
    return { r: channel(0), g: channel(2), b: channel(4), alpha };
  }
  const fn = FUNCTIONAL.exec(text);
  if (fn) {
    const [, r, g, b, a] = fn;
    return { r: Number(r), g: Number(g), b: Number(b), alpha: a === undefined ? 1 : Number(a) };
  }
  throw new Error(`The scene can't read the color "${value}".`);
}

export interface SceneTheme {
  void: SceneColor;
  /** The Photosphere, core to limb: sun, bright, mid, limb, edge. */
  sun: SceneColor;
  sunRamp: [SceneColor, SceneColor, SceneColor, SceneColor, SceneColor];
  sunHalo: SceneColor;
  ring: SceneColor;
  /** An orbit under the pointer or in focus. */
  ringOn: SceneColor;
  /** The planets' faint edge, from behind. */
  rim: SceneColor;
  /** What the bodies cast on the plane (the shadow tiers). */
  shadowScene: SceneColor;
  /** The moons of About me: they have no project, so no ramp. */
  moonAbout: SceneColor;
  /** A lit moon (hovered, selected, found by a search, or new today): the text colour. */
  moonLit: SceneColor;
  /** A planet's moons: a quiet grey, as in the prototype (Agreed 2026-12-07). */
  moonPlain: SceneColor;
  /** A faint light of the moons' own, so one in front of the bright sun is a grey dot, not a hole. */
  moonGlow: SceneColor;
  /** How far each planet is lifted toward the light end of its ramp: 0 is none. */
  planetLift: number;
  /** The sun's light intensities: its key, the ambient fill, and the rim from behind. */
  lighting: { key: number; fill: number; rim: number };
}

const read = (name: ColorToken) => parseColor(readToken(name));

/** The scene's tokens as the window shows them now. */
export function readSceneTheme(): SceneTheme {
  return {
    void: read("void"),
    sun: read("sun"),
    sunRamp: [read("sun"), read("sun-bright"), read("sun-mid"), read("sun-limb"), read("sun-edge")],
    sunHalo: read("sun-halo"),
    ring: read("ring"),
    ringOn: read("ring-on"),
    rim: read("rim"),
    shadowScene: read("shadow-scene"),
    moonAbout: read("moon-about"),
    moonLit: read("text"),
    moonPlain: read("tertiary"),
    moonGlow: read("hairline"),
    planetLift: readNumberToken("planet-lift"),
    lighting: {
      key: readNumberToken("sun-key"),
      fill: readNumberToken("sun-fill"),
      rim: readNumberToken("sun-rim"),
    },
  };
}

/** The scene's tokens, read once: the theme never changes while the app runs. */
export function useSceneTheme(): SceneTheme {
  const [theme] = useState(readSceneTheme);
  return theme;
}

/** A token's color for three.js. Its alpha is the material's opacity, set apart. */
export function sceneColor({ r, g, b }: SceneColor): Color {
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
}
