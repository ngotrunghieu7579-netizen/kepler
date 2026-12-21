import type { ConnectionStatus } from "@kepler/backend/protocol";
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import { AGENT_INFO, agentName, CLAUDE_AGENT, CONNECT_CLIENTS } from "../../data/agents";
import {
  type ConnectStore,
  claudeCodeUnfound,
  connectActions,
  getConnectStore,
  installedToConnect,
  useConnect,
} from "../../data/connect";
import {
  ACTION_LABELS,
  CLIENT_NAMES,
  CONNECT_LABELS,
  type ConnectClient,
  gainText,
  RESTART_LABELS,
  SECTION_TEXT,
  STATUS_TEXT,
} from "../../data/connect-copy";
import { useRefreshSettings } from "../../data/queries";
import { rpc } from "../../host";
import {
  AbsentFold,
  AgentMenu,
  Connected,
  ExplainPopover,
  JoinedBanner,
  MarkTile,
  type MenuItem,
  NoteButtons,
  NoteLine,
} from "./AgentList";
import styles from "./AgentList.module.css";
import {
  agentCount,
  claudeSummary,
  connectedAgentCount,
  groupRows,
  type Shown,
} from "./claude-group";
import {
  clientRow,
  clientStatus,
  failureNote,
  joinedClients,
  joinedNext,
  type RowLines,
  SHORT_FAILURE,
} from "./connect-notes";
import { ErrorText, Section } from "./Section";
import settings from "./settings.module.css";
import { TopicPermissionRow } from "./TopicPermissionRow";

// Settings → Connected agents (and first run's Connect step), on the one connect store (area 1,
// part 2): no button until presence is known; one list with a row per agent on this PC (its bare
// mark, name, a line only for a step, a failure or an update left behind, and one control: Connect,
// Reconnect, a failure's button, or Connected with a ⋯ menu for Check again, Restart and
// Disconnect); a failure is the mark with a red dot and a short reason (the sentence is its
// tooltip); the agents that aren't here folded into one row ("N not on this PC");
// "Connect all N" when two or more can be connected; a banner when a run connects something; and
// "What does connecting change?" as a popover of plain sentences.
// Nothing here ever shows a back-end message for a connect call: every failure is a code, and its
// words are in data/connect-copy.ts.

function shownState(status: ConnectionStatus, client: ConnectClient): Shown {
  const s = clientStatus(status, client);
  // Something of Kepler's is wired into it: show that even if the agent itself has gone.
  return s.present || s.state !== "not_connected" ? s.state : "missing";
}

/** Needs a look first, then to connect, then what is going on, and the connected last. */
function rowRank(shown: Shown, lines: RowLines): number {
  if (lines.primary?.tone === "progress") return 2;
  if (shown === "out_of_date" || lines.primary?.tone === "failed") return 0;
  return shown === "connected" ? 3 : 1;
}

/**
 * The run whose banner the person has seen and then left (the section unmounted): it stays until
 * the next run or until they leave, so it doesn't greet them again. Kept with the store it came
 * from, so a new store (the tests') starts clean.
 */
let seen: { store: ConnectStore; key: string } | null = null;
/** Sections mounted now: React's own unmount-and-mount in development isn't leaving. */
let mounted = 0;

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
 * Connect your agents: one section and one list for every agent on this PC. Settings and
 * first-run setup both show it; `bare` drops the section heading for setup, `firstRun` words the
 * "What does connecting change?" answer for setup.
 */
export function AgentsSection({ bare, firstRun }: { bare?: boolean; firstRun?: boolean }) {
  const snap = useConnect();
  const actions = connectActions();
  const refresh = useRefreshSettings();
  const { locate, error: locateError } = useLocate();
  const { status, statusError, checking, run, connectFailure, busy, repairing } = snap;
  const rowsId = useId();
  const [showAbsent, setShowAbsent] = useState(false);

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

  // "Connect all N": every agent on this PC that isn't connected (Claude Code only once Kepler can
  // find it). Nothing before the status is known; nothing to tap for just one (its row has Connect).
  const toConnect = installedToConnect(status);
  const runningClients =
    run?.state === "running" && run.kind === "connect" ? run.clients.map((c) => c.client) : [];
  /** The top button's own run: more than one agent going at once. */
  const allRunning = runningClients.length > 1;
  const showPrimary = status !== null && (toConnect.length >= 2 || allRunning);
  const codeMissing = status !== null && !status.claudeCode.present;
  const runSaysNotFound = run?.clients.some(
    (c) => c.client === "claude-code" && c.failure?.code === "claude_not_found",
  );
  // Claude Code isn't on this PC at all: the list folds it away, so one message under it has
  // Locate (CF-39). When only its program is missing (its folder is here), its own row says so,
  // before any run, and has Locate (first run's summaries line has its own, CF-14).
  const showLocate = codeMissing && !runSaysNotFound;

  const present = status ? CONNECT_CLIENTS.filter((c) => shownState(status, c) !== "missing") : [];
  const absent = status ? CONNECT_CLIENTS.filter((c) => shownState(status, c) === "missing") : [];
  // Agents as a person sees them: both Claude apps are Claude, connected when either is.
  const connectedCount = status
    ? connectedAgentCount(present.map((client) => ({ client, shown: shownState(status, client) })))
    : 0;

  // The run just ended and no status read has answered since: its lines show as they are.
  const runJustEnded = snap.runUnconfirmed;
  const store = getConnectStore();
  const runKey = run ? `${run.id}:${run.startedAt}` : null;
  const left = seen !== null && seen.store === store && seen.key === runKey;
  const joined = left ? [] : joinedClients(snap);
  // Leaving with the banner showing is what dismisses it (not an unmount that React makes and undoes).
  const bannerFor = useRef<{ store: ConnectStore; key: string } | null>(null);
  bannerFor.current = joined.length > 0 && runKey !== null ? { store, key: runKey } : null;
  useEffect(() => {
    mounted++;
    return () => {
      mounted--;
      const shown = bannerFor.current;
      if (shown) {
        queueMicrotask(() => {
          if (mounted === 0) seen = shown;
        });
      }
    };
  }, []);
  const joinedNames = joined.map((c) => c.client);
  const next = joinedNext(joined, status?.claudeDesktop.running === true);
  const backedUp =
    (run?.state === "done" &&
      run.kind === "connect" &&
      run.clients.some((c) => c.state === "connected" && c.backupFolders.length > 0)) ||
    (snap.disconnect?.kind === "done" && snap.disconnect.backupFolders.length > 0);

  // ---- Motion: lines swap only after the list has first been drawn; a check draws once, when it just connected ----
  const armed = useRef(false);
  useEffect(() => {
    if (status) armed.current = true;
  }, [status]);

  // ---- Focus: the result's action, else the banner or the primary button, never <body> ----
  const root = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  /** The control that last had focus here: focus is brought back only when it went away. */
  const lastFocused = useRef<Element | null>(null);
  /** The row the last focused control was in: its Connect goes while it works, but its line stays. */
  const lastRow = useRef<string | null>(null);
  const onFocus = (e: FocusEvent) => {
    hadFocus.current = true;
    lastFocused.current = e.target;
    lastRow.current =
      (e.target as Element).closest("[data-client]")?.getAttribute("data-client") ?? null;
  };
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && !root.current?.contains(next)) hadFocus.current = false;
    // A press on plain space closed "What does connecting change?" with focus in it: that was the
    // person's doing, so focus isn't brought back when the popover goes.
    if (!next && (e.target as Element).closest?.("[data-explain]")) hadFocus.current = false;
  };
  /** The clients whose thing ended last (a run's, a Disconnect's, a restart's); null: the tap. */
  const lastEnded = useRef<readonly ConnectClient[] | null>(null);
  /**
   * Focus after something ended: the first action in the rows of what ended, else the result line
   * of such a row, else the banner (a run that connected), else the primary button.
   */
  const focusResult = () => {
    const el = root.current;
    if (!el) return;
    // The rows of what ended; failing that, the row focus was in; failing that, the whole section.
    const ids = lastEnded.current ?? (lastRow.current ? [lastRow.current] : []);
    const rows = ids
      .map((c) => el.querySelector<HTMLElement>(`[data-client="${c}"]`))
      .filter((r): r is HTMLElement => r !== null);
    const scopes = rows.length > 0 ? rows : [el];
    const action = scopes
      .map((r) => r.querySelector<HTMLElement>("[data-result-action]"))
      .find((a) => a !== null);
    const lineRow = rows.find((r) => r.querySelector("[data-result-line]"));
    const target =
      action ??
      lineRow?.querySelector<HTMLElement>("[data-result-line]") ??
      el.querySelector<HTMLElement>("[data-banner-line]") ??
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
      if (ours) focusResult();
      lastEnded.current = null;
      if (ours) return;
    }
    // A focused control that went away (Connect once everything is connected, the ⋯ menu once
    // done) leaves focus on <body>: bring it back here.
    if (lost) focusResult();
  });

  const tap = () => {
    if (!busy && toConnect.length > 0) void actions.connectAll(toConnect);
  };
  // A failed tap shows where it was made: on the row when it named one agent, else under the head.
  // Try again repeats exactly that tap's agents.
  const tapClients = snap.connectFailureClients;
  const tapCard = connectFailure !== null && tapClients?.length === 1 ? tapClients[0] : null;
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

  // ---- The rows ----
  interface RowData {
    client: ConnectClient;
    shown: Shown;
    lines: RowLines;
  }
  const rowData = (client: ConnectClient, shown: Shown): RowData => {
    const lines = clientRow(client, snap, actions, locate, runJustEnded);
    const own = client === tapCard && tapNote ? tapNote : lines.primary;
    return { client, shown, lines: { primary: own, extras: lines.extras } };
  };
  const rows: RowData[] = status
    ? present
        .map((client) => {
          let shown = shownState(status, client);
          // The run says it connected before the status read it starts has answered.
          if (
            runJustEnded &&
            run?.clients.some((c) => c.client === client && c.state === "connected")
          )
            shown = "connected";
          return rowData(client, shown);
        })
        .sort((a, b) => rowRank(a.shown, a.lines) - rowRank(b.shown, b.lines))
    : [];
  // A check draws itself once, as its row comes to say Connected (the run says it before the
  // status does, so the rows decide, not the status).
  const connectedKey = status
    ? rows
        .filter((r) => r.shown === "connected")
        .map((r) => r.client)
        .sort()
        .join()
    : null;
  const before = useRef<string | null>(null);
  const [fresh, setFresh] = useState<readonly ConnectClient[]>([]);
  useEffect(() => {
    if (connectedKey === null) return;
    const now = connectedKey === "" ? [] : (connectedKey.split(",") as ConnectClient[]);
    const was = before.current;
    before.current = connectedKey;
    if (was === null) return;
    const old = was === "" ? [] : was.split(",");
    setFresh(now.filter((c) => !old.includes(c)));
  }, [connectedKey]);
  const absentRows: RowData[] = showAbsent
    ? absent.map((client) => rowData(client, "missing"))
    : [];

  /** The ⋯ menu's items for a connected agent. */
  const menuItems = (client: ConnectClient): MenuItem[] => [
    {
      key: "check",
      label: STATUS_TEXT.checkAgain,
      run: () => void actions.refreshStatus(),
    },
    ...(client === "claude-desktop" && status?.claudeDesktop.running
      ? [
          {
            key: "restart",
            label: RESTART_LABELS.restart,
            run: () => void actions.restartDesktop(),
            blocked: busy,
          },
        ]
      : []),
    {
      key: "disconnect",
      label: SECTION_TEXT.disconnect,
      run: () => void actions.disconnect(client),
      blocked: busy,
    },
  ];

  /** A row's one control: what its agent needs next, or the agent's site when it isn't on this PC. */
  const control = ({ client, shown, lines }: RowData) => {
    const name = CLIENT_NAMES[client];
    const note = lines.primary;
    if (note && note.buttons.length > 0) return <NoteButtons buttons={note.buttons} />;
    // A Disconnect going keeps the ⋯ button (so focus stays on it) and drops "Connected".
    const disconnecting = note?.key === "disconnecting";
    if (note?.tone === "progress" && !disconnecting) return null;
    if (shown === "missing")
      return (
        <a
          className={`${controls.secondary} ${styles.linkButton}`}
          href={AGENT_INFO[client].homepage}
          target="_blank"
          rel="noreferrer"
          aria-label={`${SECTION_TEXT.getAgent(name)} (opens in your browser)`}
        >
          {SECTION_TEXT.getAgent(name)}
        </a>
      );
    if (shown === "connected")
      return (
        <>
          {!disconnecting && <Connected draw={fresh.includes(client)} />}
          <AgentMenu name={name} items={menuItems(client)} disabled={disconnecting} />
        </>
      );
    // Kepler can't find claude.exe: connecting could only fail, so the button shows Kepler where.
    // In first run the summaries line below already has Locate (CF-14): no second one here.
    if (client === "claude-code" && status && claudeCodeUnfound(status))
      return bare ? null : (
        <button type="button" className={controls.secondary} onClick={locate}>
          {ACTION_LABELS.locate_claude}
        </button>
      );
    const verb = shown === "out_of_date" ? SECTION_TEXT.reconnect : SECTION_TEXT.connect;
    return (
      <button
        type="button"
        className={controls.secondary}
        aria-disabled={busy || undefined}
        aria-label={`${verb} ${name}`}
        onClick={() => {
          if (!busy) void actions.connectAll([client]);
        }}
      >
        {verb}
      </button>
    );
  };

  /** A row says Claude Code's program is missing (its folder is here): a failure without a run. */
  const unfound = ({ client, shown }: RowData) =>
    client === "claude-code" &&
    shown !== "connected" &&
    status !== null &&
    claudeCodeUnfound(status);

  /**
   * A row's one line, only when something is going on: a note (a step, a failure, a Disconnect's
   * end) or an update left behind. A quiet row has none. A failure shows its short reason with the
   * sentence as a tooltip and, for a screen reader, in full.
   */
  const lineOf = (data: RowData) => {
    const { shown, lines } = data;
    const note = lines.primary;
    const swap = armed.current || undefined;
    if (note) {
      const failed = note.tone === "failed";
      const working = note.tone === "progress";
      const short = failed ? note.short : undefined;
      return (
        <div
          key={`${note.key}:${note.text}`}
          className={styles.line}
          data-tone={note.tone}
          data-swap={swap}
          role={working ? "status" : failed ? "alert" : undefined}
          tabIndex={-1}
          data-result-line
        >
          {working && <span className={styles.spinner} aria-hidden="true" />}
          {short ? (
            <>
              <span className={styles.sr}>{note.text}</span>
              <span aria-hidden="true" title={note.text}>
                {short}
              </span>
            </>
          ) : (
            <span>{note.text}</span>
          )}
        </div>
      );
    }
    if (unfound(data)) {
      return (
        <div key="unfound" className={styles.line} data-tone="failed" data-swap={swap}>
          <span className={styles.sr}>{SECTION_TEXT.programNotFound}</span>
          <span aria-hidden="true" title={SECTION_TEXT.programNotFound}>
            {SHORT_FAILURE.claude_not_found}
          </span>
        </div>
      );
    }
    if (shown === "out_of_date") {
      return (
        <div key="out-of-date" className={styles.line} data-tone="warn" data-swap={swap}>
          <span className={styles.ring} aria-hidden="true" />
          <span>{SECTION_TEXT.needsReconnect}</span>
        </div>
      );
    }
    return null;
  };

  const failedRow = (data: RowData) => data.lines.primary?.tone === "failed" || unfound(data);

  /** One agent's row; `nested` draws a Claude app under the Claude row, without a mark of its own. */
  const row = (data: RowData, nested = false) => (
    <li
      key={data.client}
      className={styles.row}
      data-client={data.client}
      data-shown={data.shown}
      data-nested={nested || undefined}
    >
      {!nested && <MarkTile client={data.client} failed={failedRow(data)} />}
      <div className={styles.meta}>
        <div className={styles.name} title={gainText(data.client)}>
          {CLIENT_NAMES[data.client]}
        </div>
        {lineOf(data) ??
          (!bare && data.shown !== "missing" ? (
            <span className={styles.capability}>{gainText(data.client)}</span>
          ) : null)}
      </div>
      <div className={styles.right}>{control(data)}</div>
      <div className={styles.extras} aria-live="polite" data-notes>
        {data.lines.extras.map((note) => (
          <NoteLine key={note.key} note={note} />
        ))}
      </div>
    </li>
  );

  /**
   * Claude: one agent, with a row under it for each Claude app on this PC. Each app keeps its own
   * control, line and data-client (focus finds its row by it); the head says which are connected.
   */
  const claudeGroup = (apps: RowData[]) => {
    const failed = apps.some(failedRow);
    return (
      <li key="claude" className={`${styles.row} ${styles.group}`} data-agent="claude">
        <div className={styles.groupHead}>
          <MarkTile client="claude-code" failed={failed} />
          <div className={styles.meta}>
            <div className={styles.name}>{CLAUDE_AGENT}</div>
            <span className={styles.capability} data-claude-summary>
              {claudeSummary(apps)}
            </span>
          </div>
        </div>
        <ul className={styles.rows} aria-label={`${CLAUDE_AGENT} apps`}>
          {apps.map((data) => row(data, true))}
        </ul>
      </li>
    );
  };

  return (
    <Section
      id="agents"
      bare={bare}
      description="Choose which agents can save sessions and use your project memories."
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be brought back when a focused control goes away */}
      <div ref={root} className={settings.connect} tabIndex={-1} onFocus={onFocus} onBlur={onBlur}>
        {!status && !statusError && (
          <p className={settings.result} role="status">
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
          <p className={settings.result} role="status">
            {STATUS_TEXT.repairing}
          </p>
        )}

        {status && (
          <>
            <JoinedBanner clients={joinedNames} next={next} />
            <div className={styles.head}>
              <p className={styles.count}>
                {SECTION_TEXT.onThisPc(agentCount(present), connectedCount)}
              </p>
              {showPrimary && (
                <button
                  type="button"
                  className={controls.primary}
                  data-primary
                  aria-disabled={busy || undefined}
                  aria-busy={allRunning || undefined}
                  onClick={tap}
                >
                  {allRunning
                    ? CONNECT_LABELS.working
                    : agentCount(toConnect) === 1 && toConnect[0]
                      ? `${SECTION_TEXT.connect} ${agentName(toConnect[0])}`
                      : SECTION_TEXT.connectAll(agentCount(toConnect))}
                </button>
              )}
            </div>
            {tapNote && tapCard === null && (
              <div className={styles.tapNote} aria-live="polite">
                <NoteLine note={tapNote} />
              </div>
            )}
            <div className={styles.list}>
              <ul id={rowsId} className={styles.rows} aria-label={SECTION_TEXT.listLabel}>
                {groupRows(rows).map((item) =>
                  item.kind === "one" ? row(item.row) : claudeGroup(item.rows),
                )}
                {absentRows.map((data) => row(data))}
              </ul>
              <AbsentFold
                clients={absent}
                expanded={showAbsent}
                listId={rowsId}
                onToggle={() => setShowAbsent((s) => !s)}
              />
            </div>
            {toConnect.length > 0 && <ExplainPopover clients={toConnect} firstRun={firstRun} />}
            {backedUp && <p className={settings.hint}>{SECTION_TEXT.backedUp}</p>}
          </>
        )}

        {/* Claude Code isn't found: one message, with or without Claude Desktop (CF-39). */}
        {showLocate && (
          <div className={settings.block}>
            <p className={settings.text}>
              {status?.claudeDesktop.present ? SECTION_TEXT.codeMissing : SECTION_TEXT.noneFound}
            </p>
            <div className={settings.actions}>
              <button type="button" className={controls.secondary} onClick={locate}>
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
      </div>
      {!bare && (
        <>
          <h3 className={settings.subheading}>Memory organization</h3>
          <TopicPermissionRow />
        </>
      )}
    </Section>
  );
}
