// The words for connecting Claude: one plain sentence for every code the back end sends, one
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
import { platformWords } from "./platform";

/** "this PC" or "this Mac", claude.exe or claude: read once, when the window loads. */
const W = platformWords();

export type ConnectClient = "claude-code" | "claude-desktop" | "codex";

export const CLIENT_NAMES: Record<ConnectClient, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
};

/** Git for Windows' download page (the user's call, 2026-12-08). */
export const GIT_FOR_WINDOWS_URL = "https://git-scm.com/download/win";
/** Claude Code's own page on updating it (checked 2026-12-09). */
export const UPDATE_CLAUDE_CODE_URL = "https://code.claude.com/docs/en/setup#update-claude-code";

/** The primary button, by what one tap would do. */
export const CONNECT_LABELS = {
  connect: "Connect to Claude",
  reconnect: "Reconnect to Claude",
  working: "Connecting…",
} as const;

/** One sentence per error code. The button (FAILURE_ACTIONS) says what to do. */
export const FAILURE_TEXT: Record<ConnectErrorCode, string> = {
  claude_not_found: `Kepler can't find Claude Code on ${W.machine}.`,
  claude_too_old: "This version of Claude Code is too old for Kepler's plugin.",
  claude_failed: "Claude Code couldn't finish the change.",
  claude_timeout: "Claude Code took too long to answer.",
  config_invalid: "One of Claude's settings files can't be read, so Kepler changed nothing.",
  config_locked:
    "One of Claude's settings files is in use or protected, so Kepler changed nothing.",
  config_changed:
    "One of Claude's settings files changed while Kepler was working, so Kepler changed nothing.",
  plan_expired: "Kepler restarted before it could make the change.",
  desktop_not_found: `Claude Desktop isn't on ${W.machine}.`,
  desktop_first_start: "Open Claude Desktop once so it can set itself up, then check again.",
  program_missing: "Part of Kepler that Claude needs is missing.",
  verify_failed: "Kepler was added, but it didn't answer properly when checked.",
  verify_timeout: "Kepler was added, but it didn't answer in time when checked.",
  plugin_missing: "Claude Code doesn't have Kepler's plugin turned on.",
  dev_build: "This development copy of Kepler can't connect your Claude apps.",
  no_runtime: "Kepler can't find the program it runs with. Reinstall Kepler.",
  // Shown under any row (Codex's too) and for a Disconnect: it names no app.
  unknown: "Something went wrong, so Kepler couldn't finish the change.",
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

/**
 * A warning beside a result: `run` after a client connected (the user's sentence for Git), `plan`
 * beside the changes before anything is written.
 */
export const WARNING_TEXT: Record<"run" | "plan", Record<ConnectWarning, string>> = {
  run: {
    git_bash_missing: "Connected, but briefings and session capture need Git for Windows.",
    settings_unreadable:
      "Connected, but Claude Code's own settings file can't be read, so Kepler left it alone.",
    app_not_installed:
      "Connected, but Kepler is running from the disk image. Move Kepler to Applications, open it from there and connect again, or Claude loses it after a restart.",
  },
  plan: {
    git_bash_missing: "Claude Code needs Git for Windows for briefings and session capture.",
    settings_unreadable:
      "Claude Code's own settings file can't be read, so Kepler will leave it alone.",
    app_not_installed:
      "Kepler is running from the disk image. Move it to Applications and open it from there first, or Claude loses it after a restart.",
  },
};

export function warningText(code: ConnectWarning, where: "run" | "plan"): string {
  return WARNING_TEXT[where][code] ?? FAILURE_TEXT.unknown;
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
  remove_old: () => "Removing Kepler's old entries…",
  install_plugin: () => "Installing Kepler's plugin…",
  remove_plugin: () => "Removing Kepler's plugin…",
  verify: (name) => `Checking that ${name} can reach Kepler…`,
};

/** One client's finished result, before its next step and warnings. */
export const RESULT_TEXT = {
  connected: (name: string) => `${name} is connected and answering.`,
  unchanged: (name: string) => `${name} was already connected and is answering.`,
  skipped: (name: string) => `${name} isn't on ${W.machine}.`,
} as const;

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
  unknown: "Kepler couldn't tell whether Claude Desktop restarted.",
  not_running: "Claude Desktop isn't running, so it picks up the change the next time it starts.",
  // One sentence each, at most one thing to do. Restarting it by hand is the one step left.
  refused: "This copy of Kepler can't restart Claude Desktop, so restart it yourself.",
  cant_start: "Kepler can't tell how to start this Claude Desktop again, so restart it yourself.",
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
  working: (name: string) => `Taking Kepler out of ${name}…`,
  done: (name: string) =>
    name === CLIENT_NAMES["claude-desktop"]
      ? "Claude Desktop is disconnected. Restart Claude Desktop so it lets go of Kepler."
      : `${name} is disconnected. Sessions you start from now on don't use Kepler.`,
  nothing: (name: string) => `${name} had nothing of Kepler's.`,
  // Past the time limit: the host may still be at it. The one button is Check again.
  stillRunning: (name: string) =>
    `Kepler is still taking itself out of ${name}. Check again in a moment.`,
  // `claude` wasn't found, so Claude Code still has Kepler's plugin installed and turned on.
  left: () =>
    "Kepler can't find Claude Code, so its plugin is still turned on. Show Kepler where Claude Code is to finish.",
} as const;

/** Settings → Claude's own lines: the lead, the rows, the backups and "See what changes". */
export const SECTION_TEXT = {
  lead: `Give Claude your memory in one click. Kepler connects every Claude app on ${W.machine}, backs up anything it changes, and you can disconnect any time.`,
  allConnected: `Every Claude app on ${W.machine} shares your memory. A new Claude Code session starts with a briefing and is summarized when it ends; Claude Desktop chats can read and save your memory.`,
  // Claude Code connected but its briefings wait for Git for Windows (its row says so).
  allConnectedShort: `Every Claude app on ${W.machine} shares your memory.`,
  allConnectedDesktop: "Claude Desktop shares your memory: its chats can read and save it.",
  states: {
    connected: "Connected",
    not_connected: "Not connected",
    out_of_date: "Needs reconnecting",
    missing: `Not found on ${W.machine}`,
  },
  backedUp: "Kepler backed up the old files in",
  // Claude Code isn't found: one message, whether or not Claude Desktop is (CF-39).
  codeMissing: `Kepler can't find Claude Code on ${W.machine}. If it's installed, show Kepler where ${W.claudeProgram} is: it's usually in your user folder under ${W.claudeFolder}.`,
  // One sentence and no action in it: its buttons are Locate claude.exe… and Check again.
  noneFound: `Kepler can't find Claude Code or Claude Desktop on ${W.machine}.`,
  seeChanges: "See what changes",
  planLead: "Connecting makes these changes. Every file is backed up first.",
  planReading: (name: string) => `Reading ${name}'s settings…`,
  planNothing: (name: string) => `Nothing to change for ${name}.`,
  connectCodex: "Connect Codex",
  reconnectCodex: "Reconnect Codex",
  disconnect: "Disconnect",
} as const;

/** The status lines above the clients. */
export const STATUS_TEXT = {
  checking: "Checking your Claude apps…",
  failed: "Kepler couldn't check your Claude apps.",
  repairing: "Updating Kepler's connection…",
  checkAgain: "Check again",
  tryAgain: "Try again",
} as const;

/** The status chip's and Activity's connection lines and their buttons (CF-15, CF-16). */
export const CHIP_TEXT = {
  repairing: STATUS_TEXT.repairing,
  connecting: "Connecting to Claude…",
  connectingCodex: "Connecting Codex…",
  notConnected: "Claude isn't connected",
  outOfDate: "Claude needs reconnecting",
  codexOutOfDate: "Codex needs reconnecting",
  // Claude Code's folder is here but not its program: the action only opens Settings (Locate).
  codeUnfound: "Kepler can't find Claude Code",
  connect: "Connect",
  reconnect: "Reconnect",
  openSettings: "Open Settings",
} as const;

/** A run going, by what it connects: Codex alone (its own button), or the Claude apps. */
export function runningText(run: ConnectRun): string {
  const codexOnly = run.clients.length > 0 && run.clients.every((c) => c.client === "codex");
  return codexOnly ? CHIP_TEXT.connectingCodex : CHIP_TEXT.connecting;
}
