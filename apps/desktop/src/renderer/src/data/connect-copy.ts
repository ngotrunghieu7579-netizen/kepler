// The words for connecting your agents: one plain sentence for every code the back end sends, one
// label for every action, and the progress, next-step and restart lines. Nothing here is ever a
// raw code, a command to run or a file to edit (area 1, CF-7); test/connect-copy.test.ts checks
// that every code in the back end's lists has an entry.
import type {
  ConnectErrorCode,
  ConnectFailureAction,
  ConnectFailureInfo,
  ConnectNext,
  ConnectRun,
  ConnectStep,
  ConnectWarning,
  RestartResult,
} from "@kepler/backend/protocol";
import { AGENT_INFO, type ConnectClient } from "./agents";
import { platformWords } from "./platform";

/** "this PC" or "this Mac", claude.exe or claude: read once, when the window loads. */
const W = platformWords();

export type { ConnectClient };

export const CLIENT_NAMES = Object.fromEntries(
  Object.entries(AGENT_INFO).map(([client, info]) => [client, info.name]),
) as Record<ConnectClient, string>;

/** Git for Windows' download page (the user's call, 2026-12-08). */
export const GIT_FOR_WINDOWS_URL = "https://git-scm.com/download/win";
/** Claude Code's own page on updating it (checked 2026-12-09). */
export const UPDATE_CLAUDE_CODE_URL = "https://code.claude.com/docs/en/setup#update-claude-code";

/** The one tap's label, by what it would do (Ctrl+K, first run). */
export const CONNECT_LABELS = {
  connect: "Connect your agents",
  reconnect: "Reconnect your agents",
  working: "Connecting…",
} as const;

/** One sentence per error code. The button (FAILURE_ACTIONS) says what to do. */
export const FAILURE_TEXT: Record<ConnectErrorCode, string> = {
  claude_not_found: `Memento can't find Claude Code on ${W.machine}.`,
  claude_too_old: "This version of Claude Code is too old for Memento's plugin.",
  claude_failed: "Claude Code couldn't finish the change.",
  claude_timeout: "Claude Code took too long to answer.",
  config_invalid: "A settings file can't be read, so Memento changed nothing.",
  config_locked: "A settings file is in use or protected, so Memento changed nothing.",
  config_changed: "A settings file changed while Memento was working, so Memento changed nothing.",
  plan_expired: "Memento restarted before it could make the change.",
  desktop_not_found: `Claude Desktop isn't on ${W.machine}.`,
  desktop_first_start: "Open Claude Desktop once so it can set itself up, then check again.",
  program_missing: "Part of Memento that this agent needs is missing.",
  verify_failed: "Memento was added, but it didn't answer properly when checked.",
  verify_timeout: "Memento was added, but it didn't answer in time when checked.",
  plugin_missing: "Claude Code doesn't have Memento's plugin turned on.",
  dev_build: "This development copy of Memento can't connect your agents.",
  no_runtime: "Memento can't find the program it runs with. Reinstall Memento.",
  // Shown under any row (Codex's too) and for a Disconnect: it names no app.
  unknown: "Something went wrong, so Memento couldn't finish the change.",
};

/** The back end's one action for each code (connect/errors.ts CONNECT_ACTIONS; the test keeps them equal). */
export const FAILURE_ACTIONS: Record<ConnectErrorCode, ConnectFailureAction> = {
  claude_not_found: "locate_claude",
  claude_too_old: "update_claude_code",
  claude_failed: "try_again",
  claude_timeout: "try_again",
  config_invalid: "open_file",
  config_locked: "try_again",
  config_changed: "try_again",
  plan_expired: "try_again",
  desktop_not_found: "none",
  desktop_first_start: "open_desktop",
  program_missing: "try_again",
  verify_failed: "try_again",
  verify_timeout: "try_again",
  plugin_missing: "try_again",
  dev_build: "none",
  no_runtime: "none",
  unknown: "try_again",
};

export const ACTION_LABELS: Record<Exclude<ConnectFailureAction, "none">, string> = {
  try_again: "Try again",
  open_file: "Open the file",
  locate_claude: `Locate ${W.claudeProgram}…`,
  update_claude_code: "Update Claude Code",
  // No back-end call opens Claude Desktop yet: the sentence says to open it, the button checks again.
  open_desktop: "Check again",
};

/** The one button beside a failure or a warning. */
export type ConnectButton =
  | { kind: "try_again"; label: string }
  | { kind: "check_again"; label: string }
  | { kind: "open_file"; label: string; path: string }
  | { kind: "locate_claude"; label: string }
  | { kind: "link"; label: string; href: string };

function isErrorCode(code: unknown): code is ConnectErrorCode {
  return typeof code === "string" && Object.hasOwn(FAILURE_TEXT, code);
}

/**
 * Any failure the back end (or a broken call) gives, as a code the window has words for. A
 * missing or unknown code is `unknown`; the action always follows the code. No message is kept.
 */
export function normalizeFailure(details: unknown): ConnectFailureInfo {
  const d = details as { code?: unknown; path?: unknown } | null | undefined;
  const code = isErrorCode(d?.code) ? d.code : "unknown";
  const info: ConnectFailureInfo = { code, action: FAILURE_ACTIONS[code] };
  if (code !== "unknown" && typeof d?.path === "string" && d.path !== "") info.path = d.path;
  return info;
}

/** The sentence for a code; anything unknown reads as `unknown`. */
export function failureText(code: unknown): string {
  return FAILURE_TEXT[isErrorCode(code) ? code : "unknown"];
}

/** The button for a failure, or null when there is nothing to do (`none`). */
export function failureButton(failure: ConnectFailureInfo): ConnectButton | null {
  switch (failure.action) {
    case "none":
      return null;
    case "open_file":
      return failure.path
        ? { kind: "open_file", label: ACTION_LABELS.open_file, path: failure.path }
        : { kind: "try_again", label: ACTION_LABELS.try_again };
    case "locate_claude":
      return { kind: "locate_claude", label: ACTION_LABELS.locate_claude };
    case "update_claude_code":
      return {
        kind: "link",
        label: ACTION_LABELS.update_claude_code,
        href: UPDATE_CLAUDE_CODE_URL,
      };
    case "open_desktop":
      return { kind: "check_again", label: ACTION_LABELS.open_desktop };
    default:
      return { kind: "try_again", label: ACTION_LABELS.try_again };
  }
}

/** A warning beside a result, after a client connected (the user's sentence for Git). */
export const WARNING_TEXT: Record<ConnectWarning, string> = {
  git_bash_missing: "Connected, but briefings and session capture need Git for Windows.",
  settings_unreadable:
    "Connected, but Claude Code's own settings file can't be read, so Memento left it alone.",
  app_not_installed:
    "Connected, but Memento is running from the disk image. Move Memento to Applications, open it from there and connect again, or your agents lose it after a restart.",
};

export function warningText(code: ConnectWarning): string {
  return WARNING_TEXT[code] ?? FAILURE_TEXT.unknown;
}

/** The button beside each warning, if it has one. Open the file needs the file: see warningButton. */
export const WARNING_ACTIONS: Partial<
  Record<ConnectWarning, ConnectButton | { kind: "open_file"; label: string }>
> = {
  git_bash_missing: { kind: "link", label: "Get Git for Windows", href: GIT_FOR_WINDOWS_URL },
  settings_unreadable: { kind: "open_file", label: ACTION_LABELS.open_file },
};

/** The button beside a warning; Open the file only with a file to open. */
export function warningButton(
  code: ConnectWarning,
  settingsPath: string | null,
): ConnectButton | null {
  const action = WARNING_ACTIONS[code];
  if (!action) return null;
  if (action.kind === "open_file") {
    return settingsPath ? { kind: "open_file", label: action.label, path: settingsPath } : null;
  }
  return action;
}

/** What a client is doing while a run goes (`waiting` before its turn). */
export const STEP_TEXT: Record<"waiting" | "plan" | ConnectStep, (name: string) => string> = {
  waiting: (name) => `${name} is next.`,
  plan: (name) => `Reading ${name}'s settings…`,
  write_config: (name) => `Updating ${name}'s settings…`,
  remove_old: () => "Removing Memento's old entries…",
  install_plugin: () => "Installing Memento's plugin…",
  remove_plugin: () => "Removing Memento's plugin…",
  verify: (name) => `Checking that ${name} can reach Memento…`,
};

/** What is left for the person after a client connected. */
export const NEXT_TEXT: Record<
  NonNullable<ConnectNext> | "desktop_next_start",
  (name: string) => string
> = {
  new_session: (name) =>
    name === CLIENT_NAMES["claude-code"]
      ? "Start a new Claude Code session: it opens with your briefing."
      : `Start a new ${name} session to use your memory.`,
  restart_desktop: () => "Restart Claude Desktop so it picks up the change.",
  restart_app: (name) => `If ${name} is open, restart it so it picks up the change.`,
  desktop_next_start: () => "Claude Desktop picks up the change the next time it starts.",
};

/** The next-step line for a client that connected, or null when there is none. */
export function nextText(client: ConnectClient, next: ConnectNext): string | null {
  const name = CLIENT_NAMES[client];
  if (next) return NEXT_TEXT[next](name);
  return client === "claude-desktop" ? NEXT_TEXT.desktop_next_start(name) : null;
}

export const RESTART_LABELS = {
  restart: "Restart Claude Desktop",
  working: "Restarting Claude Desktop…",
} as const;

/** After Restart Claude Desktop, by how it ended. */
export const RESTART_TEXT: Record<"restarted" | "unknown" | RestartReason, string> = {
  restarted: "Claude Desktop restarted and can use your memory.",
  // The call failed or ran out of time: Kepler doesn't know.
  unknown: "Memento couldn't tell whether Claude Desktop restarted.",
  not_running: "Claude Desktop isn't running, so it picks up the change the next time it starts.",
  // One sentence each, at most one thing to do. Restarting it by hand is the one step left.
  refused: "This copy of Memento can't restart Claude Desktop, so restart it yourself.",
  cant_start: "Memento can't tell how to start this Claude Desktop again, so restart it yourself.",
  not_closed: "Claude Desktop didn't close, so restart it yourself.",
  not_back: "Claude Desktop closed but didn't open again, so open it yourself.",
};

type RestartReason = Extract<RestartResult, { restarted: false }>["reason"];

export function restartText(result: RestartResult): string {
  return result.restarted
    ? RESTART_TEXT.restarted
    : (RESTART_TEXT[result.reason] ?? FAILURE_TEXT.unknown);
}

/** Disconnecting one client, as it ended (CF-25: never "disconnected" while something is left). */
export const DISCONNECT_TEXT = {
  working: (name: string) => `Taking Memento out of ${name}…`,
  done: (name: string) =>
    name === CLIENT_NAMES["claude-desktop"]
      ? "Claude Desktop is disconnected. Restart Claude Desktop so it lets go of Memento."
      : `${name} is disconnected. Sessions you start from now on don't use Memento.`,
  nothing: (name: string) => `${name} had nothing of Memento's.`,
  // Past the time limit: the host may still be at it. The one button is Check again.
  stillRunning: (name: string) =>
    `Memento is still taking itself out of ${name}. Check again in a moment.`,
  // `claude` wasn't found, so Claude Code still has Kepler's plugin installed and turned on.
  left: () =>
    "Memento can't find Claude Code, so its plugin is still turned on. Show Memento where Claude Code is to finish.",
} as const;

/** "Claude Code, Codex and Zed": names in a sentence, the last one after "and". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What connecting an agent gains, in one line: the row's words while it isn't connected. */
export function gainText(client: ConnectClient): string {
  switch (client) {
    case "claude-code":
    case "codex":
      return "Briefed at each start. Sessions summarized.";
    case "claude-desktop":
      return "Searches and saves memories, sums up chats.";
    case "copilot":
      return "Searches and saves memories in VS Code.";
    default:
      return "Searches and saves memories.";
  }
}

/** Connected agents' own lines (Settings, and the same list in first run): the lead, the rows and the notes under them. */
export const SECTION_TEXT = {
  lead: "Give your coding agents one shared memory. Memento backs up every file it changes, and you can disconnect any agent at any time.",
  allConnected: `Every agent on ${W.machine} shares your memory. A new Claude Code session starts with a briefing and is summarized when it ends; the others can read and save your memory.`,
  // Claude Code connected but its briefings wait for Git for Windows (its row says so).
  allConnectedShort: `Every agent on ${W.machine} shares your memory.`,
  allConnectedDesktop: `Every agent on ${W.machine} shares your memory: they can read and save it.`,
  /** The list's head: how many agents are on this PC, and how many of them are connected. */
  onThisPc: (here: number, connected: number) =>
    connected > 0 ? `${here} on ${W.machine}, ${connected} connected` : `${here} on ${W.machine}`,
  connectAll: (count: number) => `Connect all ${count}`,
  connect: "Connect",
  reconnect: "Reconnect",
  disconnect: "Disconnect",
  /** A connected row's mark of success, beside the check. */
  connected: "Connected",
  /** The row's line when an update left it behind. */
  needsReconnect: "Needs reconnecting after an update.",
  /** An agent that isn't on this PC, when its row is opened. */
  notHere: `Not on ${W.machine}.`,
  /** A row's link to the agent's own site, when it isn't on this PC. */
  getAgent: (name: string) => `Get ${name}`,
  /** The ⋯ button's name, for a screen reader. */
  moreFor: (name: string) => `More for ${name}`,
  /** The rows, for a screen reader. */
  listLabel: "Agents",
  /** The one row under the list that holds the agents that aren't on this PC. */
  absentFold: (names: string, many?: boolean) =>
    `${names} ${many ? "aren't" : "isn't"} on ${W.machine}`,
  /** After something was written: Kepler's own copy, never a path. */
  backedUp: "Memento backed up the files it changed.",
  // Claude Code isn't found: one message, whether or not Claude Desktop is (CF-39).
  codeMissing: `Memento can't find Claude Code on ${W.machine}. If it's installed, show Memento where its program is.`,
  /** Claude Code's row when its folder is here but its program isn't: said once, in the row. */
  programNotFound: "Claude Code's program wasn't found.",
  // One sentence and no action in it: its buttons are Locate claude.exe (claude on a Mac)… and Check again.
  noneFound: `Memento can't find Claude Code or Claude Desktop on ${W.machine}.`,
  /** The banner when a run connected something: the names, then what to do next. */
  joined: (names: string, many?: boolean) => `${names} ${many ? "are" : "is"} connected`,
  joinedNext: "Start a new session in each one to use your memory.",
} as const;

/** "What does connecting change?": plain sentences, no files, no diffs. */
export const EXPLAIN_TEXT = {
  open: "What does connecting change?",
  title: "What connecting changes",
  addsTo: (name: string) => `Adds Memento to ${name}'s tools.`,
  // Past three agents the list would be longer than the answer.
  addsToEach: "Adds Memento to each app's tools.",
  plugin: "Adds Memento's plugin to Claude Code, for its briefing.",
  keeps: "Keeps your other tools and settings as they are.",
  backsUp: "Backs up every file before changing it.",
  undo: "You can disconnect any app here in Settings.",
  /** The same, in first-run setup: Settings isn't where the person is yet. */
  undoLater: "You can disconnect any app later in Settings.",
} as const;

/** The status lines above the clients. */
export const STATUS_TEXT = {
  checking: "Checking your agents…",
  failed: "Memento couldn't check your agents.",
  repairing: "Updating Memento's connection…",
  checkAgain: "Check again",
  tryAgain: "Try again",
} as const;

/** The status chip's and Activity's connection lines and their buttons (CF-15, CF-16). */
export const CHIP_TEXT = {
  repairing: STATUS_TEXT.repairing,
  connecting: "Connecting to Claude…",
  connectingAgents: "Connecting your agents…",
  connectingOne: (name: string) => `Connecting ${name}…`,
  notConnected: "Claude isn't connected",
  outOfDate: "Claude needs reconnecting",
  agentOutOfDate: (name: string) => `${name} needs reconnecting`,
  // Claude Code's folder is here but not its program: the action only opens Settings (Locate).
  codeUnfound: "Claude Code not found",
  connect: "Connect",
  reconnect: "Reconnect",
  openSettings: "Open Settings",
} as const;

/** A run going, by what it connects: one agent by name, the Claude apps, or several agents. */
export function runningText(run: ConnectRun): string {
  const clients = run.clients.map((c) => c.client);
  if (clients.length === 1)
    return CHIP_TEXT.connectingOne(CLIENT_NAMES[clients[0] as ConnectClient]);
  const claudeOnly = clients.every((c) => c === "claude-code" || c === "claude-desktop");
  return claudeOnly ? CHIP_TEXT.connecting : CHIP_TEXT.connectingAgents;
}
