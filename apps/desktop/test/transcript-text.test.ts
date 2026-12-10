import { describe, expect, it } from "vitest";
import { splitInsights } from "../src/renderer/src/sheets/transcript-text";

describe("splitInsights", () => {
  it("lifts a backtick-framed Insight out of the text", () => {
    const text = [
      "Before.",
      "`✶ Insight ─────────────────────────────────────`",
      "- **One:** a",
      "- **Two:** b",
      "`─────────────────────────────────────────────────`",
      "",
      "**Done**",
    ].join("\n");
    expect(splitInsights(text)).toEqual([
      { kind: "text", text: "Before." },
      { kind: "insight", text: "- **One:** a\n- **Two:** b" },
      { kind: "text", text: "**Done**" },
    ]);
  });

  it("accepts the star variant and an unclosed insight", () => {
    expect(splitInsights("`★ Insight ———`\n- a")).toEqual([{ kind: "insight", text: "- a" }]);
  });

  it("leaves ordinary text alone", () => {
    expect(splitInsights("Hello\n\n- a")).toEqual([{ kind: "text", text: "Hello\n\n- a" }]);
  });
});
