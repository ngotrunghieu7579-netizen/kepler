// Connect Claude Code and Claude Desktop to Kepler, as the app's Settings sheet does it: plan first
// (nothing is written, the diff is shown), then apply with the token the plan returned. App-only:
// Claude does not rewire its own config. The work is shared with `kepler connect` (connect/).
import { createHash } from "node:crypto";
import { z } from "zod";
import { resolveClaudeBin } from "../claude-paths.js";
import { readConfig } from "../config.js";
import {
  type ApplyResult,
  applyChanges,
  type Change,
  manualMcpCommand,
  manualPluginCommands,
} from "../connect/apply.js";
import {
  type ConnectAction,
  type ConnectClient,
  changeDiff,
  chooseDesktopConfig,
  connectWarnings,
  currentState,
  planChanges,
} from "../connect/plan.js";
import { setMetaIfMissing } from "../db/meta.js";
import { type Store, writeTx } from "../db/open.js";
import { devCheckoutDataDir } from "../db/paths.js";
import { KeplerError } from "../errors.js";

export const connectInput = z.object({
  client: z.enum(["claude-code", "claude-desktop", "codex"]),
  action: z.enum(["connect", "disconnect"]),
});
/** What the renderer chooses. Where the files are and which program to run come from the host. */
export type ConnectInput = z.input<typeof connectInput>;

export const applyConnectionInput = z.object({ token: z.string().trim().min(1) });
export type ApplyConnectionInput = z.input<typeof applyConnectionInput>;

export interface PlanConnectionOptions {
  client: ConnectClient;
  action: ConnectAction;
  keplerJs: string;
  nodeExe: string;
  /** `nodeExe` is the installed app's Kepler.exe, which acts as Node only with ELECTRON_RUN_AS_NODE=1. */
  electronAsNode?: boolean;
  dataDir: string;
  /** Claude's config folders (KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG, KEPLER_CLAUDE_BIN). Default: the process environment. */
  env?: Record<string, string | undefined>;
}

export interface PlannedChange {
  /** The file the change is in. */
  path: string;
  label: string;
  /** Lines to add, `+ `, and to remove, `- `, with a little context. */
  diff: string;
}

export interface ConnectionPlan {
  changes: PlannedChange[];
  /** Pass it to `applyConnection`. It stands for the config as the plan read it. */
  token: string;
  /** `claude` commands to run by hand: `claude` was not found, so apply leaves Claude Code's MCP entry and plugin for them. */
  manual: string[];
  /** Things to show beside the diff that do not stop the change, such as Git Bash missing for Claude Code's hooks. */
  warnings: string[];
}

/** What was written, the backups made, and the `claude` commands left to run by hand. */
export type ConnectionResult = ApplyResult;

interface Pending {
  client: ConnectClient;
  action: ConnectAction;
  changes: Change[];
  /** What each target held when the plan read it. */
  state: string[];
  dataDir: string;
  env: Record<string, string | undefined>;
}

/** Plans waiting to be applied, newest last. A few is plenty: one dialog is open at a time. */
const MAX_PENDING = 8;
const pending = new Map<string, Pending>();

/**
 * A development build (a kepler.js inside a checkout) must not wire the real Claude configs to itself.
 * It may when both of Claude's targets and `claude` itself are redirected to a sandbox (a manual
 * test). `claude` too: Kepler points the real one at KEPLER_CLAUDE_HOME with CLAUDE_CONFIG_DIR, but a
 * redirected `claude` is the safety net if anything ever runs it without that.
 */
function refuseDevelopmentBuild(opts: PlanConnectionOptions, env: PlanConnectionOptions["env"]) {
  // Whatever the data folder is (KEPLER_DATA_DIR included), a kepler.js in a checkout is unfrozen and in flux.
  if (devCheckoutDataDir(opts.keplerJs) === null) return;
  if (
    env?.KEPLER_CLAUDE_HOME?.trim() &&
    env.KEPLER_DESKTOP_CONFIG?.trim() &&
    env.KEPLER_CODEX_HOME?.trim() &&
    env.KEPLER_CLAUDE_BIN?.trim()
  ) {
    return;
  }
  throw new KeplerError(
    "invalid",
    "Connecting from a development build is not allowed unless KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG, KEPLER_CODEX_HOME and KEPLER_CLAUDE_BIN all point at a sandbox. Run `kepler connect` from a terminal.",
  );
}

/** What to run by hand for a change when `claude` can't be run from here. */
function manualCommands(change: Change): string[] {
  if (change.kind === "mcp") return [manualMcpCommand(change)];
  if (change.kind === "plugin") return manualPluginCommands(change);
  return [];
}

export function planConnection(opts: PlanConnectionOptions): ConnectionPlan {
  const env = opts.env ?? process.env;
  refuseDevelopmentBuild(opts, env);
  let changes: Change[];
  try {
    let desktopConfig: string | undefined;
    if (opts.client === "claude-desktop") {
      const chosen = chooseDesktopConfig(env, undefined, "newest");
      if ("error" in chosen) throw new Error(chosen.error);
      desktopConfig = chosen.path;
    }
    changes = planChanges({ ...opts, desktopConfig, env });
  } catch (error) {
    throw new KeplerError("invalid", (error as Error).message);
  }

  const state = currentState(changes);
  // The token says what would be written to what: a changed file or a different plan is a different token.
  const token = createHash("sha256")
    .update(JSON.stringify([state, changes.map((c) => (c.kind === "file" ? c.text : c.after))]))
    .digest("hex");
  pending.set(token, {
    client: opts.client,
    action: opts.action,
    changes,
    state,
    dataDir: opts.dataDir,
    env,
  });
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string);

  const claude = resolveClaudeBin(env, readConfig(opts.dataDir).summarizer);
  return {
    token,
    changes: changes.map((c) => ({ path: c.path, label: c.label, diff: changeDiff(c) })),
    manual: claude ? [] : changes.flatMap(manualCommands),
    warnings: changes.length > 0 ? connectWarnings(opts.client, opts.action, env) : [],
  };
}

export interface ApplyConnectionOptions {
  now?: Date;
  /** The app's store. Connecting Claude Code for the first time marks when automatic summarizing starts, as `kepler connect` does. */
  store?: Store;
}

/** Writes a plan. Refuses with `config_changed`, writing nothing, when a config file changed since the plan. */
export function applyConnection(
  token: string,
  { now = new Date(), store }: ApplyConnectionOptions = {},
): ConnectionResult {
  const plan = pending.get(token);
  if (!plan) {
    throw new KeplerError("not_found", "That change is no longer waiting. Plan it again.");
  }
  pending.delete(token); // one plan, one apply
  const state = currentState(plan.changes);
  if (state.some((s, i) => s !== plan.state[i])) {
    throw new KeplerError(
      "config_changed",
      "A Claude config file changed after you looked at it. Nothing was written. Plan it again.",
    );
  }
  const claude = resolveClaudeBin(plan.env, readConfig(plan.dataDir).summarizer);
  const result = applyChanges(plan.changes, { claude, now });
  if (
    store &&
    (plan.client === "claude-code" || plan.client === "codex") &&
    plan.action === "connect" &&
    !store.readOnly
  ) {
    writeTx(store, () => setMetaIfMissing(store.db, "auto_summarize_since", now.toISOString()));
  }
  return result;
}
