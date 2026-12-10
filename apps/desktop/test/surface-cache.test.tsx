import { cleanup } from "@testing-library/react";
import { Texture, TextureLoader, type WebGLRenderer } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The surface cache (the moons' detail map): loaded once per (name, size), shared, freed when
// nothing shows it any more. jsdom has no WebGL: loads are stubbed; what is checked is which maps
// are made and which are freed. (The planets are procedural since 2026-12-07: no maps.)

import { SurfaceCache } from "../src/renderer/src/space/textures";

/** Every map the stubbed loader made, by URL, and whether it was disposed. */
let made: { url: string; texture: Texture; disposed: boolean }[] = [];

beforeEach(() => {
  made = [];
  vi.spyOn(TextureLoader.prototype, "loadAsync").mockImplementation(async (url: string) => {
    const texture = new Texture<HTMLImageElement>();
    const record = { url, texture, disposed: false };
    texture.addEventListener("dispose", () => {
      record.disposed = true;
    });
    made.push(record);
    return texture;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        surfaces: [
          { name: "basalt-plains", source: "x", licence: "y" },
          { name: "dust-basins", source: "x", licence: "y" },
        ],
        moonDetail: "moon-detail",
        greyRange: { surfaces: [40, 216], moonDetail: [56, 200] },
      }),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const live = (texture: Texture) => made.find((m) => m.texture === texture)?.disposed === false;

describe("SurfaceCache", () => {
  const gl = { capabilities: { getMaxAnisotropy: () => 4 } } as unknown as WebGLRenderer;

  it("loads a map once per name and size, and shares it", async () => {
    const cache = new SurfaceCache(gl);
    const [a, b] = await Promise.all([cache.get("x", 2048), cache.get("x", 2048)]);
    expect(a).toBe(b);
    expect(made).toHaveLength(1);
    expect(a.anisotropy).toBe(4);
  });

  it("disposes a map when the last planet that held it lets go", async () => {
    const cache = new SurfaceCache(gl);
    const map = await cache.get("x", 2048);
    cache.acquire(map);
    cache.acquire(map);
    cache.release(map);
    expect(live(map)).toBe(true);
    cache.release(map);
    expect(live(map)).toBe(false);
    // Asked for again, it loads afresh.
    expect(await cache.get("x", 2048)).not.toBe(map);
  });

  it("works again after a dispose; a load from before it is thrown away", async () => {
    const cache = new SurfaceCache(gl);
    const early = cache.get("x", 2048);
    cache.dispose();
    await expect(early).rejects.toThrow();
    expect(made[0]?.disposed).toBe(true);
    const later = await cache.get("x", 2048);
    expect(live(later)).toBe(true);
  });
});
