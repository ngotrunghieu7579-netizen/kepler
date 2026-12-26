import type { SystemColors } from "../../../shared/native";

// AppKit supplies sRGB hex values. Bright accents such as yellow need separate shades
// for links on light surfaces and for buttons with white labels.
function shade(hex: string, light: boolean, limit: number) {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  for (let step = 0; step <= 100; step++) {
    const bytes = channels.map((c) => Math.round(c + (((light ? 255 : 0) - c) * step) / 100));
    const luminance = bytes.reduce((sum, byte, i) => {
      const c = byte / 255;
      const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return sum + linear * ([0.2126, 0.7152, 0.0722][i] ?? 0);
    }, 0);
    if (light ? luminance >= limit : luminance <= limit)
      return `#${bytes.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }
  return hex;
}

export function macColors(colors: SystemColors, theme: "dark" | "light") {
  const { accent, green, orange, red } = colors[theme];
  const dark = theme === "dark";
  // Allow 4.5:1 for small text against the raised surfaces in both themes, and
  // 3:1 for the field outline. Solid buttons have white labels in both themes.
  const text = (hex: string) => shade(hex, dark, dark ? 0.32 : 0.14);
  return {
    accent: text(accent),
    "accent-line": shade(accent, dark, dark ? 0.2 : 0.23),
    primary: shade(accent, false, 0.18),
    success: text(green),
    "conflict-attention": text(orange),
    failure: text(red),
    danger: shade(red, false, 0.18),
  };
}
