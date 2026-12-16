// A picture's header, read before Chromium decodes it: a small file can still decode into a huge
// surface, and a file can claim a type it isn't. The handoff previews and a memory's references
// share these checks, so a fix here reaches both.

/** Whether the bytes at `offset` are `text`, one byte per character. */
export function signature(bytes: Uint8Array, offset: number, text: string): boolean {
  return [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
}

/**
 * Width and height from the header of a PNG, GIF, WebP or JPEG, or null when the header is not the
 * type `mime` says. A header cut short throws a RangeError (it reads past the end).
 */
export function imageSize(bytes: Uint8Array, mime: string): [number, number] | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (
    mime === "image/png" &&
    signature(bytes, 0, "\x89PNG\r\n\x1a\n") &&
    signature(bytes, 12, "IHDR")
  )
    return [v.getUint32(16), v.getUint32(20)];
  if (mime === "image/gif" && (signature(bytes, 0, "GIF87a") || signature(bytes, 0, "GIF89a")))
    return [v.getUint16(6, true), v.getUint16(8, true)];
  if (mime === "image/webp" && signature(bytes, 0, "RIFF") && signature(bytes, 8, "WEBP")) {
    if (signature(bytes, 12, "VP8X"))
      return [1 + (v.getUint32(24, true) & 0xffffff), 1 + (v.getUint32(27, true) & 0xffffff)];
    if (signature(bytes, 12, "VP8L") && bytes[20] === 47) {
      const bits = v.getUint32(21, true);
      return [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    if (signature(bytes, 12, "VP8 ") && signature(bytes, 23, "\x9d\x01\x2a"))
      return [v.getUint16(26, true) & 16383, v.getUint16(28, true) & 16383];
  }
  if (mime === "image/jpeg" && signature(bytes, 0, "\xff\xd8")) {
    let i = 2;
    while (bytes[i] === 255) {
      while (bytes[i] === 255) i++;
      const marker = v.getUint8(i++);
      if ([192, 193, 194].includes(marker)) return [v.getUint16(i + 5), v.getUint16(i + 3)];
      const length = v.getUint16(i);
      if (length < 2 || marker === 218 || marker === 217) break;
      i += length;
    }
  }
  return null;
}

/**
 * Whether a GIF or WebP moves: a GIF with a looping application extension (NETSCAPE2.0 or
 * ANIMEXTS1.0) or more than one image, a WebP whose VP8X header sets the animation flag or that
 * has an ANIM or ANMF chunk. A preview never plays one, so a header this cannot walk counts as
 * moving. Any other type is still.
 */
export function isAnimated(bytes: Uint8Array, mime: string): boolean {
  if (mime === "image/gif") return gifMoves(bytes);
  if (mime === "image/webp") return webpMoves(bytes);
  return false;
}

function gifMoves(b: Uint8Array): boolean {
  if (b.length < 13 || (!signature(b, 0, "GIF87a") && !signature(b, 0, "GIF89a"))) return true;
  const table = (packed: number) => (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  /** Past a run of data sub-blocks; -1 when they run off the end. */
  const skipBlocks = (at: number) => {
    let i = at;
    while (i < b.length) {
      const n = b[i] as number;
      i += 1;
      if (n === 0) return i;
      i += n;
    }
    return -1;
  };
  let i = 13 + table(b[10] ?? 0);
  let images = 0;
  while (i < b.length) {
    const introducer = b[i];
    if (introducer === 0x3b) return false; // the trailer
    if (introducer === 0x21) {
      const label = b[i + 1];
      if (
        label === 0xff &&
        b[i + 2] === 11 &&
        (signature(b, i + 3, "NETSCAPE2.0") || signature(b, i + 3, "ANIMEXTS1.0"))
      )
        return true;
      i = skipBlocks(i + 2);
    } else if (introducer === 0x2c) {
      images++;
      if (images > 1) return true;
      i = skipBlocks(i + 10 + table(b[i + 9] ?? 0) + 1);
    } else return true;
    if (i < 0) return images === 0;
  }
  // Out of bytes with no trailer: still once an image has been read whole.
  return images === 0;
}

function webpMoves(b: Uint8Array): boolean {
  if (!signature(b, 0, "RIFF") || !signature(b, 8, "WEBP")) return true;
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  let i = 12;
  while (i + 8 <= b.length) {
    if (signature(b, i, "VP8X") && ((b[i + 8] ?? 0) & 0x02) !== 0) return true;
    if (signature(b, i, "ANIM") || signature(b, i, "ANMF")) return true;
    const size = v.getUint32(i + 4, true);
    i += 8 + size + (size & 1);
  }
  return false;
}
