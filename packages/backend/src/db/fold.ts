// Name comparison the way Windows does it: Unicode-aware case folding, NFC composed.
// SQLite's lower() and collate nocase fold ASCII only, so these comparisons happen in JS.

/** The key two names share when they are the same name on Windows. Document paths use it too. */
export const foldName = (s: string): string => s.normalize("NFC").toLowerCase();

/** One line: every run of whitespace, newlines included, becomes one space. Titles and names. */
export const oneLine = (s: string): string => s.replace(/\s+/gu, " ").trim();

/** The key two project names share: foldName, with inner spaces collapsed ("Foo   Bar" is "Foo Bar"). */
export const foldProjectName = (s: string): string => foldName(oneLine(s));

/** The longest snippet a list shows, in characters. */
const SNIPPET_MAX = 160;

/** The body's first non-empty line, cut to SNIPPET_MAX characters with an ellipsis. */
export function snippetOf(head: string): string {
  const line = head.trimStart().split(/\r?\n/, 1)[0]?.trimEnd() ?? "";
  return line.length > SNIPPET_MAX ? `${line.slice(0, SNIPPET_MAX - 1)}…` : line;
}
