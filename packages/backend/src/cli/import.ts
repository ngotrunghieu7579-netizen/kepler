// `kepler import [--yes]`: copies every existing Claude Code transcript into Kepler, then offers to
// summarize the sessions from the last 30 days, slowly, in the background. Older sessions are
// summarized the first time they are opened.
import { PROVIDER_NAME } from "../ai/types.js";
import { readConfig } from "../config.js";
import { confirm } from "../connect/prompt.js";
import { openStore } from "../db/open.js";
import { startDetachedWorker } from "../hook/session-end.js";
import {
  backlogCandidates,
  copyTranscripts,
  markAutoSummarizeSince,
  queueBacklog,
  WINDOW_DAYS,
} from "../import/backlog.js";

export interface ImportDeps {
  dataDir?: string;
  /** Where Claude Code keeps its transcripts. Default: `<claude home>/projects`. */
  projectsDir?: string;
  now?: Date;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Reads one answer. Default: a line from stdin. */
  ask?: (question: string) => Promise<string>;
  /** Whether a person can answer. Default: stdin is a terminal. */
  interactive?: boolean;
  /** Starts the detached worker. Tests replace it. */
  startWorker?: (keplerScript: string) => unknown;
  /** The kepler.js the worker runs. Default: this script. */
  keplerScript?: string;
}

export const IMPORT_USAGE = "Usage: kepler import [--yes]\n";

/** "haiku" is shown as "Claude Haiku"; any other configured value is shown as given. */
function modelLabel(model: string): string {
  return /^(haiku|sonnet|opus)$/i.test(model)
    ? `Claude ${model.charAt(0).toUpperCase()}${model.slice(1).toLowerCase()}`
    : model;
}

export async function runImportCommand(argv: string[], deps: ImportDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => process.stdout.write(t));
  const err = deps.err ?? ((t: string) => process.stderr.write(t));
  let yes = false;
  for (const arg of argv) {
    if (arg === "--yes" || arg === "-y") yes = true;
    else {
      err(`Unknown argument "${arg}".\n${IMPORT_USAGE}`);
      return 1;
    }
  }
  const now = deps.now ?? new Date();
  const keplerScript = deps.keplerScript ?? (process.argv[1] as string);
  const store = openStore(deps.dataDir ? { dataDir: deps.dataDir } : {});
  try {
    // 1. From now on, new sessions are summarized on their own; this import handles the older ones.
    const since = markAutoSummarizeSince(store, now);

    // 2. Copy every transcript (a capture costs nothing) with the capture jobs alone.
    const { copied, waiting } = await copyTranscripts(store, {
      now,
      ...(deps.projectsDir ? { projectsDir: deps.projectsDir } : {}),
    });
    out(`Copied ${copied} ${copied === 1 ? "transcript" : "transcripts"}.\n`);
    if (waiting > 0) {
      out(
        `${waiting} ${waiting === 1 ? "transcript is" : "transcripts are"} still waiting to be copied ` +
          "(another Memento worker is busy, or a file could not be read). Run kepler import again later.\n",
      );
    }

    // 3. What would a summary cover?
    const ids = backlogCandidates(store, now, since);
    if (ids.length === 0) {
      out(
        "Nothing to summarize: no finished session from the last 30 days is waiting for a summary. " +
          "Older sessions are summarized when they are first opened.\n",
      );
      return 0;
    }

    // 4. Ask.
    const { ai, summarizer } = readConfig(store.dataDir);
    const account =
      ai.provider === "claude-code"
        ? "your Claude subscription"
        : `your ${PROVIDER_NAME[ai.provider]} API key`;
    const gapMin = Math.max(1, Math.round(summarizer.backlogGapSeconds / 60));
    const n = ids.length;
    const question =
      `Summarize the ${n} ${n === 1 ? "session" : "sessions"} from the last ${WINDOW_DAYS} days with ${modelLabel(ai.model)} ` +
      `on ${account}, one at a time in the background (about ${gapMin} min apart)?`;
    const interactive = deps.interactive ?? Boolean(process.stdin.isTTY);
    const agreed = await confirm(question, {
      yes,
      interactive,
      ...(deps.ask ? { ask: deps.ask } : {}),
    });
    if (!agreed) {
      out(
        interactive
          ? "Nothing queued. Run kepler import again when you want them summarized.\n"
          : "Nothing queued. Run kepler import --yes to summarize them without being asked.\n",
      );
      return 0;
    }

    // 5. Queue them as backlog and start the worker.
    queueBacklog(store, ids);
    try {
      (deps.startWorker ?? startDetachedWorker)(keplerScript);
    } catch {
      out(`Queued ${n}; the worker will start with the next Claude session.\n`);
      return 0;
    }
    out(
      `Queued ${n} ${n === 1 ? "summary" : "summaries"}. They run in the background, about ${gapMin} min apart.\n`,
    );
    return 0;
  } finally {
    store.close();
  }
}
