import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { DocIcon } from "../components/icons";
import { rpc } from "../host";
import styles from "./Connections.module.css";

/** The host hands a stored file over in parts of at most this many bytes. */
const PART = 1024 * 1024;
/** A picture is shown inline up to this size; anything bigger is a card. */
export const INLINE_LIMIT = 4 * PART;
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** A small file can still decode into a huge surface: anything with more pixels is a card. */
const PIXEL_LIMIT = 16_000_000;

interface Preview {
  mime: string;
  size: number;
  /** The whole picture, when it is shown inline. */
  image: Uint8Array<ArrayBuffer> | null;
}

const NAMED: Record<string, string> = {
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
  "image/gif": "GIF image",
  "image/webp": "WebP image",
  "image/svg+xml": "SVG image",
  "application/pdf": "PDF document",
  "application/json": "JSON file",
  "application/zip": "ZIP archive",
  "text/plain": "Text file",
  "text/markdown": "Markdown file",
  "text/csv": "CSV file",
  "video/mp4": "MP4 video",
  "video/webm": "WebM video",
  "video/quicktime": "QuickTime video",
  "audio/mpeg": "MP3 audio",
  "audio/wav": "WAV audio",
};
const BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  json: "application/json",
  zip: "application/zip",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};
const TOP: Record<string, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  text: "Text file",
};

const extension = (filename: string) => {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
};

/** What kind of file it is, in words: "PNG image", "MP4 video", "ZIP file", "File". */
export function typeInWords(filename: string, mime?: string): string {
  const stored = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = extension(filename);
  const named = NAMED[stored] ?? NAMED[BY_EXTENSION[ext] ?? ""];
  if (named) return named;
  const top = TOP[stored.split("/")[0] ?? ""];
  if (top) return top;
  return ext ? `${ext.toUpperCase()} file` : "File";
}

/** Bytes under 1 KB, then KB, MB or GB with one decimal, as the back end words a recorded size. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  const r = Math.round(n * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)} ${units[u]}`;
}

function matches(bytes: Uint8Array, offset: number, text: string): boolean {
  return [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
}

/**
 * Width times height from the file's header, before Chromium decodes it; null when the header is
 * not the type the file says it is. The same checks as the handoff previews.
 */
export function pixelsOf(bytes: Uint8Array, mime: string): number | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  try {
    if (
      mime === "image/png" &&
      matches(bytes, 0, "\x89PNG\r\n\x1a\n") &&
      matches(bytes, 12, "IHDR")
    )
      return v.getUint32(16) * v.getUint32(20);
    if (mime === "image/gif" && (matches(bytes, 0, "GIF87a") || matches(bytes, 0, "GIF89a")))
      return v.getUint16(6, true) * v.getUint16(8, true);
    if (mime === "image/webp" && matches(bytes, 0, "RIFF") && matches(bytes, 8, "WEBP")) {
      if (matches(bytes, 12, "VP8X"))
        return (1 + (v.getUint32(24, true) & 0xffffff)) * (1 + (v.getUint32(27, true) & 0xffffff));
      if (matches(bytes, 12, "VP8L") && bytes[20] === 47) {
        const bits = v.getUint32(21, true);
        return (1 + (bits & 16383)) * (1 + ((bits >>> 14) & 16383));
      }
      if (matches(bytes, 12, "VP8 ") && matches(bytes, 23, "\x9d\x01\x2a"))
        return (v.getUint16(26, true) & 16383) * (v.getUint16(28, true) & 16383);
    }
    if (mime === "image/jpeg" && matches(bytes, 0, "\xff\xd8")) {
      let i = 2;
      while (bytes[i] === 255) {
        while (bytes[i] === 255) i++;
        const marker = v.getUint8(i++);
        if ([192, 193, 194].includes(marker)) return v.getUint16(i + 5) * v.getUint16(i + 3);
        const length = v.getUint16(i);
        if (length < 2 || marker === 218 || marker === 217) break;
        i += length;
      }
    }
  } catch {
    // A header cut short reads past the end: not a picture this can show.
  }
  return null;
}

/**
 * What the host has stored for this reference. A one-byte read gives the type and size; only a
 * picture small enough to show inline is then read whole, in parts. A file Kepler doesn't store (a
 * linked local file, or one removed since) is null: a card from its name alone.
 */
async function loadPreview(memoryId: string, attachmentId: string): Promise<Preview | null> {
  let head: { mime: string; size: number } | null;
  try {
    head = await rpc.call("memoryAttachmentPart", { memoryId, attachmentId, length: 1 });
  } catch {
    return null;
  }
  if (!head) return null;
  const mime = head.mime.split(";")[0]?.trim().toLowerCase() ?? "";
  const { size } = head;
  if (!INLINE_TYPES.has(mime) || size === 0 || size > INLINE_LIMIT)
    return { mime, size, image: null };
  const image = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const part = await rpc.call("memoryAttachmentPart", {
      memoryId,
      attachmentId,
      offset: at,
      length: Math.min(PART, size - at),
    });
    const text = atob(part.data);
    if (text.length === 0) break;
    for (let i = 0; i < text.length && at + i < size; i++) image[at + i] = text.charCodeAt(i);
    at += text.length;
  }
  if (at < size) return { mime, size, image: null };
  const pixels = pixelsOf(image, mime);
  return { mime, size, image: pixels !== null && pixels <= PIXEL_LIMIT ? image : null };
}

/** A file in words: its name, then its type and size. */
function FileCard({ filename, preview }: { filename: string; preview: Preview | null }) {
  const words = typeInWords(filename, preview?.mime);
  return (
    <div className={styles.card}>
      <DocIcon />
      <span className={styles.cardText}>
        <span className={styles.cardName} title={filename}>
          {filename}
        </span>
        <span className={styles.cardMeta}>
          {preview ? `${words}, ${formatSize(preview.size)}` : words}
        </span>
      </span>
    </div>
  );
}

/**
 * A file the memory cites. A stored picture (PNG, JPEG, GIF or WebP, at most 4 MiB) shows inline,
 * as wide as its column; every other file, a video included, is a card: only its first byte is
 * read, for its type and size.
 */
export function ReferencePreview({
  memoryId,
  attachmentId,
  filename,
}: {
  memoryId: string;
  attachmentId: string;
  filename: string;
}) {
  const query = useQuery({
    queryKey: ["memoryAttachmentPreview", memoryId, attachmentId],
    queryFn: () => loadPreview(memoryId, attachmentId),
  });
  const preview = query.data ?? null;
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const image = preview?.image;
    if (!image) return;
    const made = URL.createObjectURL(new Blob([image], { type: preview.mime }));
    setUrl(made);
    setBroken(false);
    return () => {
      URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [preview]);

  if (url && !broken)
    return (
      <img
        className={styles.image}
        src={url}
        alt={filename}
        decoding="async"
        onError={() => setBroken(true)}
      />
    );
  return <FileCard filename={filename} preview={preview} />;
}
