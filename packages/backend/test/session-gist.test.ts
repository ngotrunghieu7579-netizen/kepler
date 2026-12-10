import { describe, expect, it } from "vitest";
import { gistOf } from "../src/jobs/summary-state.js";

describe("a summary's gist for the Sessions timeline", () => {
  it("is the first sentence of the first line of prose", () => {
    expect(gistOf("Built the dock. Then tested it.")).toBe("Built the dock.");
  });

  it("skips headings and drops list marks and emphasis", () => {
    expect(gistOf("## Summary\r\n\r\n- **Fixed** the `hex` parser. More.")).toBe(
      "Fixed the hex parser.",
    );
  });

  it("cuts a long sentence on a word, with an ellipsis", () => {
    const gist = gistOf(`${"word ".repeat(60)}end`) ?? "";
    expect(gist.length).toBeLessThanOrEqual(181);
    expect(gist.endsWith("word…")).toBe(true);
  });

  it("is nothing for a summary with no prose", () => {
    expect(gistOf("# Title\n\n")).toBeUndefined();
  });
});
