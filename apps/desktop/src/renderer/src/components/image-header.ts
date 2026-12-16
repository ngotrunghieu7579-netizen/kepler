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
