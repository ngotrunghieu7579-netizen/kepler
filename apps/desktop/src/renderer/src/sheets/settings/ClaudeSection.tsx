import type {
  ClaudeStatus,
  ConnectionPlan,
  ConnectionResult,
  ConnectionState,
} from "@kepler/backend/protocol";
import { useState } from "react";
import controls from "../../components/controls.module.css";
import { useClaudeStatus, useJobStatus, useRefreshSettings } from "../../data/queries";
import { rpc } from "../../host";
import { RpcError } from "../../rpc";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

type Client = "claude-code" | "claude-desktop" | "codex";
type Action = "connect" | "disconnect";

const CLIENTS: readonly Client[] = ["claude-code", "claude-desktop", "codex"];

const NAMES: Record<Client, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
};

const STATES: Record<ConnectionState | "missing", string> = {
  connected: "Connected",
  not_connected: "Not connected",
  out_of_date: "Needs reconnecting",
  missing: "Not found on this PC",
};

/** One client's part of a connect or disconnect, as it ended. */
type Outcome =
  | { client: Client; kind: "done"; result: ConnectionResult; warnings: string[]; nothing: boolean }
  | { client: Client; kind: "failed"; error: unknown };

/**
 * Where connecting stands. One click plans and writes in one go, for every Claude app that needs
 * it: each plan is read, then applied with its token at once. The exact changes stay one click
 * away, before connecting, under "Review the changes".
 */
type Step =
  | { kind: "idle" }
  | { kind: "working"; action: Action; client: Client }
  | { kind: "finished"; action: Action; outcomes: Outcome[] };

type Review =
  | { kind: "closed" }
  | { kind: "loading" }
  | { kind: "open"; plans: { client: Client; plan: ConnectionPlan }[] }
  | { kind: "failed"; error: unknown };

/** What one finished client says. */
function doneText(client: Client, action: Action, nothing: boolean): string {
  const name = NAMES[client];
  if (nothing) {
    return action === "connect"
      ? `${name} was already connected.`
      : `${name} had nothing of Kepler's.`;
  }
  if (client === "codex") {
    return action === "disconnect"
      ? "Codex is disconnected. Restart the Codex app if it is open."
      : "Codex is connected. Restart the Codex app if it is open: new sessions can read and save your memory, and the sessions are summarized.";
  }
  if (action === "disconnect") {
    return client === "claude-desktop"
      ? "Claude Desktop is disconnected. Restart Claude Desktop so it lets go of Kepler."
      : "Claude Code is disconnected. Sessions you start from now on don't use Kepler.";
  }
  return client === "claude-desktop"
    ? "Claude Desktop is connected. Restart Claude Desktop so it picks up the change."
    : "Claude Code is connected. Start a new Claude Code session: it opens with your briefing.";
}

/** One line of the diff, marked by its sign so added and removed lines read apart. */
function Diff({ text }: { text: string }) {
  return (
    <pre className={styles.diff}>
      {text.split("\n").map((line, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one diff never move
          key={i}
          className={styles.line}
          data-sign={line[0] === "+" || line[0] === "-" ? line[0] : undefined}
        >
          {line}
        </span>
      ))}
    </pre>
  );
}

/** The `claude` commands Kepler couldn't run, worded by what they do: install on connect, remove on disconnect. */
function ManualCommands({ commands, action }: { commands: string[]; action: Action }) {
  if (commands.length === 0) return null;
  return (
    <div>
      <p className={styles.text}>
        {`Claude Code wasn't found, so Kepler can't ${action === "connect" ? "install" : "remove"} its plugin for you. Run these in a terminal:`}
      </p>
      <pre className={styles.code}>{commands.join("\n")}</pre>
    </div>
  );
}

function Notices({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className={styles.notices}>
      {items.map((w) => (
        <li key={w} className={styles.notice}>
          {w}
        </li>
      ))}
    </ul>
  );
}

/**
 * Claude Code isn't on this PC, or Kepler can't see it: point Kepler at claude.exe, or install it and
 * check again. Kepler installs its Claude Code plugin through `claude`, so connecting waits for this.
 */
function FindClaudeCode({ alone }: { alone: boolean }) {
  const refresh = useRefreshSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const locate = async () => {
    setError(null);
    try {
      const path = await window.kepler.pickClaudeExe();
      if (!path) return;
      setBusy(true);
      await rpc.call("setClaudePath", { path });
      refresh("claudeStatus");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.block}>
      <p className={styles.text}>
        Kepler can't find Claude Code on this PC. If it's installed, show Kepler where claude.exe
        is: it is usually in your user folder under .local\bin. If it isn't installed yet, install
        Claude Code, then choose Check again.
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={alone ? controls.primary : controls.secondary}
          disabled={busy}
          onClick={locate}
        >
          Locate claude.exe…
        </button>
        <button
          type="button"
          className={controls.button}
          disabled={busy}
          onClick={() => refresh("claudeStatus")}
        >
          Check again
        </button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}

/**
 * Whether each Claude app is on this PC. Unknown (still asking, or the question failed) counts as
 * there, so a slow answer never hides the button.
 */
function presence(claude: ClaudeStatus | undefined): Record<Client, boolean> {
  return {
    "claude-code": claude?.found ?? true,
    "claude-desktop": claude?.desktopFound ?? true,
    // Codex isn't a Claude app: it is offered only when it is there, never while still asking.
    codex: claude?.codexFound ?? false,
  };
}

/**
 * Connect to Claude: one section and one button for every Claude app on this PC (Claude Code and
 * Claude Desktop). Settings and first-run setup both show it; `bare` drops the section heading
 * for setup.
 */
export function ClaudeSection({ bare }: { bare?: boolean }) {
  const status = useJobStatus();
  const claude = useClaudeStatus();
  const refresh = useRefreshSettings();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [review, setReview] = useState<Review>({ kind: "closed" });

  const states: Partial<Record<Client, ConnectionState>> = status.data
    ? {
        "claude-code": status.data.claudeCode,
        "claude-desktop": status.data.claudeDesktop,
        codex: status.data.codex,
      }
    : {};
  const present = presence(claude.data);
  /**
   * The Claude apps one click would connect: on this PC, and not connected or out of date. Codex
   * is not a Claude app: it has its own Connect button on its row.
   */
  const toConnect = CLIENTS.filter(
    (c) => c !== "codex" && present[c] && states[c] !== undefined && states[c] !== "connected",
  );
  const anyPresent = CLIENTS.some((c) => c !== "codex" && present[c]);
  const working = step.kind === "working";
  const known = status.data !== undefined;
  const allConnected = known && anyPresent && toConnect.length === 0;

  /** Plans and writes one client. A config that changed between the two is planned again, once. */
  const runOne = async (client: Client, action: Action): Promise<Outcome> => {
    try {
      for (let attempt = 0; ; attempt++) {
        const plan = await rpc.call("planConnection", { client, action });
        if (plan.changes.length === 0) {
          const result = { written: [], backups: [], manual: [] };
          return { client, kind: "done", result, warnings: [], nothing: true };
        }
        try {
          const result = await rpc.call("applyConnection", { token: plan.token });
          return { client, kind: "done", result, warnings: plan.warnings, nothing: false };
        } catch (error) {
          if (!(error instanceof RpcError && error.code === "config_changed") || attempt > 0)
            throw error;
        }
      }
    } catch (error) {
      return { client, kind: "failed", error };
    }
  };

  /** Runs the clients one after the other; one that fails doesn't stop the next. */
  const run = async (action: Action, clients: readonly Client[]) => {
    setReview({ kind: "closed" });
    const outcomes: Outcome[] = [];
    try {
      for (const client of clients) {
        setStep({ kind: "working", action, client });
        outcomes.push(await runOne(client, action));
      }
    } finally {
      setStep({ kind: "finished", action, outcomes });
      refresh("jobStatus", "claudeStatus");
    }
  };

  const toggleReview = async () => {
    if (review.kind !== "closed") {
      setReview({ kind: "closed" });
      return;
    }
    setReview({ kind: "loading" });
    try {
      const plans = [];
      for (const client of toConnect) {
        plans.push({
          client,
          plan: await rpc.call("planConnection", { client, action: "connect" }),
        });
      }
      setReview({ kind: "open", plans });
    } catch (error) {
      setReview({ kind: "failed", error });
    }
  };

  const lead = !known
    ? "Checking…"
    : allConnected
      ? "Every Claude app on this PC shares your memory. A new Claude Code session starts with a briefing and is summarized when it ends; Claude Desktop chats can read and save your memory. Kepler is the kepler@kepler plugin in Claude Code's /plugin menu."
      : "Give Claude your memory in one click. Kepler connects every Claude app on this PC, backs up anything it changes, and you can disconnect any time.";

  return (
    <Section id="claude" bare={bare}>
      <p className={styles.lead}>{lead}</p>

      {known && (
        <ul className={styles.clients}>
          {CLIENTS.map((client) => {
            const state = states[client] as ConnectionState;
            // Codex is listed only when it is on this PC or has something of Kepler's.
            if (client === "codex" && !present.codex && state === "not_connected") return null;
            // Something of Kepler's is wired into it: show that even if the app itself has gone.
            const shown = present[client] || state !== "not_connected" ? state : "missing";
            return (
              <li key={client} className={styles.client}>
                <span className={styles.clientName}>{NAMES[client]}</span>
                <span className={styles.state} data-state={shown}>
                  {STATES[shown]}
                </span>
                {client === "codex" && state !== "connected" ? (
                  <button
                    type="button"
                    className={controls.button}
                    disabled={working}
                    onClick={() => run("connect", ["codex"])}
                    aria-label="Connect Codex"
                  >
                    {state === "out_of_date" ? "Reconnect" : "Connect"}
                  </button>
                ) : state !== "not_connected" ? (
                  <button
                    type="button"
                    className={controls.button}
                    disabled={working}
                    onClick={() => run("disconnect", [client])}
                    aria-label={`Disconnect ${NAMES[client]}`}
                  >
                    Disconnect
                  </button>
                ) : (
                  <span />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {known && !present["claude-code"] && !working && (
        <FindClaudeCode alone={toConnect.length === 0} />
      )}

      {known && !anyPresent && (
        <p className={styles.text}>
          Install Claude Code or Claude Desktop, start it once, then come back here.
        </p>
      )}

      {known && toConnect.length > 0 && (
        <div className={styles.actions}>
          <button
            type="button"
            className={controls.primary}
            disabled={working}
            aria-busy={working && step.action === "connect"}
            onClick={() => run("connect", toConnect)}
          >
            {working && step.action === "connect" ? "Connecting…" : "Connect to Claude"}
          </button>
          <button
            type="button"
            className={controls.button}
            disabled={working}
            aria-expanded={review.kind !== "closed"}
            onClick={toggleReview}
          >
            Review the changes
          </button>
        </div>
      )}

      {working && (
        <p className={styles.result} role="status">
          {step.action === "connect"
            ? step.client === "claude-code"
              ? "Installing Kepler's plugin in Claude Code. This takes a few seconds."
              : `Adding Kepler to ${NAMES[step.client]}.`
            : `Taking Kepler out of ${NAMES[step.client]}.`}
        </p>
      )}

      {!working && review.kind === "loading" && (
        <p className={styles.result}>Reading Claude's config…</p>
      )}
      {!working && review.kind === "failed" && <ErrorText error={review.error} />}
      {!working && review.kind === "open" && (
        <div className={styles.plan}>
          <p className={styles.text}>
            Connecting makes these changes. Every file is backed up first.
          </p>
          {review.plans.map(({ client, plan }) => (
            <div key={client} className={styles.block}>
              {plan.changes.length === 0 && (
                <p className={styles.text}>{`Nothing to change for ${NAMES[client]}.`}</p>
              )}
              {plan.changes.map((change) => (
                <div key={`${change.path}\n${change.label}`} className={styles.change}>
                  <p className={styles.changeLabel}>{change.label}</p>
                  <p className={styles.changePath}>{change.path}</p>
                  <Diff text={change.diff} />
                </div>
              ))}
              <ManualCommands commands={plan.manual} action="connect" />
              <Notices items={plan.warnings} />
            </div>
          ))}
        </div>
      )}

      {step.kind === "finished" && (
        <div className={styles.block} role="status">
          {step.outcomes.map((o) =>
            o.kind === "done" ? (
              <div key={o.client}>
                <p className={styles.text}>{doneText(o.client, step.action, o.nothing)}</p>
                <ManualCommands commands={o.result.manual} action={step.action} />
                <Notices items={o.warnings} />
              </div>
            ) : (
              <div key={o.client}>
                <p className={styles.text}>{`${NAMES[o.client]}:`}</p>
                <ErrorText
                  error={o.error}
                  stillRunning={`${step.action === "connect" ? "Connecting" : "Disconnecting"} ${NAMES[o.client]} may still be running. The status above updates when it's done.`}
                />
              </div>
            ),
          )}
        </div>
      )}
    </Section>
  );
}
