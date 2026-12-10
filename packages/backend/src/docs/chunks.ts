// Splits Markdown into searchable chunks, and finds a document's title. No zod, no ops.
import { basename } from "node:path";

/** The first "# " heading, or else the file name without .md. */
export function docTitle(content: string, path: string): string {
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
  return heading || basename(path).replace(/\.md$/i, "");
}

export interface Chunk {
  heading: string;
  text: string;
}

const MAX_CHUNK = 1_500;

/** Splits a section's text at blank lines into pieces of about MAX_CHUNK characters or less. */
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK) return [text];
  const pieces: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (current && current.length + paragraph.length + 2 > MAX_CHUNK) {
      pieces.push(current);
      current = paragraph;
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/** One chunk per ATX heading section; long sections are split again; empty ones are dropped. */
export function chunkMarkdown(content: string): Chunk[] {
  const sections: { heading: string; lines: string[] }[] = [{ heading: "", lines: [] }];
  let fence = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) sections.push({ heading: h[1] ?? "", lines: [] });
    else sections[sections.length - 1]?.lines.push(line);
  }
  const chunks: Chunk[] = [];
  for (const s of sections) {
    const text = s.lines.join("\n").trim();
    if (!text) continue;
    for (const piece of splitLong(text)) chunks.push({ heading: s.heading, text: piece });
  }
  return chunks;
}
