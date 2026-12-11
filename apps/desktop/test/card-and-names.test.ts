// SP-6 and SP-11: the hover card stays inside the free part of the window, and a name's box is
// estimated by code point and script, and never wider than its cut.
import { describe, expect, it } from "vitest";
import {
  bodyLabelSize,
  clampCard,
  NAME_MAX,
  placeLabels,
  textWidth,
} from "../src/renderer/src/space/label-layout";

const VIEW = { width: 820, height: 560 };
const INSETS = { top: 64, right: 0, bottom: 0, left: 0 };
const CARD = { width: 240, height: 90 };

/** The card's box for a bottom-centre point. */
const box = (p: { x: number; y: number }) => ({
  left: p.x - CARD.width / 2,
  right: p.x + CARD.width / 2,
  top: p.y - CARD.height,
  bottom: p.y,
});

describe("clampCard", () => {
  it("leaves a card that fits where it is", () => {
    expect(clampCard({ x: 400, y: 300 }, CARD, VIEW, INSETS, 340)).toEqual({ x: 400, y: 300 });
  });

  it("puts a card that would leave the top (or sit under the top bar) below its body", () => {
    const at = box(clampCard({ x: 400, y: 100 }, CARD, VIEW, INSETS, 140));
    expect(at.top).toBeGreaterThanOrEqual(140);
    expect(at.top).toBeGreaterThanOrEqual(64);
  });

  it("slides a card in from either side, and off the panel on the right", () => {
    expect(box(clampCard({ x: 5, y: 300 }, CARD, VIEW, INSETS, 340)).left).toBeGreaterThanOrEqual(
      0,
    );
    expect(box(clampCard({ x: 815, y: 300 }, CARD, VIEW, INSETS, 340)).right).toBeLessThanOrEqual(
      820,
    );
    const panel = { ...INSETS, right: 436 };
    expect(box(clampCard({ x: 380, y: 300 }, CARD, VIEW, panel, 340)).right).toBeLessThanOrEqual(
      820 - 436,
    );
  });

  it("stays inside the window at the bottom too", () => {
    expect(box(clampCard({ x: 400, y: 120 }, CARD, VIEW, INSETS, 540)).bottom).toBeLessThanOrEqual(
      560,
    );
  });
});

describe("names' sizes", () => {
  it("counts an emoji as one character and CJK as wide", () => {
    expect(textWidth("🚀", 13)).toBeLessThan(textWidth("ab", 13) * 2);
    expect(textWidth("👨‍👩‍👧‍👦", 13)).toBeLessThan(6 * 13);
    // A CJK character is about a whole em, not 0.56 of one.
    expect(textWidth("東京", 13)).toBeCloseTo(26, 5);
  });

  it("never sizes a name past its cut, so a 60-character CJK name fits the smallest window", () => {
    const name = "東京の旅行計画と食べ物のリスト".repeat(4);
    const size = bodyLabelSize("planet", name, "  3  +3");
    expect(size.width).toBeLessThan(NAME_MAX + 80);
    const placed = placeLabels(
      [{ id: "p", kind: "planet", priority: 2, x: 100, y: 100, ...size }],
      VIEW,
    );
    expect(placed.has("p")).toBe(true);
  });
});
