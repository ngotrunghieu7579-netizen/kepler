// Watches the projects folder for files changed outside Kepler. No zod, no ops: it only says
// which project's folder changed, and the host re-indexes it.
import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { join } from "node:path";

export interface DocWatchOptions {
  /** A project folder (its slug) changed; `null` when the system didn't say which. */
  onChange: (slug: string | null) => void;
  onError: (error: Error) => void;
  /** Events for one project within this long are reported once. An editor's save is several events. */
  debounceMs?: number;
  /** The first pause before a failed watch starts again; tests shorten it. */
  restartMs?: number;
}

export const DOC_WATCH_DEBOUNCE_MS = 400;
export const DOC_WATCH_RESTART_MS = 1_000;
const DOC_WATCH_RESTART_MAX_MS = 60_000;

/**
 * The project folder a watch event belongs to, or undefined for one to ignore: a name that
 * starts with a dot anywhere in the path (`.recycle`, the temporary file of an atomic write).
 */
export function slugOfEvent(filename: string): string | undefined {
  const parts = filename.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.startsWith("."))) return undefined;
  return parts[0];
}

/**
 * Starts watching `<dataDir>/projects`, creating it if needed. Never throws: a watch that can't
 * start, or fails later, goes to `onError`, and the scans at start and on listing still run.
 * Returns a function that stops it.
 */
export function watchDocs(dataDir: string, options: DocWatchOptions): () => void {
  const { onChange, onError, debounceMs = DOC_WATCH_DEBOUNCE_MS } = options;
  const timers = new Map<string | null, ReturnType<typeof setTimeout>>();
  const schedule = (slug: string | null) => {
    clearTimeout(timers.get(slug));
    timers.set(
      slug,
      setTimeout(() => {
        timers.delete(slug);
        try {
          onChange(slug);
        } catch (error) {
          onError(error as Error);
        }
      }, debounceMs),
    );
  };

  // A watch that fails (the folder deleted or renamed, a network or antivirus hiccup, some wakes)
  // is started again after a pause that doubles up to a minute (G-22). A restart re-indexes every
  // project, since changes made while nothing watched were missed.
  const firstRetry = options.restartMs ?? DOC_WATCH_RESTART_MS;
  let retryMs = firstRetry;
  let watcher: FSWatcher | undefined;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const fail = (error: Error) => {
    onError(error);
    watcher?.close();
    watcher = undefined;
    if (stopped || restart) return;
    restart = setTimeout(() => {
      restart = undefined;
      retryMs = Math.min(retryMs * 2, DOC_WATCH_RESTART_MAX_MS);
      if (start()) schedule(null);
    }, retryMs);
    restart.unref?.();
  };

  const start = (): boolean => {
    if (stopped) return false;
    try {
      const root = join(dataDir, "projects");
      mkdirSync(root, { recursive: true });
      const w = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        retryMs = firstRetry; // it works again: the next failure starts from a short pause
        if (filename === null) return schedule(null);
        const slug = slugOfEvent(String(filename));
        if (slug !== undefined) schedule(slug);
      });
      w.on("error", (error) => {
        if (watcher === w) fail(error);
      });
      watcher = w;
      return true;
    } catch (error) {
      fail(error as Error);
      return false;
    }
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(restart);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
