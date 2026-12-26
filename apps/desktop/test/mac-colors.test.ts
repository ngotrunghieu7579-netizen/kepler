import { describe, expect, it } from "vitest";
import { macColors } from "../src/renderer/src/theme/mac-colors";

function luminance(hex: string) {
  return [1, 3, 5].reduce((sum, i, n) => {
    const channel = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return (
      sum +
      (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4) *
        ([0.2126, 0.7152, 0.0722][n] ?? 0)
    );
  }, 0);
}

describe("Mac control colours", () => {
  const dark = { accent: "#ffcc00", red: "#ff453a", orange: "#ff9f0a", green: "#30d158" };
  const light = { accent: "#007aff", red: "#ff3b30", orange: "#ff9500", green: "#34c759" };
  it("follows both system appearances and preserves readable native colours", () => {
    expect(macColors({ dark, light }, "dark").accent).toBe(dark.accent);
    expect(macColors({ dark, light }, "light").accent).not.toBe(dark.accent);
    expect(macColors({ dark: { ...dark, accent: dark.green }, light }, "dark").accent).toBe(
      dark.green,
    );
  });
  for (const theme of ["light", "dark"] as const) {
    it(`keeps labels legible against raised surfaces and action fills in ${theme}`, () => {
      for (const accent of ["#ffffff", "#000000", "#ffcc00", "#007aff", "#949494", "#af52de"]) {
        const palette = macColors(
          { dark: { ...dark, accent }, light: { ...light, accent } },
          theme,
        );
        const raised = luminance(theme === "dark" ? "#2a2a2a" : "#ebebee");
        for (const color of [
          palette.accent,
          palette.success,
          palette.failure,
          palette["conflict-attention"],
        ]) {
          const value = luminance(color);
          expect(
            (Math.max(value, raised) + 0.05) / (Math.min(value, raised) + 0.05),
          ).toBeGreaterThanOrEqual(4.5);
        }
        for (const color of [palette.primary, palette.danger])
          expect(1.05 / (luminance(color) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
