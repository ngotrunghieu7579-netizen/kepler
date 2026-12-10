// The planet surfaces (space spec §6.4): grey WebP maps under textures/ (2048×1024 and 1024×512),
// made by `pnpm textures`. Every URL is resolved against the page, so the same paths work from the
// dev server and from the built app's file:// page; the CSP's 'self' covers both.
import {
  NoColorSpace,
  RepeatWrapping,
  type Texture,
  TextureLoader,
  type WebGLRenderer,
} from "three";

export interface TextureManifest {
  surfaces: { name: string; source: string; licence: string }[];
  moonDetail: string;
  greyRange: { surfaces: [number, number]; moonDetail: [number, number] };
}

/** A path of the app's own files as a URL, beside the page. */
export const assetUrl = (path: string): string => new URL(path, document.baseURI).href;

/** The file of a surface at a tier's texture size. */
export const textureFile = (name: string, size: 2048 | 1024): string =>
  `textures/${name}-${size === 2048 ? "2k" : "1k"}.webp`;

let manifest: Promise<TextureManifest> | null = null;

/** The texture list, read once per launch. A failed read is tried again next time. */
export function loadManifest(): Promise<TextureManifest> {
  manifest ??= fetch(assetUrl("textures/manifest.json"))
    .then((response) => {
      if (!response.ok) throw new Error(`textures/manifest.json: ${response.status}`);
      return response.json() as Promise<TextureManifest>;
    })
    .catch((error: unknown) => {
      manifest = null;
      throw error;
    });
  return manifest;
}

/** The app's one texture loader. */
const loader = new TextureLoader();

/** Sharper maps at the planets' grazing edges; more costs fill rate for nothing visible. */
const MAX_ANISOTROPY = 8;

/**
 * One canvas's surface maps, each loaded once per (name, size) and shared by every planet on it.
 *
 * A planet holds the map it shows (`acquire`) and lets go of it when it shows another or goes
 * (`release`); a map nobody holds any more is disposed, so after a tier change the old size's maps
 * leave the GPU once every planet has its new one. `dispose` frees everything. It doesn't latch:
 * React's StrictMode runs effects' cleanups once and mounts again on the same cache, and later
 * gets load afresh. A map that arrives for a request made before a dispose is disposed at once.
 */
export class SurfaceCache {
  readonly #anisotropy: number;
  readonly #entries = new Map<string, Promise<Texture>>();
  /** Every map loaded and not yet disposed, with its file and how many planets hold it. */
  readonly #loaded = new Map<Texture, { file: string; users: number }>();
  /** Bumped by every dispose: a load from an earlier generation is stale. */
  #generation = 0;

  constructor(gl: WebGLRenderer) {
    this.#anisotropy = Math.min(MAX_ANISOTROPY, gl.capabilities.getMaxAnisotropy());
  }

  get(name: string, size: 2048 | 1024): Promise<Texture> {
    const file = textureFile(name, size);
    const existing = this.#entries.get(file);
    if (existing) return existing;
    const generation = this.#generation;
    const entry = loader.loadAsync(assetUrl(file)).then((texture) => {
      // The grey is data that indexes the ramp, never sRGB colour.
      texture.colorSpace = NoColorSpace;
      // Turning a planet's map shifts it around the sphere, so it wraps across the seam.
      texture.wrapS = RepeatWrapping;
      texture.anisotropy = this.#anisotropy;
      if (generation !== this.#generation) {
        texture.dispose();
        throw new Error("The space was cleared before the surface arrived.");
      }
      this.#loaded.set(texture, { file, users: 0 });
      return texture;
    });
    // A failed load can be asked for again (unless a newer request already took its place).
    entry.catch(() => {
      if (this.#entries.get(file) === entry) this.#entries.delete(file);
    });
    this.#entries.set(file, entry);
    return entry;
  }

  /** A planet shows this map now. */
  acquire(texture: Texture): void {
    const held = this.#loaded.get(texture);
    if (held) held.users++;
  }

  /** A planet no longer shows this map. The last one to let go disposes it. */
  release(texture: Texture): void {
    const held = this.#loaded.get(texture);
    if (!held) return;
    held.users--;
    if (held.users > 0) return;
    this.#loaded.delete(texture);
    this.#entries.delete(held.file);
    texture.dispose();
  }

  dispose(): void {
    this.#generation++;
    for (const texture of this.#loaded.keys()) texture.dispose();
    this.#loaded.clear();
    this.#entries.clear();
  }
}
