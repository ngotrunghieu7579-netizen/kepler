// Every sentence the Settings pages say, in one place. Plain, sentence case, no file names, paths,
// commands or settings-file keys: where something lives is a button ("Open data folder"), not text.
// Failures come from the back end as sentences of their own and are shown as they are.
import { ACTION_LABELS } from "../../data/connect-copy";
import { platformWords } from "../../data/platform";

// The text diet (2026-12-14): a row says its name; a line under it only for a value, a consequence or
// why a control is off. Longer explanation is a tooltip (`hint`), never a paragraph on the page.
const W = platformWords();

export const SUMMARIES_COPY = {
  /** The model's tooltip: how the two differ. Not a line on the page. */
  modelHint: "Haiku is quick and light on your usage. Sonnet writes fuller summaries.",
  /** A model chosen by hand outside the app, shown as it is. */
  setByHand: "set by hand",
  /** As the back end does (B-M2): it tries again by itself after a wait; Retry starts them now. */
  waiting: (sessions: string) => `${sessions} waiting. Sign in to Claude Code, then retry.`,
  waitingHint: "Memento also tries again by itself within a few hours. Retry starts them now.",
  locateTitle: "Claude Code location",
  locateButton: ACTION_LABELS.locate_claude,
};

export const BACKGROUND_COPY = {
  /** Each count's tooltip; the row is its name and the number. */
  counts: [
    { key: "waiting", title: "Waiting", hint: "Jobs lined up to run." },
    { key: "running", title: "Running", hint: "Jobs being worked on now." },
    { key: "failed", title: "Failed", hint: "Jobs that stopped with a problem." },
    {
      key: "waitingForClaude",
      title: "Waiting for Claude",
      hint: "Summaries held until Claude is ready.",
    },
  ] as const,
  whyFailed: "Why they failed",
  retryTitle: "Failed jobs",
  retryHint: "Also wakes summaries that are waiting for Claude.",
  runningHint: "Written one at a time, in the background.",
  pausedHelp: "Paused. Copying and indexing go on.",
};

export const SEARCH_MODEL_COPY = {
  title: "Search by meaning",
  checking: "Checking the model…",
  state: {
    ok: "Downloaded",
    missing: "Not downloaded",
    corrupt: "Damaged",
  },
  size: ". About 130 MB",
  starting: "Starting the download…",
  progress: (loaded: number, total: number) => `Downloading ${loaded} of ${total} MB.`,
  canLeave: "You can leave this page.",
  done: "Downloaded.",
  stillRunning:
    "The download is taking a while. It goes on in the background: check back here later.",
};

export const DESKTOP_COPY = {
  title: "Preferences text",
  help: "Paste into Claude Desktop's preferences",
  showText: "Show the text",
  copied: "Copied",
  copyFailed: "Couldn't copy it. Select the text and copy it by hand.",
};

export const IGNORED_COPY = {
  empty: "No ignored folders",
};

export const IMPORT_COPY = {
  backlogTitle: "Older sessions",
  backlog: (count: string) => `${count} without a summary`,
  allDone: "All summarized",
};

export const DATA_FOLDER_COPY = {
  title: "Local storage",
  open: "Open data folder",
};

export const TOPIC_COPY = {
  title: "Let agents name topics",
  hint: "When on, connected agents can create and rename topics. Saving a memory never creates one, and an agent still can't give a subject a second name.",
  off: "Off: agents file memories into your topics or leave them loose.",
};

export const BACKUP_COPY = {
  /** What a backup leaves out: the one thing nobody should count on it for. */
  excludes: "They do not include project documents or transcripts.",
  dailyHint: "Memento creates one backup each day.",
  keepHint: "When a new backup exceeds this limit, Memento removes the oldest one.",
  backedUp: "Backed up.",
  backupStillRunning:
    "This backup may still be running. When it's done, it shows in the list below.",
  none: "No backups yet.",
  restoring: "Restoring. Everything else waits until it's done.",
  restored: "Restored. What you had before is kept as the newest backup.",
  restoredLate: "The restore is done. What you had before is kept as the newest backup.",
  restoreStillRunning:
    "The restore is taking long and may still be running. Check the backups list in a few minutes: when it's done, the backup of what you had before is at the top.",
  restoreAsk:
    "Your memories, projects and sessions go back to how they were then. Memento backs up what you have now first, so you can come back to it.",
  exportTitle: "Export everything",
  exportHint:
    "One Markdown file for each memory, and one file with everything, in a folder you choose.",
  exportStillRunning:
    "The export may still be running. Check the folder you chose in a few minutes.",
};

export const OUTBOUND_COPY = {
  handoffs: {
    title: "Pull request status",
    help: "When you browse Handoffs, Memento checks linked PRs on GitHub using the owner, repository and PR number. Turn this off in Handoff permissions.",
  },
  summaries: {
    title: "Summaries",
    help: "Each session's transcript goes to Claude, on your subscription.",
  },
  model: {
    title: "Search model",
    help: `Downloaded once from Hugging Face. Searching stays on ${W.machine}.`,
  },
  updates: {
    title: "Update checks",
    help: "Asks GitHub for a new version at start and every 4 hours. Nothing from your memory goes with it.",
  },
  usage: {
    title: "Usage count",
    help: "Off unless you turn it on in Updates. Then, once a day, only the app version and the system. No ID.",
  },
  recentTitle: "Recent calls",
  nothing: `Nothing has left ${W.machine} yet`,
};

export const UPDATES_COPY = {
  title: "Updates",
  idle: "Not checked yet",
  usageTitle: "Anonymous usage count",
  usageHelp: "App version and system only, once a day. No ID.",
};

/** The summary models' names as people see them; a model set by hand keeps its own id. */
const MODEL_NAMES: Record<string, string> = { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus" };
export const modelName = (id: string): string => MODEL_NAMES[id] ?? id;

export const ABOUT_COPY = {
  dataTitle: "Data folder",
  openData: "Open data folder",
  logsTitle: "Logs",
  diagnosticsTitle: "Diagnostics",
  diagnosticsHelp: "Includes no memory text",
  copied: "Diagnostics copied.",
};
