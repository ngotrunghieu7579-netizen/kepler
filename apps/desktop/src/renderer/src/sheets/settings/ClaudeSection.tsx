import { type FocusEvent, useEffect, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import {
  claudeCodeUnfound,
  connectActions,
  oneTap,
  presence,
  useConnect,
} from "../../data/connect";
import {
  ACTION_LABELS,
  CLIENT_NAMES,
  CONNECT_LABELS,
  type ConnectClient,
  SECTION_TEXT,
  STATUS_TEXT,
} from "../../data/connect-copy";
import { useRefreshSettings } from "../../data/queries";
import { rpc } from "../../host";
import { clientNotes, clientStatus, failureNote, type Note } from "./connect-notes";
import { ErrorText, Section } from "./Section";
import { SeeWhatChanges } from "./SeeWhatChanges";
import styles from "./settings.module.css";

// Settings → Claude (and first run's Connect step), on the one connect store (area 1, part 2):
// no button until presence is known; one tap through connectAll(); one progress or result line
// per client, each with at most one thing to do; Restart Claude Desktop only when it is running;
// "See what changes" as a quiet disclosure; Disconnect per client; Codex on its own row button.
// Nothing here ever shows a back-end message for a connect call: every failure is a code, and its
// words are in data/connect-copy.ts.

const APPS: readonly ConnectClient[] = ["claude-code", "claude-desktop"];
const ROWS: readonly ConnectClient[] = ["claude-code", "claude-desktop", "codex"];

/** Opens one of Claude's settings files; main answers a refusal with one sentence to show. */
function OpenFileButton({ label, path, first }: { label: string; path: string; first: boolean }) {
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <button
        type="button"
        className={controls.secondary}
        data-result-action={first || undefined}
        onClick={() => {
          setError(null);
          Promise.resolve()
            .then(() => window.kepler.openConfigFile?.(path))
            .catch(setError);
        }}
      >
        {label}
      </button>
      <ErrorText error={error} />
    </>
  );
}

function NoteLine({ note }: { note: Note }) {
  return (
    <div className={styles.note} data-tone={note.tone}>
      <p className={styles.noteText} tabIndex={-1} data-result-line>
        {note.text}
        {note.paths?.map((path) => (
          <span key={path} className={styles.notePath}>
            {path}
          </span>
        ))}
      </p>
      {note.buttons.length > 0 && (
        <div className={styles.noteActions}>
          {note.buttons.map((b, i) =>
            b.kind === "open_file" ? (
              <OpenFileButton key={b.label} label={b.label} path={b.path} first={i === 0} />
            ) : b.kind === "link" ? (
              <a
                key={b.label}
                className={`${controls.secondary} ${styles.linkButton}`}
                href={b.href}
                target="_blank"
                rel="noreferrer"
                data-result-action={i === 0 || undefined}
              >
                {b.label}
              </a>
            ) : (
              <button
                key={b.label}
                type="button"
                className={controls.secondary}
                aria-disabled={b.blocked || undefined}
                data-result-action={(i === 0 && !b.noAutoFocus) || undefined}
                onClick={() => {
                  if (!b.blocked) b.run();
                }}
              >
                {b.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Show Kepler where claude.exe is, then read the status again (presence comes from it). First run's summaries line uses it too. */
export function useLocate() {
  const refresh = useRefreshSettings();
  const [error, setError] = useState<unknown>(null);
  const locate = async () => {
    setError(null);
    try {
      const path = await window.kepler.pickClaudeExe();
      if (!path) return;
      await rpc.call("setClaudePath", { path });
      await connectActions().refreshStatus();
      refresh("claudeStatus", "jobStatus");
    } catch (e) {
      setError(e);
    }
  };
  return { locate: () => void locate(), error };
}

/**
 * Connect to Claude: one section and one button for every Claude app on this PC. Settings and
 * first-run setup both show it; `bare` drops the section heading for setup.
 */
export function ClaudeSection({ bare }: { bare?: boolean }) {
  const snap = useConnect();
  const actions = connectActions();
  const refresh = useRefreshSettings();
  const { locate, error: locateError } = useLocate();
  const { status, statusError, checking, run, connectFailure, busy, repairing } = snap;

  // The Claude apps' other readers (first run's Next, Summaries) still use jobStatus and
  // claudeStatus: read them again whenever the store's status changes after the first.
  // (useRefreshSettings gives a new function each render: hold it, so only `status` triggers this.)
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const firstStatus = useRef(true);
  useEffect(() => {
    if (!status) return;
    if (firstStatus.current) {
      firstStatus.current = false;
      return;
    }
    refreshRef.current("jobStatus", "claudeStatus");
  }, [status]);

  // The same decision as the chip, Activity and Ctrl+K (B-M1): when Kepler can't find Claude Code,
  // Connect covers Claude Desktop alone, or, with nothing else to connect, Locate is the primary.
  const one = oneTap(status);
  const action = one && one.kind !== "locate" ? one.kind : null;
  const tapTo = one && one.kind !== "locate" ? one.clients : undefined;
  const appsRunning =
    run?.state === "running" &&
    run.kind === "connect" &&
    run.clients.some((c) => c.client !== "codex");
  const codexRunning =
    run?.state === "running" &&
    run.kind === "connect" &&
    run.clients.every((c) => c.client === "codex");
  const showPrimary = status !== null && (action !== null || appsRunning);
  const label = appsRunning
    ? CONNECT_LABELS.working
    : action === "reconnect"
      ? CONNECT_LABELS.reconnect
      : CONNECT_LABELS.connect;
  const toPlan = status
    ? APPS.filter((c) => {
        const s = clientStatus(status, c);
        return s.present && s.state !== "connected" && (!tapTo || tapTo.includes(c));
      })
    : [];
  const present = APPS.filter((c) => presence(status, c));
  const allConnected =
    status !== null &&
    present.length > 0 &&
    present.every((c) => clientStatus(status, c).state === "connected");
  const codeMissing = status !== null && !status.claudeCode.present;
  // Its folder is here but not its program: the same message and Locate, before any run (the
  // chip's "Kepler can't find Claude Code" opens this section without one). First run's summaries
  // line already says so with its own Locate (CF-14).
  const codeUnfound = !bare && status !== null && claudeCodeUnfound(status);
  // The lead never promises what a row contradicts: briefings while Git for Windows is missing,
  // or Claude Code sessions when only Claude Desktop is on this PC.
  const lead = !allConnected
    ? SECTION_TEXT.lead
    : codeMissing
      ? SECTION_TEXT.allConnectedDesktop
      : status?.claudeCode.gitBash === false
        ? SECTION_TEXT.allConnectedShort
        : SECTION_TEXT.allConnected;
  const runSaysNotFound = run?.clients.some(
    (c) => c.client === "claude-code" && c.failure?.code === "claude_not_found",
  );

  // ---- Focus: the result's action, else the primary button, never <body> ----
  const root = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  /** The control that last had focus here: focus is brought back only when it went away. */
  const lastFocused = useRef<Element | null>(null);
  const onFocus = (e: FocusEvent) => {
    hadFocus.current = true;
    lastFocused.current = e.target;
  };
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && !root.current?.contains(next)) hadFocus.current = false;
  };
  /** The clients whose thing ended last (a run's, a Disconnect's, a restart's); null: the tap. */
  const lastEnded = useRef<readonly ConnectClient[] | null>(null);
  /**
   * Focus after something ended: the first action in the rows of what ended (one that may take
   * focus: never Restart Claude Desktop), else the result line of the row with something left to
   * do (Restart is then one Tab away), else that row's first line; else the primary button.
   */
  const focusResult = () => {
    const el = root.current;
    if (!el) return;
    const rows = (lastEnded.current ?? [])
      .map((c) => el.querySelector<HTMLElement>(`[data-client="${c}"]`))
      .filter((r): r is HTMLElement => r !== null);
    const scopes = rows.length > 0 ? rows : [el];
    const action = scopes
      .map((r) => r.querySelector<HTMLElement>("[data-result-action]"))
      .find((a) => a !== null);
    const lineRow =
      rows.find((r) => r.querySelector("[data-notes] button")) ??
      rows.find((r) => r.querySelector("[data-result-line]"));
    const target =
      action ??
      lineRow?.querySelector<HTMLElement>("[data-result-line]") ??
      el.querySelector<HTMLElement>("[data-primary]") ??
      el.querySelector<HTMLElement>("[data-result-line]") ??
      el;
    target.focus({ preventScroll: false });
  };

  // When a run, a Disconnect or a tap ends, and its status has been read again, its action takes
  // focus, if focus was here (or lost) to begin with.
  const endKey =
    run?.state === "done" ? `run:${run.id}:${run.startedAt}` : connectFailure ? "tap" : null;
  const ended = useRef({ key: endKey, disconnect: snap.disconnect, restart: snap.restart });
  const pendingFocus = useRef(false);
  // Something ended since the last commit (a run, a tap, a Disconnect, a restart). Noted in an
  // effect, not during render; it runs before the focus effect below in the same commit.
  useEffect(() => {
    const prev = ended.current;
    ended.current = { key: endKey, disconnect: snap.disconnect, restart: snap.restart };
    let clients: readonly ConnectClient[] | null | undefined;
    if (snap.restart !== null && snap.restart !== prev.restart) clients = ["claude-desktop"];
    else if (snap.disconnect !== null && snap.disconnect !== prev.disconnect)
      clients = [snap.disconnect.client];
    else if (endKey?.startsWith("run:") && endKey !== prev.key)
      clients = run?.clients.map((c) => c.client) ?? null;
    else if (endKey !== null && endKey !== prev.key) clients = snap.connectFailureClients;
    if (clients === undefined) return;
    lastEnded.current = clients;
    pendingFocus.current = true;
  }, [endKey, snap.disconnect, snap.restart, snap.connectFailureClients, run]);
  // The run just ended and no status read has answered since: its lines show as they are.
  const runJustEnded = snap.runUnconfirmed;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const active = document.activeElement;
    const onBody = active === null || active === document.body;
    // Focus fell to <body> because the control that had it here was removed, not because the
    // person moved it away (a click on empty space keeps the control in the page).
    const lost = onBody && hadFocus.current && lastFocused.current?.isConnected === false;
    const ours = lost || (active !== null && el.contains(active));
    if (pendingFocus.current && !checking) {
      pendingFocus.current = false;
      if (ours) {
        focusResult();
        return;
      }
    }
    // A focused control that went away (Connect once everything is connected, Disconnect once
    // done) leaves focus on <body>: bring it back here.
    if (lost) focusResult();
  });

  const tap = () => {
    if (!busy) void actions.connectAll(tapTo);
  };
  // A failed tap shows where it was made (Codex's under its row), and Try again repeats exactly
  // that tap's clients: never the Claude apps instead of Codex.
  const tapClients = snap.connectFailureClients;
  const codexTapFailed =
    connectFailure !== null && tapClients?.length === 1 && tapClients[0] === "codex";
  const tapNote = connectFailure
    ? failureNote("tap", connectFailure, {
        tryAgain: () => {
          if (!busy) void actions.connectAll(tapClients ?? undefined);
        },
        checkAgain: () => void actions.refreshStatus(),
        locate,
        busy,
      })
    : null;

  return (
    <Section id="claude" bare={bare}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be brought back when a focused control goes away */}
      <div ref={root} className={styles.connect} tabIndex={-1} onFocus={onFocus} onBlur={onBlur}>
        <p className={styles.lead}>{lead}</p>

        {!status && !statusError && (
          <p className={styles.result} role="status">
            {STATUS_TEXT.checking}
          </p>
        )}
        {statusError && (
          <div className={styles.note} data-tone="failed">
            <p className={`${styles.noteText} ${controls.error}`} role="alert">
              {STATUS_TEXT.failed}
            </p>
            <div className={styles.noteActions}>
              <button
                type="button"
                className={controls.secondary}
                data-result-action
                onClick={() => void actions.refreshStatus()}
              >
                {STATUS_TEXT.tryAgain}
              </button>
            </div>
          </div>
        )}
        {repairing && (
          <p className={styles.result} role="status">
            {STATUS_TEXT.repairing}
          </p>
        )}

        {status && (
          <ul className={styles.clients}>
            {ROWS.map((client) => {
              const s = clientStatus(status, client);
              const inRun = run?.clients.some((c) => c.client === client) ?? false;
              // Codex is listed only when it is on this PC or has something of Kepler's.
              if (client === "codex" && !s.present && s.state === "not_connected" && !inRun)
                return null;
              // Something of Kepler's is wired into it: show that even if the app itself has gone.
              const shown = s.present || s.state !== "not_connected" ? s.state : "missing";
              const notes = [
                ...(client === "codex" && codexTapFailed && tapNote ? [tapNote] : []),
                ...clientNotes(client, snap, actions, locate, runJustEnded),
              ];
              return (
                <li key={client} className={styles.client} data-client={client}>
                  <span className={styles.clientName}>{CLIENT_NAMES[client]}</span>
                  <span className={styles.state} data-state={shown}>
                    {SECTION_TEXT.states[shown]}
                  </span>
                  {client === "codex" && s.present && s.state !== "connected" ? (
                    <button
                      type="button"
                      className={controls.button}
                      aria-disabled={busy || undefined}
                      onClick={() => {
                        if (!busy) void actions.connectAll(["codex"]);
                      }}
                    >
                      {codexRunning
                        ? CONNECT_LABELS.working
                        : s.state === "out_of_date"
                          ? SECTION_TEXT.reconnectCodex
                          : SECTION_TEXT.connectCodex}
                    </button>
                  ) : s.state !== "not_connected" ? (
                    <button
                      type="button"
                      className={controls.button}
                      aria-disabled={busy || undefined}
                      aria-label={`${SECTION_TEXT.disconnect} ${CLIENT_NAMES[client]}`}
                      onClick={() => {
                        if (!busy) void actions.disconnect(client);
                      }}
                    >
                      {SECTION_TEXT.disconnect}
                    </button>
                  ) : (
                    <span />
                  )}
                  <div className={styles.clientNotes} aria-live="polite" data-notes>
                    {notes.map((note) => (
                      <NoteLine key={note.key} note={note} />
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Claude Code isn't found: one message, with or without Claude Desktop (CF-39). */}
        {(codeMissing || codeUnfound) && !runSaysNotFound && (
          <div className={styles.block}>
            <p className={styles.text}>
              {codeUnfound || status?.claudeDesktop.present
                ? SECTION_TEXT.codeMissing
                : SECTION_TEXT.noneFound}
            </p>
            <div className={styles.actions}>
              <button
                type="button"
                className={showPrimary ? controls.secondary : controls.primary}
                onClick={locate}
              >
                {ACTION_LABELS.locate_claude}
              </button>
              <button
                type="button"
                className={controls.button}
                onClick={() => void actions.refreshStatus()}
              >
                {STATUS_TEXT.checkAgain}
              </button>
            </div>
          </div>
        )}
        <ErrorText error={locateError} />

        {showPrimary && (
          <div className={styles.actions}>
            <button
              type="button"
              className={controls.primary}
              data-primary
              aria-disabled={busy || undefined}
              aria-busy={appsRunning || undefined}
              onClick={tap}
            >
              {label}
            </button>
          </div>
        )}
        {tapNote && !codexTapFailed && (
          <div className={styles.block} aria-live="polite">
            <NoteLine note={tapNote} />
          </div>
        )}
        {showPrimary && !busy && toPlan.length > 0 && <SeeWhatChanges clients={toPlan} />}
      </div>
    </Section>
  );
}
