// Name comparison the way Windows does it: Unicode-aware case folding, NFC composed.
// SQLite's lower() and collate nocase fold ASCII only, so these comparisons happen in JS.

/** The key two names share when they are the same name on Windows. */
export const foldName = (s: string): string => s.normalize("NFC").toLowerCase();
