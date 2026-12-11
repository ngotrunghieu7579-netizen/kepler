// Document paths: validation and the project's folder on disk. No zod, no ops.
import { join } from "node:path";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import type { Project } from "../types.js";

const MAX_LENGTH = 150;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused on purpose
const BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;
/** Windows device names, the superscript-digit ports and the console's two included. */
export const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/i;
/** Bidirectional controls: they make a name read differently from what it is ("x‮gnp.md"). */
const BIDI = /[؜‎‏‪-‮⁦-⁩]/;

function invalid(input: string, why: string): KeplerError {
  return new KeplerError("invalid", `Bad document path "${input}": ${why}.`);
}

/**
 * Turns a path from Claude or the user into the stored form: relative, '/'-separated, safe on
 * Windows. A file must end in .md; a folder (`{ folder: true }`) must not.
 */
export function docRelPath(input: string, options: { folder?: boolean } = {}): string {
  const path = input.normalize("NFC").replace(/\\/g, "/");
  if (path.length === 0) throw invalid(input, "it is empty");
  if (path.length > MAX_LENGTH) throw invalid(input, `it is longer than ${MAX_LENGTH} characters`);
  if (BAD_CHARS.test(path))
    throw invalid(input, 'it uses one of the characters < > : " | ? * or a control character');
  if (BIDI.test(path)) throw invalid(input, "it uses a character that reverses the text direction");
  const segments = path.split("/");
  for (const s of segments) {
    if (s === "") throw invalid(input, "it must be relative, with no empty parts");
    if (s === "." || s === "..") throw invalid(input, 'it must not contain "." or ".."');
    if (/[. ]$/.test(s)) throw invalid(input, `"${s}" must not end in a dot or a space`);
    if (/^\s/.test(s)) throw invalid(input, `"${s}" must not start with a space`);
    if (RESERVED.test((s.split(".")[0] ?? "").trim()))
      throw invalid(input, `"${s}" is a reserved name`);
    if (s.toLowerCase() === ".recycle") throw invalid(input, '".recycle" is reserved');
  }
  const isMd = /\.md$/i.test(path);
  if (options.folder) {
    if (isMd) throw invalid(input, "a folder must not end in .md");
  } else {
    if (!isMd) throw invalid(input, "a document must end in .md");
    if (/^\.md$/i.test(segments[segments.length - 1] ?? "")) {
      throw invalid(input, "the file needs a name before .md");
    }
  }
  return path;
}

/** The folder that holds a project's documents. */
export function projectDir(store: Pick<Store, "dataDir">, project: Pick<Project, "slug">): string {
  return join(store.dataDir, "projects", project.slug);
}
