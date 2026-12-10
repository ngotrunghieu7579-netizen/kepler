// The scene's colors come from the same tokens as the rest of the window, read at run time.
import { describe, expect, it } from "vitest";
import { parseColor } from "../src/renderer/src/space/scene-theme";

describe("parseColor", () => {
  it("reads the token forms tokens.css uses", () => {
    expect(parseColor("#ecedee")).toEqual({ r: 0xec, g: 0xed, b: 0xee, alpha: 1 });
    expect(parseColor(" #FFF ")).toEqual({ r: 255, g: 255, b: 255, alpha: 1 });
    expect(parseColor("rgba(31, 31, 29, 0.06)")).toEqual({ r: 31, g: 31, b: 29, alpha: 0.06 });
    expect(parseColor("rgb(19,20,23)")).toEqual({ r: 19, g: 20, b: 23, alpha: 1 });
  });

  it("reads hex with alpha, as some Chromium builds serialize an rgba() token", () => {
    expect(parseColor("#f0a03e33")).toEqual({ r: 240, g: 160, b: 62, alpha: 0.2 });
    expect(parseColor("#fff8")).toEqual({ r: 255, g: 255, b: 255, alpha: 0.533 });
  });

  it("refuses what it can't read rather than guessing", () => {
    expect(() => parseColor("")).toThrow();
    expect(() => parseColor("warm white")).toThrow();
  });
});
