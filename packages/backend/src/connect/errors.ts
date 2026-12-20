import { redactHandoffKeys } from "../handoffs/access.js";

// Why connecting a client failed, as a stable code the window turns into one plain sentence and
// one action. The raw detail (a CLI's output, a parse position, an OS error) goes to the log only.

/**
 * claude_not_found     `claude` can't be found or run. Action: locate_claude.
 * claude_too_old       this Claude Code has no `claude plugin`. Action: update_claude_code.
 * claude_failed        a `claude plugin` / `claude mcp` command failed. Action: try_again.
 * claude_timeout       a `claude` command didn't finish in time. Action: try_again.
 * config_invalid       a config file isn't valid JSON (or not an object). Action: open_file (`path`).
 * config_locked        a config file couldn't be written: in use, read-only or denied, after
 *                      retrying. Action: try_again (`path`).
 * config_changed       a config changed while connecting, twice running. Action: try_again.
 * plan_expired         the plan is gone (the back end restarted). Action: try_again.
 * desktop_not_found    Claude Desktop isn't on this PC. Action: none.
 * desktop_first_start  Claude Desktop is installed but has never started. Action: open_desktop.
 * program_missing      the program a client's config runs doesn't exist. Action: try_again.
 * verify_failed        Kepler started but didn't answer as it should. Action: try_again.
 * verify_timeout       Kepler didn't answer within 15 s. Action: try_again.
 * plugin_missing       Claude Code doesn't list Kepler's plugin, or has it turned off. Action: try_again.
 * dev_build            a development build may not wire the real configs. Action: none.
 * no_runtime           the app found nothing to run Kepler with (no Kepler.exe or Node). Action: none.
 * unknown              anything else. Action: try_again.
 */
export type ConnectErrorCode =
  | "claude_not_found"
  | "claude_too_old"
  | "claude_failed"
  | "claude_timeout"
  | "config_invalid"
  | "config_locked"
  | "config_changed"
  | "plan_expired"
  | "desktop_not_found"
  | "desktop_first_start"
  | "program_missing"
  | "verify_failed"
  | "verify_timeout"
  | "plugin_missing"
  | "dev_build"
  | "no_runtime"
  | "unknown";

/** The one button the window offers with a failure. */
export type ConnectAction =
  | "try_again"
  | "open_file"
  | "locate_claude"
  | "update_claude_code"
  | "open_desktop"
  | "none";

export const CONNECT_ACTIONS: Record<ConnectErrorCode, ConnectAction> = {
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

/**
 * The notes beside a client's result that do not stop it. The window has a sentence for each, and
 * its test reads this list, so a new one can't reach the window as a raw code.
 *
 * git_bash_missing     Git Bash is missing: Claude Code runs Kepler's hooks in PowerShell, where they
 *                      fail. Action: open the Git for Windows download page.
 * settings_unreadable  Claude Code's settings.json isn't valid JSON: it was left alone. Action: open the file.
 * app_not_installed    (Mac) Kepler runs from the disk image or a temporary folder, so the path the
 *                      configs get is gone after a restart. Action: none (move it to Applications).
 */
export const CONNECT_WARNINGS = [
  "git_bash_missing",
  "settings_unreadable",
  "app_not_installed",
] as const;

/** A note beside a client's result that does not stop it (see CONNECT_WARNINGS). */
export type ConnectWarningCode = (typeof CONNECT_WARNINGS)[number];

/** A failure the window can show. `path`: the file it is about, for Open the file. */
export interface ConnectFailureInfo {
  code: ConnectErrorCode;
  action: ConnectAction;
  path?: string;
}

/** Thrown by the connect code. `message` is for the command line and the log; `detail` is the raw cause. */
export class ConnectFailure extends Error {
  readonly code: ConnectErrorCode;
  readonly path?: string;
  readonly detail: string;

  constructor(
    code: ConnectErrorCode,
    message: string,
    options: { path?: string; detail?: string } = {},
  ) {
    super(redactHandoffKeys(message));
    this.name = "ConnectFailure";
    this.code = code;
    if (options.path !== undefined) this.path = options.path;
    this.detail = redactHandoffKeys(options.detail ?? message);
  }

  info(): ConnectFailureInfo {
    return {
      code: this.code,
      action: CONNECT_ACTIONS[this.code],
      ...(this.path ? { path: this.path } : {}),
    };
  }
}

/**
 * One plain sentence per code, for the window when it has nothing better (it maps each code to
 * its own copy). Never a path, a command, a CLI's output or a parse position.
 */
export const CONNECT_MESSAGES: Record<ConnectErrorCode, string> = {
  claude_not_found: "Claude Code wasn't found on this PC.",
  claude_too_old: "This Claude Code is too old to install Memento's plugin.",
  claude_failed: "Claude Code couldn't finish the change.",
  claude_timeout: "Claude Code took too long to answer.",
  config_invalid: "A Claude settings file can't be read, so nothing was changed.",
  config_locked: "A Claude settings file is in use or protected, so nothing was changed.",
  config_changed:
    "A Claude settings file changed while Memento was connecting, so nothing was written.",
  plan_expired: "That change is no longer waiting.",
  desktop_not_found: "Claude Desktop wasn't found on this PC.",
  desktop_first_start: "Claude Desktop has never been opened on this PC.",
  program_missing: "The program the connection runs is missing.",
  verify_failed: "Memento started but didn't answer as it should.",
  verify_timeout: "Memento didn't answer in time.",
  plugin_missing: "Claude Code doesn't have Memento's plugin turned on.",
  dev_build: "A development build can't connect your real Claude apps.",
  no_runtime: "Memento couldn't find a program to run its connection with.",
  unknown: "Something went wrong while connecting.",
};

/** The errors a briefly locked or protected file gives on Windows. */
const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Anything the connect code throws, as a ConnectFailure: a ConnectFailure as it is; a KeplerError by
 * its `details.code` (or `config_changed`); a lock error as `config_locked` with its file; anything
 * else as `unknown`, its stack kept as the detail for the log.
 */
export function toConnectFailure(error: unknown): ConnectFailure {
  if (error instanceof ConnectFailure) return error;
  const e = error as { message?: unknown; details?: unknown; code?: unknown; path?: unknown };
  const message = typeof e?.message === "string" ? e.message : String(error);
  const details = e?.details as { code?: unknown; path?: unknown } | undefined;
  if (typeof details?.code === "string" && details.code in CONNECT_ACTIONS) {
    return new ConnectFailure(details.code as ConnectErrorCode, message, {
      ...(typeof details.path === "string" ? { path: details.path } : {}),
    });
  }
  if (e?.code === "config_changed") return new ConnectFailure("config_changed", message);
  if (typeof e?.code === "string" && LOCKED_CODES.has(e.code)) {
    return new ConnectFailure("config_locked", message, {
      ...(typeof e.path === "string" ? { path: e.path } : {}),
    });
  }
  return new ConnectFailure("unknown", CONNECT_MESSAGES.unknown, {
    detail: (error as Error)?.stack ?? message,
  });
}
