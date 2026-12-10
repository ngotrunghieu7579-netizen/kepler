// A fixed angle from an id: where a planet sits on its orbit, the same every time.

/** FNV-1a, 32-bit, over the id's UTF-8 bytes. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The id's FNV-1a hash mapped onto `[0, 2π)`. */
export function angleFromId(id: string): number {
  return (fnv1a32(id) / 4294967296) * 2 * Math.PI;
}
