// Every sentence the Settings pages say, in one place. Plain, sentence case, no file names, paths,
// commands or settings-file keys: where something lives is a button ("Open data folder"), not text.
// Failures come from the back end as sentences of their own and are shown as they are.
import type { AiSettings, NotReady, Provider } from "@kepler/backend/protocol";
import { ACTION_LABELS } from "../../data/connect-copy";
import { currentPlatform, platformWords } from "../../data/platform";

// The text diet (2026-12-14): a row says its name; a line under it only for a value, a consequence or
// why a control is off. Longer explanation is a tooltip (`hint`), never a paragraph on the page.
const W = platformWords();

/** Whose servers each provider sends text to. */
export const COMPANY: Record<Provider, string> = {
  "claude-code": "Anthropic",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

/** The chosen provider and model as a person reads them: "OpenAI (GPT-6 Luna)". */
export function aiName(ai: AiSettings): string {
  const provider = ai.providers.find((p) => p.id === ai.provider);
  const model = provider?.models.find((m) => m.id === ai.model)?.label ?? ai.model;
  return `${provider?.name ?? ai.provider} (${model})`;
}

/** Why the AI can't be used, and what to do about it. `name` is the provider's. */
const PROBLEMS: Record<NotReady, (name: string, until?: string) => string> = {
  not_installed: () => "Claude Code wasn't found. Install it, or set its location under Summaries.",
  signed_out: () => "Claude Code is signed out. Sign in to Claude Code.",
  no_key: (name) => `No key is saved for ${name}. Add one under AI.`,
  key_rejected: (name) => `${name} rejected the key. Replace it under AI.`,
  no_credit: (name) => `The ${name} account has no credit. Add credit.`,
  limited: (_name, until) =>
    until ? `Usage limit reached until ${until}.` : "Usage limit reached. Try again later.",
  offline: () => "No connection. Check the network.",
  daily_limit: () => "Daily limit reached. Raise it, or wait until tomorrow.",
  upkeep_off: () => "Conflict checks and sorting are off for this provider. Turn them on under AI.",
  settings_unreadable: () =>
    "Memento can't read config.json in the data folder, so nothing is sent. Fix the file.",
};
export const aiProblem = (why: NotReady, name: string, until?: string) =>
  PROBLEMS[why](name, until);

/** Who writes a batch of summaries and how it is paid, before it is queued. */
export function summarizeNote(ai: AiSettings | undefined): string {
  if (!ai) return "They are written one at a time in the background with the chosen AI.";
  const paid = ai.provider === "claude-code" ? "on your Claude plan" : "billed to your key";
  return `${aiName(ai)} writes them one at a time in the background, ${paid}.`;
}

export const AI_COPY = {
  intro: "Writes session summaries, checks memories for conflicts, sorts them and checks skills.",
  plan: "Uses your Claude plan. No key needed.",
  price: ([input, output]: readonly [number, number]) =>
    `$${input.toFixed(2)} in, $${output.toFixed(2)} out per million tokens`,
  keySaved: () =>
    `Key saved in ${currentPlatform() === "darwin" ? "the system keychain" : "Windows Credential Manager"}`,
  keyMissing: "Work waits until you add a key.",
  keyPending: (current: string) => `Add a key to switch. ${current} is used until then.`,
  upkeepTitle: "Check for conflicts and sort memories",
  upkeep: (company: string) => `Sends saved memories to ${company}.`,
  upkeepTurnedOff: (company: string) =>
    `Conflict checks and sorting are now off. Turn them on to send saved memories to ${company}.`,
};

export const SUMMARIES_COPY = {
  /** As the back end does (B-M2): it tries again by itself after a wait; Retry starts them now. */
  waiting: (sessions: string, why: string) => `${sessions} waiting. ${why}`,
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
      title: "Waiting for AI",
      hint: "Summaries held until the AI is ready.",
    },
  ] as const,
  whyFailed: "Why they failed",
  retryTitle: "Failed jobs",
  retryHint: "Also wakes summaries that are waiting for the AI.",
  runningHint: "Written one at a time, in the background.",
  pausedHelp: "Paused. Copying and indexing go on.",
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
  title: "Let agents manage topics",
  hint: "Connected agents can create, rename, move, merge and remove knowledge sections. Original memories and their versions are preserved.",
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
    help: (company: string) =>
      `Each session's transcript goes to ${company}, with its title, working folder, project name and the titles of memories already saved from it.`,
  },
  upkeep: {
    title: "Conflict checks and sorting",
    on: (company: string) =>
      `Saved memories, with their project and topic names, go to ${company}.`,
    off: "Off. Saved memories are not sent for checks. Turn it on under AI.",
    unknown: "Saved memories are sent only when you turn this on under AI.",
  },
  skills: {
    title: "Skill checks",
    help: (company: string) =>
      `When Memento isn't sure how to sort a skill, its name and the first 8,000 characters of its file go to ${company}. This is on by default, with a default limit of 30 a day. Pausing summaries under Background work stops it.`,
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

export const ABOUT_COPY = {
  dataTitle: "Data folder",
  openData: "Open data folder",
  logsTitle: "Logs",
  diagnosticsTitle: "Diagnostics",
  diagnosticsHelp: "Includes no memory text",
  copied: "Diagnostics copied.",
};
