import { describe, expect, it } from "vitest";
import { imageSize, isAnimated } from "../src/renderer/src/components/image-header";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

// A 2x1 GIF89a with a two-colour global table.
const SCREEN = [2, 0, 1, 0, 0x80, 0, 0];
const COLOURS = [0, 0, 0, 255, 255, 255];
const IMAGE = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0];
const CONTROL = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
const LOOP = [0x21, 0xff, 11, ..."NETSCAPE2.0"].map((c) =>
  typeof c === "string" ? c.charCodeAt(0) : c,
);
const gif = (...blocks: number[][]) => bytes("GIF89a", SCREEN, COLOURS, ...blocks, [0x3b]);

const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const chunk = (name: string, data: number[]) =>
  bytes(name, le32(data.length), data, data.length & 1 ? [0] : []);
const webp = (...chunks: Uint8Array[]) => {
  const body = chunks.flatMap((c) => [...c]);
  return bytes("RIFF", le32(4 + body.length), "WEBP", body);
};
const VP8X = (flags: number) => chunk("VP8X", [flags, 0, 0, 0, 9, 0, 0, 9, 0, 0]);

describe("isAnimated", () => {
  it("a still GIF, with or without a graphic control block, is still", () => {
    expect(isAnimated(gif(IMAGE), "image/gif")).toBe(false);
    expect(isAnimated(gif(CONTROL, IMAGE), "image/gif")).toBe(false);
    expect(imageSize(gif(IMAGE), "image/gif")).toEqual([2, 1]);
  });

  it("a GIF with a looping extension, or a second image, moves", () => {
    expect(isAnimated(gif([...LOOP, 3, 1, 0, 0, 0], CONTROL, IMAGE), "image/gif")).toBe(true);
    expect(isAnimated(gif([0x21, 0xff, 11, ...bytes("ANIMEXTS1.0"), 0], IMAGE), "image/gif")).toBe(
      true,
    );
    expect(isAnimated(gif(CONTROL, IMAGE, CONTROL, IMAGE), "image/gif")).toBe(true);
  });

  it("image data that happens to hold the extension's bytes doesn't count", () => {
    const data = [...bytes("NETSCAPE2.0"), 0x2c, 0x21];
    const image = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, data.length, ...data, 0];
    expect(isAnimated(gif(image), "image/gif")).toBe(false);
  });

  it("a GIF it cannot walk counts as moving, so it is never played", () => {
    expect(isAnimated(gif([0x99]), "image/gif")).toBe(true);
    expect(isAnimated(bytes("GIF89a"), "image/gif")).toBe(true);
    expect(isAnimated(bytes("not a gif"), "image/gif")).toBe(true);
  });

  it("a WebP moves with the VP8X animation flag or an ANIM chunk, and not otherwise", () => {
    expect(isAnimated(webp(VP8X(0x02), chunk("ANIM", [0, 0, 0, 0, 0, 0])), "image/webp")).toBe(
      true,
    );
    expect(isAnimated(webp(VP8X(0x02)), "image/webp")).toBe(true);
    expect(isAnimated(webp(VP8X(0), chunk("ANIM", [0, 0, 0, 0, 0, 0])), "image/webp")).toBe(true);
    expect(isAnimated(webp(VP8X(0x10), chunk("VP8L", [47, 0, 0, 0, 0])), "image/webp")).toBe(false);
    expect(isAnimated(webp(chunk("VP8L", [47, 0, 0, 0, 0])), "image/webp")).toBe(false);
  });

  it("other pictures are still", () => {
    expect(isAnimated(bytes("\x89PNG\r\n\x1a\n"), "image/png")).toBe(false);
    expect(isAnimated(bytes("\xff\xd8\xff"), "image/jpeg")).toBe(false);
  });
});
