import { describe, expect, it } from "vitest";
import { diffWords } from "../src/renderer/src/panel/diff";

const graphemes = (text: string) =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(
    (s) => s.segment,
  );

/** Every grapheme of `text` lies whole inside one op. */
function keepsWhole(ops: { text: string }[], text: string): boolean {
  const cut = new Set<number>();
  let at = 0;
  for (const op of ops) {
    at += op.text.length;
    cut.add(at);
  }
  let pos = 0;
  for (const g of graphemes(text)) {
    for (let i = pos + 1; i < pos + g.length; i++) if (cut.has(i)) return false;
    pos += g.length;
  }
  return true;
}

const side = (ops: ReturnType<typeof diffWords>, keep: "add" | "del") =>
  ops
    .filter((o) => o.op === "same" || o.op === keep)
    .map((o) => o.text)
    .join("");

describe("diffWords", () => {
  it("returns one same run for equal text, and nothing for two empty strings", () => {
    expect(diffWords("Cà phê sữa đá", "Cà phê sữa đá")).toEqual([
      { op: "same", text: "Cà phê sữa đá" },
    ]);
    expect(diffWords("", "")).toEqual([]);
  });

  it("marks added and removed words, removals first within a change", () => {
    expect(diffWords("the quick fox", "the slow fox")).toEqual([
      { op: "same", text: "the " },
      { op: "del", text: "quick" },
      { op: "add", text: "slow" },
      { op: "same", text: " fox" },
    ]);
    expect(diffWords("", "new")).toEqual([{ op: "add", text: "new" }]);
    expect(diffWords("old", "")).toEqual([{ op: "del", text: "old" }]);
  });

  it('keeps "cà phê" and an emoji whole', () => {
    const ops = diffWords("Tôi thích cà phê 😀", "Tôi thích cà phê sữa 😃");
    expect(ops).toEqual([
      { op: "same", text: "Tôi thích cà phê " },
      { op: "del", text: "😀" },
      { op: "add", text: "sữa 😃" },
    ]);
  });

  it("never splits a word with a changed diacritic, or a ZWJ emoji sequence", () => {
    const before = "Họp nhóm 👨‍👩‍👧 ở quán cà phê";
    const after = "Họp nhóm 👨‍👩‍👦 ở quán cà phe";
    const ops = diffWords(before, after);
    expect(ops).toContainEqual({ op: "del", text: "👨‍👩‍👧" });
    expect(ops).toContainEqual({ op: "add", text: "👨‍👩‍👦" });
    expect(ops).toContainEqual({ op: "del", text: "phê" });
    expect(ops).toContainEqual({ op: "add", text: "phe" });
    expect(
      keepsWhole(
        ops.filter((o) => o.op !== "add"),
        before,
      ),
    ).toBe(true);
    expect(
      keepsWhole(
        ops.filter((o) => o.op !== "del"),
        after,
      ),
    ).toBe(true);
  });

  it("treats the same word typed composed or decomposed as unchanged, and shows the new text", () => {
    const composed = "cà phê".normalize("NFC");
    const decomposed = "cà phê".normalize("NFD");
    expect(composed).not.toBe(decomposed);
    expect(diffWords(composed, decomposed)).toEqual([{ op: "same", text: decomposed }]);
  });

  it("rebuilds both texts exactly, even for long ones", () => {
    const words = (n: number, seed: number) =>
      Array.from({ length: n }, (_, i) => `từ${(i * seed) % 97}`).join(" ");
    const a = words(3000, 7);
    const b = words(3000, 11);
    const ops = diffWords(a, b);
    expect(side(ops, "del")).toBe(a);
    expect(side(ops, "add")).toBe(b);
  });

  it("a small edit in a long text stays small", () => {
    const long = Array.from({ length: 4000 }, (_, i) => `word${i}`).join(" ");
    const edited = long.replace("word2000", "changed");
    const ops = diffWords(long, edited);
    expect(ops.filter((o) => o.op !== "same")).toEqual([
      { op: "del", text: "word2000" },
      { op: "add", text: "changed" },
    ]);
  });
});
