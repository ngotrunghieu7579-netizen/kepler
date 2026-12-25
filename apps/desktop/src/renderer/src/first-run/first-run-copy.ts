// Every word first-run setup says: the welcome, the three card steps, and the failure to save.
// Plain sentences in sentence case, no file names, paths, codes or commands.
import { modifier, platformWords } from "../data/platform";
import type { SetupStep } from "./steps";

/** "this PC" or "this Mac", claude.exe or claude: read once, when the window loads. */
const W = platformWords();

/** The welcome, on the first card. */
export const WELCOME_COPY = {
  title: "One shared memory for your AI apps",
  sub: `Your library is stored on ${W.machine}. AI summaries send session transcripts to the provider you choose.`,
  beatsLabel: "How projects work",
  start: "Get started",
} as const;

/** The three things the welcome says about projects. */
export const BEATS = [
  {
    id: "sun",
    title: "You & General",
    text: "Keep personal preferences and work outside projects here.",
  },
  {
    id: "planets",
    title: "All projects",
    text: "Open a project to see its sessions, knowledge, code and documents.",
  },
  {
    id: "moons",
    title: "Continue where you left off",
    text: "A handoff tells the next agent what changed and what to do next.",
  },
] as const;

/** Each step's heading. */
export const STEP_TITLES: Record<SetupStep, string> = {
  welcome: WELCOME_COPY.title,
  connect: "Connect your AI apps",
  smarter: "Make it smarter",
  done: "You're all set",
};

/** What every step shares: the count, the buttons, the lead lines. */
export const FIRST_RUN_COPY = {
  progress: (n: number, total: number) => `Step ${n} of ${total}`,
  back: "Back",
  next: "Next",
  skip: "Skip setup",
  explore: "I'll explore on my own",
  showMe: "Show me around",
  connectLead: "Choose which apps can share your local memory.",
  smarterLead: "Both run in the background. You can carry on while they work.",
  doneLead: "Here's where things stand. Anything left can wait.",
  /** "Press Ctrl K any time to search everything.", with the key in a key cap. */
  hintBefore: "Press",
  hintKey: `${modifier} K`,
  hintAfter: "any time to search everything.",
} as const;

/** Whether Claude Code can write session summaries, on the Connect step. */
export const SUMMARIES_COPY = {
  checking: "Checking whether Claude Code can write your session summaries…",
  /** Claude Code's row already says its program wasn't found: this only says what Locate brings. */
  notFound: "Locate Claude Code to enable session summaries.",
  ready: "Claude Code is ready to write your session summaries.",
  signedOut:
    "Claude Code isn't signed in, so it can't write your session summaries yet. Sign in to Claude Code, then check again.",
  /** Claude Code works with a key or a cloud provider, which Memento never spends. */
  keyOnly: (where: string) =>
    `Claude Code is using an API key or a cloud provider. Memento won't spend that on session summaries. Sign in to Claude Code with a Claude plan, or choose another AI in ${where}.`,
  unknown:
    "The app couldn't tell whether Claude Code can write your session summaries. They start once it can.",
  locate: `Locate ${W.claudeProgram}…`,
  checkAgain: "Check again",
} as const;

const MB = 1024 * 1024;

/** Make it smarter: Search by meaning. */
export const SEARCH_COPY = {
  title: "Search by meaning",
  text: "Finds memories by what they mean, not only by their words. Memento installs it by itself, about 130 MB from Hugging Face.",
  /** Said once when the download starts; its numbers follow, not read out as they change. */
  downloading: "Downloading",
  /** The numbers after the bar: "40 of 130 MB". */
  progress: (loaded: number, total: number) =>
    `${Math.floor(loaded / MB)} of ${Math.ceil(total / MB)} MB`,
  ready: "Ready",
  /** Not there yet and not downloading: the app tries again by itself. */
  waiting: "Waiting to download",
  stillRunning: "The download is taking a while. It goes on in the background.",
} as const;

/** "1 session", "214 sessions". */
const sessions = (n: number) => `${n.toLocaleString()} ${n === 1 ? "session" : "sessions"}`;

/** Make it smarter: Import your Claude Code history. */
export const IMPORT_COPY = {
  title: "Import your Claude Code history",
  counting: "Counting your Claude Code sessions…",
  unreadable: (why: string) => `The app couldn't count your Claude Code sessions. ${why}`,
  tryAgain: "Try again",
  /** What the row offers, from the real counts: one line for each case. */
  offer: (found: number, recent: number): string => {
    if (found === 0) return "Found no Claude Code sessions yet. The app keeps a copy of new ones.";
    const head = `Found ${sessions(found)}.`;
    if (recent === 0) return `${head} None from the last 30 days need a summary.`;
    if (recent === 1) {
      return found === 1
        ? `${head} Summarize it.`
        : `${head} Summarize the one from the last 30 days.`;
    }
    return `${head} Summarize the ${recent.toLocaleString()} from the last 30 days.`;
  },
  queuing: "Queuing…",
  summarizing: "Summarizing",
  summarized: "Summarized",
  /** The numbers after "Summarizing": "3 of 38". */
  count: (done: number, total: number) => `${done.toLocaleString()} of ${total.toLocaleString()}`,
  queued: "Queued. Summaries are written one at a time in the background.",
  locked: "Once queued it can't be turned off here. It goes on in the background.",
  scanStillRunning:
    "Copying your sessions may still be running. It finishes in the background, so you can go on.",
  queueStillRunning:
    "Queuing may still be running. It finishes in the background, so you can go on.",
} as const;

/** The last step's lines, from the real status. `where`: "Settings, under Connected agents". */
export const DONE_COPY = {
  connected: (names: string, many: boolean) => `${names} ${many ? "are" : "is"} connected`,
  noneConnected: (where: string) => `No AI app is connected yet. Connect one in ${where}.`,
  noneFound: (where: string) =>
    `The app didn't find any AI app on ${W.machine}. Connect one in ${where} once it's installed.`,
  unknown: (where: string) => `The app couldn't check which apps are connected. ${where} shows it.`,
  signIn: "Sign in to Claude Code so it can write your session summaries.",
  keyOnly: (where: string) =>
    `For session summaries, sign in to Claude Code with a Claude plan or choose another AI in ${where}.`,
  searchReady: "Search by meaning is ready",
  searchDownloading: "Search by meaning is downloading",
  searchWaiting: "Search by meaning installs by itself once Memento can reach Hugging Face",
  importQueued: "Your recent Claude Code sessions are being summarized",
  importOff: (where: string) => `Your Claude Code history isn't imported. Import it in ${where}.`,
} as const;

/** Recording that setup is over failed. Never the system's text, never a path. */
export const SAVE_FAILURE_COPY = {
  text: "The app couldn't save your settings, so setup will show again next time.",
  tryAgain: "Try again",
  openFolder: "Open data folder",
  close: "Close",
} as const;
