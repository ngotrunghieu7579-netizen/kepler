import { afterEach, describe, expect, it } from "vitest";
import { readToken } from "../src/renderer/src/theme/tokens";

// Colors are read from the CSS variables at run time; this is that read.
const style = document.createElement("style");
style.textContent = `:root {
  --void: #ECEDEE;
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
