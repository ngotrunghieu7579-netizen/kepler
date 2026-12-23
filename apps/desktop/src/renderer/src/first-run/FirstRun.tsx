import type { ConnectionStatus, ImportStatus } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { useKeepFocus } from "../components/keep-focus";
import { CONNECT_CLIENTS } from "../data/agents";
import { presence, useConnect } from "../data/connect";
import { CLIENT_NAMES, type ConnectClient } from "../data/connect-copy";
import { useHostMutation } from "../data/mutations";
import {
  keys,
  useAiSettings,
  useClaudeStatus,
  useImportStatus,
  useModelDownloadProgress,
  useModelStatus,
  useRefreshSettings,
} from "../data/queries";
import { rpc } from "../host";
import { SETTINGS } from "../palette/commands";
import { errorSentence } from "../rpc";
import { AgentsSection, useLocate } from "../sheets/settings/AgentsSection";
import { clientStatus } from "../sheets/settings/connect-notes";
import { DesktopInstructionsSection } from "../sheets/settings/DesktopInstructionsSection";
import { MaintenanceMode } from "../sheets/settings/MaintenanceMode";
import { ErrorText } from "../sheets/settings/Section";
import { COMPANY } from "../sheets/settings/settings-copy";
import { openFolderOrSay, useAppInfo } from "../sheets/settings/useAppInfo";
import { useReducedMotion } from "../space/motion";
import { type FirstRunState, useAppState } from "../state/app-state";
import { durationMs } from "../theme/tokens";
import styles from "./FirstRun.module.css";
import {
  DONE_COPY,
  FIRST_RUN_COPY,
  IMPORT_COPY,
  SAVE_FAILURE_COPY,
  SEARCH_COPY,
  STEP_TITLES,
  SUMMARIES_COPY,
} from "./first-run-copy";
import { importApplies, SETUP_STEPS, type SetupStep, stepNumber } from "./steps";
import { Welcome } from "./Welcome";

/**
 * Asks once, when the app opens, whether setup was done, and starts it if not. Whether the import
 * ran is decided here and then kept for the whole run: queuing it sets `auto_summarize_since`
 * itself, and a hook may set it too, so its row must not appear or vanish halfway.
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

/** First-run setup: the welcome over the live space, then one centred card, each step skippable. */
export function FirstRun() {
  const [state] = useAppState();
  if (!state.firstRun) return null;
  return <Setup run={state.firstRun} webgl={state.webgl} />;
}

/** How long the card or the welcome takes to leave, in ms (the --dur-fast token). */
const LEAVE_MS = 160;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The words a person reads for "where in Settings": "Settings, under Connected agents". */
const inSettings = (section: string) =>
  `Settings, under ${SETTINGS.find((s) => s.section === section)?.title ?? section}`;

/** "Claude Code", "Claude Code and Codex", "Claude Code, Claude Desktop and Codex". */
function names(clients: readonly ConnectClient[]): string {
  const all = clients.map((c) => CLIENT_NAMES[c]);
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** The work Make it smarter starts, kept by Setup so it outlives the step (Next, Back, Done). */
interface Smarter {
  /** The import row applies to this run. */
  importOn: boolean;
  download: ReturnType<typeof useHostMutation<"downloadModel">>;
  cancel: ReturnType<typeof useHostMutation<"cancelModelDownload">>;
  progress: ReturnType<typeof useModelDownloadProgress>;
  model: ReturnType<typeof useModelStatus>;
  backlog: ReturnType<typeof useHostMutation<"importBacklog">>;
  imported: ReturnType<typeof useImportStatus>;
  scan: { state: "idle" | "scanning" } | { state: "done"; error?: Error };
  /** What this run queued. */
  job: ImportJob | null;
  setJob(job: ImportJob | null): void;
}

/**
 * The import this run queued: how many, the summaries there were before (to count from), and the
 * counts the row offered, kept as they were: once queued, those sessions leave the backlog.
 */
interface ImportJob {
  total: number;
  base: number;
  found: number;
  recent: number;
}

/** The download is running, or the model is already there. */
const searchRunning = (s: Smarter) =>
  s.download.isPending || s.progress.data?.running === true || s.cancel.isPending;
const searchReady = (s: Smarter) => (s.download.data ?? s.model.data) === "ok";
/**
 * This run queued the import. Not `auto_summarize_since`: connecting Claude Code sets that too,
 * with nothing queued.
 */
const importQueued = (s: Smarter) => s.backlog.isSuccess || s.job !== null;

function useSmarter(run: FirstRunState, status: ConnectionStatus | null): Smarter {
  const queryClient = useQueryClient();
  const refresh = useRefreshSettings();
  const download = useHostMutation("downloadModel");
  const cancel = useHostMutation("cancelModelDownload");
  const model = useModelStatus();
  // The host installs the model by itself: watch for its download until the model is there.
  const progress = useModelDownloadProgress(download.isPending || model.data !== "ok");
  const backlog = useHostMutation("importBacklog");
  const imported = useImportStatus();
  const [job, setJob] = useState<ImportJob | null>(null);
  const importOn = importApplies(run.importStep, presence(status, "claude-code"));

  // A download that ends (done, cancelled or failed) is looked at again.
  const running = download.isPending || progress.data?.running === true;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) refresh("modelStatus", "jobStatus", "outbound");
    wasRunning.current = running;
  }, [running, refresh]);

  // Copying the transcripts costs nothing (Kepler does it on its own anyway), and the counts only
  // know the sessions that have been copied: once, when Make it smarter first shows.
  const [scan, setScan] = useState<Smarter["scan"]>({ state: "idle" });
  const scanned = useRef(false);
  useEffect(() => {
    if (scanned.current || !importOn || run.step !== "smarter") return;
    scanned.current = true;
    setScan({ state: "scanning" });
    rpc
      .call("scanNow", {})
      .then(() => undefined)
      .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
      .then(async (error) => {
        await queryClient.invalidateQueries({ queryKey: ["importStatus"] });
        setScan({ state: "done", error });
      });
  }, [importOn, run.step, queryClient]);

  return { importOn, download, cancel, progress, model, backlog, imported, scan, job, setJob };
}

function Setup({ run, webgl }: { run: FirstRunState; webgl: boolean }) {
  const [, dispatch] = useAppState();
  const reduced = useReducedMotion();
  const { status, statusError } = useConnect();
  const smarter = useSmarter(run, status);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** Get started was pressed: the welcome's text fades out first. */
  const [starting, setStarting] = useState(false);
  const { step } = run;

  // Which way the person went, for the card's slide: kept with its step, so a re-render while
  // the step shows doesn't take the slide away. None when the card comes in from the welcome.
  const slide = useRef<{ step: SetupStep; from?: "next" | "back" }>({ step });
  if (slide.current.step !== step) {
    const was = slide.current.step;
    slide.current = {
      step,
      from:
        was === "welcome"
          ? undefined
          : SETUP_STEPS.indexOf(step) > SETUP_STEPS.indexOf(was)
            ? "next"
            : "back",
    };
  }
  const direction = slide.current.from;

  // Each card step announces itself: focus goes to its heading (the welcome focuses its own).
  useEffect(() => {
    if (step !== "welcome") heading.current?.focus({ preventScroll: true });
  }, [step]);

  const next = () => dispatch({ type: "firstRunNext" });
  const back = () => dispatch({ type: "firstRunBack" });
  const close = useCallback(() => dispatch({ type: "endFirstRun" }), [dispatch]);

  /**
   * Skip setup, I'll explore on my own, Show me around: recorded, so setup isn't shown again (if it
   * can't be, say so, CF-23); the card leaves, then the space (and the tour, when asked for).
   */
  const thenTour = useRef(false);
  // Get started's fade before the card: cleared if setup goes away first.
  const startTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(startTimer.current), []);
  const finish = async (tour = thenTour.current) => {
    thenTour.current = tour;
    setSaving(true);
    try {
      await window.kepler.setFirstRunDone();
    } catch {
      setFailed(true);
      setSaving(false);
      return;
    }
    if (!reduced) {
      setLeaving(true);
      await wait(LEAVE_MS);
    }
    close();
    // The tour can't start while setup shows, so it starts once setup has ended.
    if (tour) dispatch({ type: "startTour" });
  };

  const failure = failed ? (
    <SaveFailure saving={saving} tryAgain={() => void finish()} close={close} />
  ) : null;

  if (step === "welcome") {
    return (
      <Welcome
        webgl={webgl}
        titleId={titleId}
        leaving={starting || leaving}
        saving={saving}
        failure={failure}
        onStart={() => {
          if (reduced) {
            next();
            return;
          }
          setStarting(true);
          startTimer.current = setTimeout(() => {
            startTimer.current = undefined;
            setStarting(false);
            next();
          }, LEAVE_MS);
        }}
        onSkip={() => void finish(false)}
      />
    );
  }

  const frame: FrameProps = { saving, failed };
  return (
    <div className={styles.backdrop} data-leave={leaving ? "" : undefined}>
      <Card titleId={titleId} step={step} reduced={reduced}>
        <div key={step} className={styles.pane} data-from={direction}>
          <div className={styles.head}>
            <p className={styles.progress}>
              {FIRST_RUN_COPY.progress(stepNumber(step), SETUP_STEPS.length)}
            </p>
            {/* The one h1 while setup shows: everything under the dialog is inert. */}
            <h1 id={titleId} ref={heading} className={styles.title} tabIndex={-1}>
              {STEP_TITLES[step]}
            </h1>
          </div>
          <div className={styles.body}>
            {step === "connect" && <Connect status={status} />}
            {step === "smarter" && <MakeItSmarter smarter={smarter} />}
            {step === "done" && (
              <Done status={status} statusError={statusError} smarter={smarter} />
            )}
          </div>
        </div>
        {failure ?? (
          <div className={styles.footer}>
            <button type="button" className={controls.button} onClick={back}>
              {FIRST_RUN_COPY.back}
            </button>
            <div className={styles.actions}>
              {step === "done" ? (
                <>
                  <FinishButton frame={frame} onClick={() => void finish(false)}>
                    {FIRST_RUN_COPY.explore}
                  </FinishButton>
                  <FinishButton frame={frame} primary onClick={() => void finish(true)}>
                    {FIRST_RUN_COPY.showMe}
                  </FinishButton>
                </>
              ) : (
                <>
                  <FinishButton frame={frame} onClick={() => void finish(false)}>
                    {FIRST_RUN_COPY.skip}
                  </FinishButton>
                  <button
                    type="button"
                    className={controls.primary}
                    data-primary
                    aria-disabled={saving || undefined}
                    onClick={() => {
                      if (!saving) next();
                    }}
                  >
                    {FIRST_RUN_COPY.next}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

interface FrameProps {
  saving: boolean;
  failed: boolean;
}

/** Skip setup, I'll explore on my own, Show me around: they wait while setup is being recorded. */
function FinishButton({
  frame,
  primary = false,
  onClick,
  children,
}: {
  frame: FrameProps;
  primary?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={primary ? controls.primary : controls.button}
      data-primary={primary || undefined}
      aria-disabled={frame.saving || undefined}
      onClick={() => {
        if (!frame.saving) onClick();
      }}
    >
      {children}
    </button>
  );
}

/**
 * The card: enters a little small and transparent, and its height glides from one step's to the
 * next (measured, then set back to auto). No glide with reduced motion, or when nothing measures
 * (no layout, as in tests).
 */
function Card({
  titleId,
  step,
  reduced,
  children,
}: {
  titleId: string;
  step: SetupStep;
  reduced: boolean;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  /** The card's height as last laid out, kept fresh between steps. */
  const last = useRef(0);
  const gliding = useRef(false);

  useEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => {
      if (!gliding.current) last.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new step is a reason to glide
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const from = last.current;
    const to = el.offsetHeight;
    last.current = to;
    if (reduced || !from || !to || from === to) return;
    gliding.current = true;
    el.style.height = `${from}px`;
    void el.offsetHeight;
    el.style.height = `${to}px`;
    // Released once the glide (--dur, in FirstRun.module.css) is over, with a frame to spare.
    const t = setTimeout(() => {
      el.style.height = "";
      gliding.current = false;
      last.current = el.offsetHeight;
    }, durationMs("dur") + 40);
    // A new step before the glide ends: it starts from where this one was going (`last`).
    return () => {
      clearTimeout(t);
      el.style.height = "";
      gliding.current = false;
    };
  }, [step, reduced]);

  return (
    <div
      ref={card}
      className={styles.card}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      {children}
    </div>
  );
}

/**
 * Recording setup as done failed (config.json can't be written): one plain sentence, never the
 * system's text or a path, then Try again (focused, since the button that was pressed is gone),
 * Open data folder, and Close.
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
  const [error, setError] = useState<unknown>(null);
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => again.current?.focus(), []);
  const dir = info.data?.dataDir;
  return (
    <div className={styles.failure}>
      <p className={`${styles.status} ${controls.error}`} role="alert">
        {SAVE_FAILURE_COPY.text}
      </p>
      <ErrorText error={error} />
      <div className={styles.actions}>
        <button type="button" className={controls.button} onClick={close}>
          {SAVE_FAILURE_COPY.close}
        </button>
        {dir && (
          <button
            type="button"
            className={controls.button}
            onClick={() => {
              setError(null);
              openFolderOrSay(dir, setError);
            }}
          >
            {SAVE_FAILURE_COPY.openFolder}
          </button>
        )}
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
          {SAVE_FAILURE_COPY.tryAgain}
        </button>
      </div>
    </div>
  );
}

// ---- Step 2: Connect your AI apps ----

/**
 * The lead, then the same agents list as Settings, then whether Claude Code can write session
 * summaries. Claude Desktop's preferences paragraph follows once it is connected.
 */
function SetupMaintenance() {
  const ai = useAiSettings().data;
  const cache = useQueryClient();
  const save = useHostMutation("setUpkeep");
  const id = useId();
  if (!ai) return null;
  return (
    <div className={styles.more}>
      <label htmlFor={id}>Library maintenance </label>
      <MaintenanceMode
        id={id}
        ai={ai}
        saving={save.isPending}
        choose={(mode) =>
          save.mutate(
            {
              on: mode !== "local",
              expectedProvider: ai.provider,
              autonomous: mode === "automatic",
              sorting: !!ai.sorting,
            },
            { onSuccess: (next) => cache.setQueryData(keys.aiSettings(), next) },
          )
        }
      />
      <p>
        AI-assisted and Autonomous send saved notes to {COMPANY[ai.provider]}. Autonomous can retire
        exact duplicates and verified version changes. You can undo these changes in Settings → AI.
      </p>
      <ErrorText error={save.error} />
    </div>
  );
}
function Connect({ status }: { status: ConnectionStatus | null }) {
  return (
    <>
      <p className={styles.lead}>{FIRST_RUN_COPY.connectLead}</p>
      <AgentsSection bare firstRun />
      <SetupMaintenance />
      {presence(status, "claude-code") === true && <SummariesLine />}
      {status?.claudeDesktop.state === "connected" && (
        <div className={styles.more}>
          <DesktopInstructionsSection bare />
        </div>
      )}
    </>
  );
}

/**
 * Whether Claude Code can write session summaries: ready, not signed in or can't tell (Check
 * again), or its program not found (Locate claude.exe…, CF-14). Shown only while Claude Code is on
 * this PC (its folder counts). When a run already failed with "can't find Claude Code", that row
 * offers Locate, so the line steps aside.
 */
function SummariesLine() {
  const claude = useClaudeStatus();
  const provider = useAiSettings().data?.provider;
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
  // Another provider was chosen (setup run again): Claude Code doesn't write the summaries.
  if (provider && provider !== "claude-code") return null;
  const text = claude.isError
    ? SUMMARIES_COPY.unknown
    : !data
      ? SUMMARIES_COPY.checking
      : !data.found
        ? SUMMARIES_COPY.notFound
        : data.signedIn === true
          ? SUMMARIES_COPY.ready
          : data.signedIn === false
            ? SUMMARIES_COPY.signedOut
            : SUMMARIES_COPY.unknown;
  const offerCheck = text === SUMMARIES_COPY.signedOut || text === SUMMARIES_COPY.unknown;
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
      {text === SUMMARIES_COPY.notFound && (
        <button type="button" className={controls.secondary} onClick={locate}>
          {SUMMARIES_COPY.locate}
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
          {SUMMARIES_COPY.checkAgain}
        </button>
      )}
    </div>
  );
}

// ---- Step 3: Make it smarter ----

function MakeItSmarter({ smarter }: { smarter: Smarter }) {
  return (
    <>
      <p className={styles.lead}>{FIRST_RUN_COPY.smarterLead}</p>
      <SearchOption smarter={smarter} />
      {smarter.importOn && <ImportOption smarter={smarter} />}
    </>
  );
}

/** One option: a switch, its title and line, and under them its progress when it runs. */
function Option({
  title,
  checked,
  locked,
  onToggle,
  text,
  children,
}: {
  title: string;
  checked: boolean;
  /** It can't be changed now (aria-disabled, so it keeps focus). */
  locked: boolean;
  onToggle(): void;
  text: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  const textId = useId();
  return (
    <div className={styles.opt}>
      <button
        type="button"
        role="switch"
        className={styles.switch}
        aria-checked={checked}
        aria-labelledby={titleId}
        aria-describedby={textId}
        aria-disabled={locked || undefined}
        onClick={() => {
          if (!locked) onToggle();
        }}
      />
      <div className={styles.optText}>
        <h2 id={titleId} className={styles.optTitle}>
          {title}
        </h2>
        <div id={textId} className={styles.optLine}>
          {text}
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * A thin bar and a line: a few words that are a live status (said when the job starts, ends or
 * changes what it is doing), then its numbers, which are not (a count ticking up isn't read out
 * each time).
 */
function Job({
  share,
  tick = false,
  status,
  children,
}: {
  /** How far, 0 to 1; null: no bar. */
  share: number | null;
  tick?: boolean;
  /** What the job is doing, announced when it changes. */
  status: string;
  /** Its numbers, after the words; read only when the line is reached. */
  children?: ReactNode;
}) {
  return (
    <div className={styles.job}>
      {share !== null && (
        <div className={styles.bar} aria-hidden="true">
          <span
            className={styles.barFill}
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, share))})` }}
          />
        </div>
      )}
      <p className={styles.jobLine}>
        {tick ? <Tick small /> : <span className={styles.spinner} aria-hidden="true" />}
        <span role="status">{status}</span>
        {children}
      </p>
    </div>
  );
}

/**
 * Search by meaning, as a status: the host installs the model by itself (no switch to turn on), so
 * this shows it downloading, ready, or waiting to try again.
 */
function SearchOption({ smarter }: { smarter: Smarter }) {
  const { progress } = smarter;
  const ready = searchReady(smarter);
  const running = searchRunning(smarter);
  const loaded = progress.data?.loaded ?? 0;
  const total = progress.data?.total ?? 0;
  return (
    <Option title={SEARCH_COPY.title} checked locked text={SEARCH_COPY.text} onToggle={() => {}}>
      {ready ? (
        <Job share={1} tick status={SEARCH_COPY.ready} />
      ) : running ? (
        <Job share={total > 0 ? loaded / total : 0} status={SEARCH_COPY.downloading}>
          {total > 0 && (
            <>
              {" "}
              <span className={styles.mono}>{SEARCH_COPY.progress(loaded, total)}</span>
            </>
          )}
        </Job>
      ) : smarter.model.data !== undefined ? (
        <Job share={null} status={SEARCH_COPY.waiting} />
      ) : null}
    </Option>
  );
}

function ImportOption({ smarter }: { smarter: Smarter }) {
  const refresh = useRefreshSettings();
  const { backlog, imported, scan, job, setJob } = smarter;
  const s: ImportStatus | undefined = imported.data;
  // The copy is done but the counts can't be read: say so, with Try again, never "Counting" for
  // good (B-M5).
  const unreadable = scan.state === "done" && !s && imported.isError;
  // Counting until the copy is done and the counts have answered once; a later refetch keeps the
  // counts on screen (CF-33).
  const counting = !unreadable && (scan.state !== "done" || !s);
  const found = s?.sessionsImported ?? 0;
  const recent = s?.backlog ?? 0;
  const queued = importQueued(smarter);
  const on = queued || backlog.isPending;
  // Try again gives way to the counts: focus goes to them, never <body>.
  const keep = useKeepFocus<HTMLSpanElement>();

  // While summaries are written, the counts are asked for again now and then.
  const refetch = imported.refetch;
  useEffect(() => {
    if (!job) return;
    const t = setInterval(() => void refetch(), 3000);
    return () => clearInterval(t);
  }, [job, refetch]);

  const text = counting ? (
    IMPORT_COPY.counting
  ) : unreadable ? (
    <>
      <span role="alert">{IMPORT_COPY.unreadable(errorSentence(imported.error))}</span>{" "}
      <button
        type="button"
        className={`${controls.secondary} ${styles.inline}`}
        aria-disabled={imported.isFetching || undefined}
        onClick={() => {
          if (!imported.isFetching) void imported.refetch();
        }}
      >
        {IMPORT_COPY.tryAgain}
      </button>
    </>
  ) : (
    <span ref={keep.holder} className={styles.holder} tabIndex={-1}>
      {job ? IMPORT_COPY.offer(job.found, job.recent) : IMPORT_COPY.offer(found, recent)}
    </span>
  );

  const done = job && s ? Math.min(job.total, Math.max(0, s.sessionsSummarized - job.base)) : 0;
  // No Claude Code session to import at all: nothing to offer, so no row.
  if (!counting && !unreadable && found === 0 && !job && !on) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focus is only watched here, so it can be kept when Try again goes away
    <div className={styles.watch} onFocus={keep.onFocus}>
      <Option
        title={IMPORT_COPY.title}
        checked={on}
        locked={on || counting || unreadable || recent === 0}
        text={text}
        onToggle={() => {
          const base = s?.sessionsSummarized ?? 0;
          backlog.mutate(
            {},
            {
              onSuccess: (total) => setJob({ total, base, found, recent }),
              onSettled: () => refresh("importStatus", "jobStatus"),
            },
          );
        }}
      >
        {backlog.isPending ? (
          <Job share={null} status={IMPORT_COPY.queuing} />
        ) : queued ? (
          <>
            {job && job.total > 0 ? (
              <Job
                share={done / job.total}
                tick={done >= job.total}
                status={done >= job.total ? IMPORT_COPY.summarized : IMPORT_COPY.summarizing}
              >
                {" "}
                <span className={styles.mono}>{IMPORT_COPY.count(done, job.total)}</span>
              </Job>
            ) : (
              <Job share={null} status={IMPORT_COPY.queued} />
            )}
            <p className={styles.note}>{IMPORT_COPY.locked}</p>
          </>
        ) : null}
        {scan.state === "done" && (
          <ErrorText error={scan.error} stillRunning={IMPORT_COPY.scanStillRunning} />
        )}
        <ErrorText error={backlog.error} stillRunning={IMPORT_COPY.queueStillRunning} />
      </Option>
    </div>
  );
}

// ---- Step 4: You're all set ----

/** A success tick, or a hollow ring for something left to do. */
function Tick({ small = false }: { small?: boolean }) {
  return (
    <span className={small ? styles.tickSmall : styles.tick} aria-hidden="true">
      <svg viewBox="0 0 14 14" focusable="false" aria-hidden="true">
        <path d="M2.5 7.5 5.5 10.5 11.5 3.5" />
      </svg>
    </span>
  );
}

interface Line {
  done: boolean;
  text: string;
}

/**
 * The last step, built from the real status (CF-12): what is connected, the search model, the
 * import, and Claude Code's sign-in when it matters; each thing left with where it is in Settings.
 */
function Done({
  status,
  statusError,
  smarter,
}: {
  status: ConnectionStatus | null;
  statusError: unknown;
  smarter: Smarter;
}) {
  const claude = useClaudeStatus();
  const lines: Line[] = [];
  const agents = inSettings("agents");
  if (!status) {
    if (statusError) lines.push({ done: false, text: DONE_COPY.unknown(agents) });
  } else {
    const here = CONNECT_CLIENTS.filter((c) => presence(status, c));
    const connected = here.filter((c) => clientStatus(status, c).state === "connected");
    if (connected.length > 0) {
      lines.push({ done: true, text: DONE_COPY.connected(names(connected), connected.length > 1) });
    } else if (here.length === 0) {
      lines.push({ done: false, text: DONE_COPY.noneFound(agents) });
    } else {
      lines.push({ done: false, text: DONE_COPY.noneConnected(agents) });
    }
    if (
      status.claudeCode.present &&
      status.claudeCode.state === "connected" &&
      claude.data?.signedIn === false
    ) {
      lines.push({ done: false, text: DONE_COPY.signIn });
    }
  }
  if (searchReady(smarter)) lines.push({ done: true, text: DONE_COPY.searchReady });
  else if (searchRunning(smarter)) lines.push({ done: true, text: DONE_COPY.searchDownloading });
  else if (smarter.model.data !== undefined)
    lines.push({ done: false, text: DONE_COPY.searchWaiting });
  if (smarter.importOn) {
    if (importQueued(smarter)) lines.push({ done: true, text: DONE_COPY.importQueued });
    else if ((smarter.imported.data?.backlog ?? 0) > 0)
      lines.push({ done: false, text: DONE_COPY.importOff(inSettings("import")) });
  }

  return (
    <>
      <p className={styles.lead}>{FIRST_RUN_COPY.doneLead}</p>
      <ul className={styles.standing}>
        {lines.map((line) => (
          <li key={line.text} data-left={line.done ? undefined : ""}>
            {line.done ? <Tick /> : <span className={styles.hollow} aria-hidden="true" />}
            {line.text}
          </li>
        ))}
      </ul>
      <p className={styles.hint}>
        {FIRST_RUN_COPY.hintBefore} <kbd className={styles.key}>{FIRST_RUN_COPY.hintKey}</kbd>{" "}
        {FIRST_RUN_COPY.hintAfter}
      </p>
    </>
  );
}
