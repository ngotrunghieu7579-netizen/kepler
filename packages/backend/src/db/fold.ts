// Name comparison the way Windows does it: Unicode-aware case folding, NFC composed.
// SQLite's lower() and collate nocase fold ASCII only, so these comparisons happen in JS.

/** The key two names share when they are the same name on Windows. Document paths use it too. */
export const foldName = (s: string): string => s.normalize("NFC").toLowerCase();

/** One line: every run of whitespace, newlines included, becomes one space. Titles and names. */
export const oneLine = (s: string): string => s.replace(/\s+/gu, " ").trim();

/** The key two project names share: foldName, with inner spaces collapsed ("Foo   Bar" is "Foo Bar"). */
export const foldProjectName = (s: string): string => foldName(oneLine(s));
