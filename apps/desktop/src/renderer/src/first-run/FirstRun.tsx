import type { ConnectionStatus } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { useKeepFocus } from "../components/keep-focus";
import { Logo } from "../components/Logo";
import { presence, useConnect } from "../data/connect";
import { ACTION_LABELS, CLIENT_NAMES, type ConnectClient } from "../data/connect-copy";
import { useHostMutation } from "../data/mutations";
import { platformWords } from "../data/platform";
import {
  useClaudeStatus,
  useImportStatus,
  useModelStatus,
  useRefreshSettings,
  useSummaryModel,
} from "../data/queries";
import { rpc } from "../host";
import { SETTINGS } from "../palette/commands";
import { errorSentence } from "../rpc";
import { ClaudeSection, useLocate } from "../sheets/settings/ClaudeSection";
import { clientStatus } from "../sheets/settings/connect-notes";
import { DesktopInstructionsSection } from "../sheets/settings/DesktopInstructionsSection";
import { SearchModelSection } from "../sheets/settings/SearchModelSection";
import { ErrorText, plural } from "../sheets/settings/Section";
import { useAppInfo } from "../sheets/settings/useAppInfo";
import { type FirstRunState, useAppState } from "../state/app-state";
import styles from "./FirstRun.module.css";
import { STEP_TITLES, stepsFor } from "./steps";

/**
 * Asks once, when the app opens, whether setup was done, and starts it if not. Whether the import
 * ran is decided here and then kept for the whole run: Summarize sets `auto_summarize_since`
 * itself, and a hook may set it too, so the step must not appear or vanish halfway.
 * If it can't be asked (no preload, the back end down), setup is not shown.
 */
export function FirstRunGate() {
  const [, dispatch] = useAppState();
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (await window.kepler.getFirstRunDone()) return;
        const imported = await rpc.call("importStatus", {}).catch(() => null);
        if (alive)
          dispatch({ type: "startFirstRun", importStep: imported?.autoSummarizeSince === null });
      } catch {
        // Not knowing whether setup was done is not a reason to put it in front of the window.
      }
    })();
    return () => {
      alive = false;
    };
  }, [dispatch]);
  return null;
}

/** First-run setup: one centred dialog over the inert window, one step at a time, each skippable. */
export function FirstRun() {
  const [state] = useAppState();
  if (!state.firstRun) return null;
  return <Setup run={state.firstRun} />;
}

/** The words a person reads for "where in Settings": "Settings, under Connections". */
const inSettings = (section: string) =>
  `Settings, under ${SETTINGS.find((s) => s.section === section)?.title ?? section}`;

/** "Claude Code", "Claude Code and Codex", "Claude Code, Claude Desktop and Codex". */
function names(clients: readonly ConnectClient[]): string {
  const all = clients.map((c) => CLIENT_NAMES[c]);
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

const CLIENTS: readonly ConnectClient[] = ["claude-code", "claude-desktop", "codex"];

function Setup({ run }: { run: FirstRunState }) {
  const [, dispatch] = useAppState();
  const { status, statusError } = useConnect();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const steps = stepsFor(run);
  const { step } = run;

  // Whether Claude Code is on this PC decides the Import step; the reducer takes it only before
  // that step, so nothing comes or goes under the person.
  const codePresent = status?.claudeCode.present;
  useEffect(() => {
    if (codePresent !== undefined) dispatch({ type: "firstRunClaudeCode", present: codePresent });
  }, [codePresent, dispatch]);

  // Each step announces itself: focus goes to its heading.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `step` is what moves focus
  useEffect(() => heading.current?.focus(), [step]);

  const next = () => dispatch({ type: "firstRunNext" });
  const back = steps.indexOf(step) > 0 ? () => dispatch({ type: "firstRunBack" }) : undefined;
  const close = () => dispatch({ type: "endFirstRun" });
  /** Skip setup and Done: recorded, so it isn't shown again. If it can't be, say so (CF-23). */
  const finish = async () => {
    setSaving(true);
    try {
      await window.kepler.setFirstRunDone();
      close();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  // Until the status says whether Claude Code is here, the count may still change: keep its place.
  const countKnown = run.claudeCode !== null || statusError;
  const frame: FrameProps = { next, back, finish, saving, failed };
  return (
    <div className={styles.backdrop}>
      <div className={styles.card} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={styles.head}>
          <p className={styles.progress} data-pending={countKnown ? undefined : ""}>
            {`Step ${steps.indexOf(step) + 1} of ${steps.length}`}
          </p>
          {/* The one h1 while setup shows: everything under the dialog is inert. */}
          <h1 id={titleId} ref={heading} className={styles.title} tabIndex={-1}>
            {STEP_TITLES[step]}
          </h1>
        </div>
        {step === "claude" && <Connect {...frame} />}
        {step === "search" && <Search {...frame} />}
        {step === "import" && <Import {...frame} />}
        {step === "done" && <Done {...frame} run={run} status={status} />}
        {failed && <SaveFailure saving={saving} tryAgain={() => void finish()} close={close} />}
      </div>
    </div>
  );
}

/**
 * Recording setup as done failed (config.json can't be written): one plain sentence that names the
 * file, never the system's text, and Try again or Close. Focus moves to Try again, since the button
 * that was pressed is gone.
 */
function SaveFailure({
  saving,
  tryAgain,
  close,
}: {
  saving: boolean;
  tryAgain: () => void;
  close: () => void;
}) {
  const info = useAppInfo();
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => again.current?.focus(), []);
  const dir = info.data?.dataDir;
  return (
    <div className={styles.failure}>
      <p className={`${styles.status} ${controls.error}`} role="alert">
        Kepler couldn't save that setup is over in its settings file, config.json, so setup will
        show again next time.
      </p>
      {dir && <p className={styles.path}>{`${dir}\\config.json`}</p>}
      <div className={styles.actions}>
        <button type="button" className={controls.button} onClick={close}>
          Close
        </button>
        <button
          ref={again}
          type="button"
          className={controls.primary}
          data-primary
          aria-disabled={saving || undefined}
          onClick={() => {
            if (!saving) tryAgain();
          }}
        >
          Try again
        </button>
      </div>
    </div>
  );
}

interface FrameProps {
  next(): void;
  /** Back to the step before; undefined on the first step. */
  back?: () => void;
  finish(): void;
  saving: boolean;
  /** Recording setup as done failed: the failure box under the step replaces its buttons. */
  failed: boolean;
}

/** What the step says. It scrolls when it is long; the buttons under it stay put. */
function Body({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>;
}

/**
 * The buttons under a step: Skip setup on the left (every step but the last), then Back (every step
 * but the first) and the step's own on the right.
 */
function Footer({
  frame,
  last = false,
  children,
}: {
  frame: FrameProps;
  last?: boolean;
  children: ReactNode;
}) {
  if (frame.failed) return null;
  return (
    <div className={styles.footer}>
      {last ? (
        <span />
      ) : (
        <button
          type="button"
          className={controls.button}
          aria-disabled={frame.saving || undefined}
          onClick={() => {
            if (!frame.saving) frame.finish();
          }}
        >
          Skip setup
        </button>
      )}
      <div className={styles.actions}>
        {frame.back && (
          <button type="button" className={controls.button} onClick={frame.back}>
            Back
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

/** Every Claude app on this PC is connected, and there is at least one. */
function allConnected(status: ConnectionStatus | null): boolean {
  if (!status) return false;
  const apps = (["claude-code", "claude-desktop"] as const).filter((c) => presence(status, c));
  return apps.length > 0 && apps.every((c) => clientStatus(status, c).state === "connected");
}

/**
 * Step 1: the welcome line, then the same Connect section as Settings, then whether Claude Code
 * can write session summaries (the old Summaries step, folded in). Claude Desktop's preferences
 * paragraph follows once it is connected.
 */
function Connect(frame: FrameProps) {
  const { status } = useConnect();
  const connected = allConnected(status);
  return (
    <>
      <Body>
        <div className={styles.welcome}>
          <Logo size={40} />
          <p className={styles.lead}>
            Kepler gives your Claude apps one shared memory. Everything stays on{" "}
            {platformWords().machine}.
          </p>
        </div>
        <ClaudeSection bare />
        {presence(status, "claude-code") === true && <SummariesLine />}
        {status?.claudeDesktop.state === "connected" && (
          <div className={styles.more}>
            <DesktopInstructionsSection bare />
          </div>
        )}
      </Body>
      <Footer frame={frame}>
        <button
          type="button"
          className={connected ? controls.primary : controls.button}
          onClick={frame.next}
        >
          {connected ? "Next" : "Skip"}
        </button>
      </Footer>
    </>
  );
}

const SUMMARIES = {
  checking: "Checking whether Claude Code can write your session summaries…",
  notFound:
    "Kepler can't find Claude Code's program, so it can't write your session summaries yet.",
  ready: "Claude Code is ready to write your session summaries.",
  signedOut:
    "Claude Code isn't signed in, so it can't write your session summaries yet. Sign in to Claude Code, then check again.",
  unknown:
    "Kepler couldn't tell whether Claude Code can write your session summaries. They start once it can.",
} as const;

/**
 * Whether Claude Code can write session summaries: ready, not signed in or can't tell (Check
 * again), or its program not found (Locate claude.exe…, CF-14). Shown only while Claude Code is on
 * this PC (its folder counts): when it isn't, the section above says so and offers Locate. When a
 * run already failed with "can't find Claude Code", that row offers Locate, so the line steps aside.
 */
function SummariesLine() {
  const claude = useClaudeStatus();
  const { run } = useConnect();
  const { locate, error: locateError } = useLocate();
  const checking = claude.isFetching;
  const data = claude.data;
  // Check again goes once the answer is ready, Locate once Claude Code is found: when the button
  // that had focus goes away, focus stays on the line (its text, tabIndex -1), never <body>.
  const holder = useRef<HTMLParagraphElement>(null);
  const focused = useRef<EventTarget | null>(null);
  useEffect(() => {
    const was = focused.current;
    if (!(was instanceof Element) || was.isConnected) return;
    focused.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) holder.current?.focus();
  });
  const runSaysNotFound = run?.clients.some(
    (c) => c.client === "claude-code" && c.failure?.code === "claude_not_found",
  );
  if (data && !data.found && runSaysNotFound) return null;
  const text = claude.isError
    ? SUMMARIES.unknown
    : !data
      ? SUMMARIES.checking
      : !data.found
        ? SUMMARIES.notFound
        : data.signedIn === true
          ? SUMMARIES.ready
          : data.signedIn === false
            ? SUMMARIES.signedOut
            : SUMMARIES.unknown;
  const offerCheck = text === SUMMARIES.signedOut || text === SUMMARIES.unknown;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be kept when the focused button goes away
    <div
      className={styles.summaries}
      data-testid="summaries-line"
      onFocus={(e) => {
        focused.current = e.target;
      }}
    >
      <p ref={holder} className={styles.status} role="status" tabIndex={-1}>
        {text}
      </p>
      {text === SUMMARIES.notFound && (
        <button type="button" className={controls.secondary} onClick={locate}>
          {ACTION_LABELS.locate_claude}
        </button>
      )}
      <ErrorText error={locateError} />
      {offerCheck && (
        <button
          type="button"
          className={controls.secondary}
          aria-disabled={checking || undefined}
          onClick={() => {
            if (!checking) void claude.refetch();
          }}
        >
          Check again
        </button>
      )}
    </div>
  );
}

/** The search model: download it now (about 130 MB) or later from Settings. */
function Search(frame: FrameProps) {
  const model = useModelStatus();
  const ready = model.data === "ok";
  return (
    <>
      <Body>
        <SearchModelSection bare />
      </Body>
      <Footer frame={frame}>
        <button
          type="button"
          className={ready ? controls.primary : controls.button}
          onClick={frame.next}
        >
          {ready ? "Next" : "Skip"}
        </button>
      </Footer>
    </>
  );
}

/** "Found 214 sessions. Summarize the 38 from the last 30 days, …?", in the singular where it is one. */
function importQuestion(found: number, recent: number): string {
  const head = `Found ${plural(found, "session", "sessions")}.`;
  if (recent === 1) {
    return found === 1
      ? `${head} Summarize it in the background?`
      : `${head} Summarize the one from the last 30 days in the background?`;
  }
  return `${head} Summarize the ${recent.toLocaleString()} from the last 30 days, one at a time in the background?`;
}

function Import(frame: FrameProps) {
  const queryClient = useQueryClient();
  const refresh = useRefreshSettings();
  const status = useImportStatus();
  const model = useSummaryModel();
  const backlog = useHostMutation("importBacklog");
  const [scan, setScan] = useState<{ state: "scanning" } | { state: "done"; error?: Error }>({
    state: "scanning",
  });
  const started = useRef(false);

  // Copying the transcripts costs nothing (Kepler does it on its own anyway), and the counts below
  // only know the sessions that have been copied.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    rpc
      .call("scanNow", {})
      .then(() => undefined)
      .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
      .then(async (error) => {
        await queryClient.invalidateQueries({ queryKey: ["importStatus"] });
        setScan({ state: "done", error });
      });
  }, [queryClient]);

  const s = status.data;
  // The copy is done but the counts can't be read: say so, with Try again, never "Counting" for
  // good (B-M5). The step's own button still goes on.
  const unreadable = scan.state === "done" && !s && status.isError;
  // Counting until the copy is done and the counts have answered once; a later refetch keeps the
  // counts on screen (CF-33).
  const counting = !unreadable && (scan.state === "scanning" || !s);
  // Try again gives way to the counts: focus goes to them, never <body>.
  const keep = useKeepFocus<HTMLParagraphElement>();
  const found = s?.sessionsImported ?? 0;
  const recent = s?.backlog ?? 0;
  const queuing = backlog.isPending;
  /** The counts are in and there is something to summarize: Not now or Summarize. */
  const asking = !counting && recent > 0;

  return (
    <>
      <Body>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be kept when Try again goes away */}
        <div className={styles.watch} onFocus={keep.onFocus}>
          {counting ? (
            <p className={styles.status} role="status">
              Counting your Claude Code sessions…
            </p>
          ) : unreadable ? (
            <>
              <p className={`${styles.lead} ${styles.holder}`} role="alert" tabIndex={-1}>
                {`Kepler couldn't count your Claude Code sessions. ${errorSentence(status.error)}`}
              </p>
              <button
                type="button"
                className={controls.secondary}
                aria-disabled={status.isFetching || undefined}
                onClick={() => {
                  if (!status.isFetching) void status.refetch();
                }}
              >
                Try again
              </button>
            </>
          ) : recent > 0 ? (
            <>
              <p ref={keep.holder} className={`${styles.lead} ${styles.holder}`} tabIndex={-1}>
                {importQuestion(found, recent)}
              </p>
              <p className={styles.note}>
                {`Claude Code writes them on your Claude subscription${model.data ? ` with ${model.data.model}` : ""}. Kepler keeps a copy of every session either way, and older ones are summarized when you open them.`}
              </p>
            </>
          ) : (
            <p ref={keep.holder} className={`${styles.lead} ${styles.holder}`} tabIndex={-1}>
              {found === 0
                ? "Found no Claude Code sessions yet. Kepler keeps a copy of new ones as they appear."
                : `Found ${plural(found, "session", "sessions")}. None from the last 30 days need a summary. Kepler keeps a copy of every session, and older ones are summarized when you open them.`}
            </p>
          )}
        </div>
        {scan.state === "done" && (
          <ErrorText
            error={scan.error}
            stillRunning="Copying your sessions may still be running. It finishes in the background, so you can go on."
          />
        )}
        <ErrorText
          error={backlog.error}
          stillRunning="Queuing may still be running. It finishes in the background, so you can go on."
        />
      </Body>
      <Footer frame={frame}>
        {/* One button goes on in every state (Skip while counting, then Not now or Next): the
            same element throughout, so a focused Skip keeps focus when the counts arrive. */}
        <button
          type="button"
          className={counting ? controls.button : asking ? controls.secondary : controls.primary}
          data-primary={(!counting && !asking) || undefined}
          aria-disabled={queuing || undefined}
          onClick={() => {
            if (!queuing) frame.next();
          }}
        >
          {counting ? "Skip" : asking ? "Not now" : "Next"}
        </button>
        {asking && (
          <button
            type="button"
            className={controls.primary}
            data-primary
            aria-disabled={queuing || undefined}
            onClick={() => {
              if (queuing) return;
              backlog.mutate(
                {},
                {
                  onSuccess: frame.next,
                  onSettled: () => refresh("importStatus", "jobStatus"),
                },
              );
            }}
          >
            {queuing ? "Queuing…" : "Summarize"}
          </button>
        )}
      </Footer>
    </>
  );
}

/** What is connected, from the connect status, in one sentence. */
function connectedLine(status: ConnectionStatus | null): string {
  if (!status) {
    return `Kepler couldn't check which Claude apps are connected. ${inSettings("claude")}, shows it.`;
  }
  const here = CLIENTS.filter((c) => presence(status, c));
  const connected = here.filter((c) => clientStatus(status, c).state === "connected");
  if (here.length === 0)
    return `Kepler didn't find Claude Code or Claude Desktop on ${platformWords().machine}.`;
  if (connected.length === 0) return "No Claude app is connected yet.";
  return `${names(connected)} ${connected.length === 1 ? "shares" : "share"} your memory.`;
}

/**
 * The last step, built from the real status (CF-12): what is connected, and each thing that was
 * skipped with where it is in Settings. Done records setup as over.
 */
function Done(frame: FrameProps & { run: FirstRunState; status: ConnectionStatus | null }) {
  const { status, run } = frame;
  const model = useModelStatus();
  const imported = useImportStatus();
  const claude = useClaudeStatus();
  const listId = useId();

  const left: string[] = [];
  if (status) {
    const here = CLIENTS.filter((c) => presence(status, c));
    const notConnected = here.filter((c) => clientStatus(status, c).state !== "connected");
    if (here.length === 0) {
      left.push(`Connect them in ${inSettings("claude")}, once they're installed.`);
    } else if (notConnected.length > 0) {
      left.push(`Connect ${names(notConnected)} in ${inSettings("claude")}.`);
    }
    if (
      status.claudeCode.present &&
      status.claudeCode.state === "connected" &&
      claude.data?.signedIn === false
    ) {
      left.push("Sign in to Claude Code so it can write your session summaries.");
    }
  }
  if (model.data !== undefined && model.data !== "ok") {
    left.push(
      `Download the search model in ${inSettings("search-model")}, so search finds memories by meaning.`,
    );
  }
  const s = imported.data;
  if (stepsFor(run).includes("import") && s && s.autoSummarizeSince === null && s.backlog > 0) {
    left.push(`Summarize your recent Claude Code sessions in ${inSettings("import")}.`);
  }

  return (
    <>
      <Body>
        <p className={styles.status}>{connectedLine(status)}</p>
        {left.length > 0 && (
          <>
            <p id={listId} className={styles.note}>
              Left to do
            </p>
            <ul className={styles.left} aria-labelledby={listId}>
              {left.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}
        <p className={styles.lead}>
          {left.length > 0
            ? "Press Ctrl K any time to search everything Kepler holds."
            : "You can change any of this in Settings. Press Ctrl K any time to search everything Kepler holds."}
        </p>
      </Body>
      <Footer frame={frame} last>
        <button
          type="button"
          className={controls.primary}
          data-primary
          aria-disabled={frame.saving || undefined}
          onClick={() => {
            if (!frame.saving) frame.finish();
          }}
        >
          Done
        </button>
      </Footer>
    </>
  );
}
