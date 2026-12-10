import { afterEach, describe, expect, it } from "vitest";
import { rampColors, readToken } from "../src/renderer/src/theme/tokens";

// The scene reads its colors from the CSS variables at run time; this is that read.
const style = document.createElement("style");
style.textContent = `:root {
  --void: #ECEDEE;
  --ramp-sage-dark: #2C3A33;
  --ramp-sage-mid: #62786B;
  --ramp-sage-light: #BCC9C0;
}`;
document.head.append(style);

afterEach(() => {
  document.documentElement.removeAttribute("style");
});

describe("readToken", () => {
  it("reads a variable from the document root", () => {
    expect(readToken("void")).toBe("#ECEDEE");
  });

  it("returns the value of a changed variable", () => {
    document.documentElement.style.setProperty("--void", "#131417");
    expect(readToken("void")).toBe("#131417");
  });
});

describe("rampColors", () => {
  it("returns the dark, mid and light colors of a ramp", () => {
    expect(rampColors("sage")).toEqual({ dark: "#2C3A33", mid: "#62786B", light: "#BCC9C0" });
  });
});
