import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { Logo } from "../components/Logo";
import { useHostMutation } from "../data/mutations";
import {
  useClaudeStatus,
  useImportStatus,
  useJobStatus,
  useModelStatus,
  useRefreshSettings,
  useSummaryModel,
} from "../data/queries";
import { rpc } from "../host";
import { ClaudeSection } from "../sheets/settings/ClaudeSection";
import { DesktopInstructionsSection } from "../sheets/settings/DesktopInstructionsSection";
import { SearchModelSection } from "../sheets/settings/SearchModelSection";
import { ErrorText, plural } from "../sheets/settings/Section";
import { useAppState } from "../state/app-state";
import styles from "./FirstRun.module.css";
import { type SetupStep, STEP_TITLES, stepsFor } from "./steps";

/**
 * Asks once, when the app opens, whether setup was done, and starts it if not. The Import history
 * step is decided here and then kept for the whole run: Summarize sets `auto_summarize_since`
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

/** First-run setup: one centred sheet over the dimmed window, one step at a time, each skippable. */
export function FirstRun() {
  const [state] = useAppState();
  if (!state.firstRun) return null;
  return <Setup step={state.firstRun.step} importStep={state.firstRun.importStep} />;
}

function Setup({ step, importStep }: { step: SetupStep; importStep: boolean }) {
  const [, dispatch] = useAppState();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
  const steps = stepsFor(importStep);

  // Each step announces itself: focus goes to its heading.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `step` is what moves focus
  useEffect(() => heading.current?.focus(), [step]);

  const next = () => dispatch({ type: "firstRunNext" });
  const close = () => dispatch({ type: "endFirstRun" });
  /** Skip setup and Done: recorded, so it isn't shown again. If it can't be recorded, say why and let it close for now. */
  const finish = async () => {
    setSaving(true);
    try {
      await window.kepler.setFirstRunDone();
      close();
    } catch (error) {
      setFailure(error instanceof Error ? error : new Error(String(error)));
      setSaving(false);
    }
  };

  const frame = { next, finish, saving, failed: failure !== null };
  return (
    <div className={styles.backdrop}>
      <div className={styles.card} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={styles.head}>
          <p className={styles.progress}>{`Step ${steps.indexOf(step) + 1} of ${steps.length}`}</p>
          <h2 id={titleId} ref={heading} className={styles.title} tabIndex={-1}>
            {STEP_TITLES[step]}
          </h2>
        </div>
        {step === "welcome" && <Welcome {...frame} />}
        {step === "summaries" && <Summaries {...frame} />}
        {step === "search" && <Search {...frame} />}
        {step === "claude" && <Connect {...frame} />}
        {step === "import" && <Import {...frame} />}
        {step === "done" && <Done {...frame} />}
        {failure && (
          <div className={styles.failure}>
            <ErrorText error={failure} />
            <p className={styles.note}>
              Setup will show again next time. Close it for now, or fix the file and try again.
            </p>
            <div className={styles.actions}>
              <button type="button" className={controls.primary} onClick={close}>
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface FrameProps {
  next(): void;
  finish(): void;
  saving: boolean;
  /** Recording setup as done failed: the failure box under the step replaces its buttons. */
  failed: boolean;
}

/** What the step says. It scrolls when it is long (a diff); the buttons under it stay put. */
function Body({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>;
}

/** The buttons under a step: Skip setup on the left (every step but the last), the step's own on the right. */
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
          disabled={frame.saving}
          onClick={frame.finish}
        >
          Skip setup
        </button>
      )}
      <div className={styles.actions}>{children}</div>
    </div>
  );
}

function Welcome(frame: FrameProps) {
  return (
    <>
      <Body>
        <Logo size={56} />
        <p className={styles.lead}>
          Kepler gives Claude Code and Claude Desktop one shared memory: what you tell them, your
          projects and your sessions. Everything stays on this PC.
        </p>
        <p className={styles.lead}>
          A few steps connect Claude. You can skip any of them and do it later in Settings.
        </p>
      </Body>
      <Footer frame={frame}>
        <button type="button" className={controls.primary} onClick={frame.next}>
          Get started
        </button>
      </Footer>
    </>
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

/** What the check found, in words, and whether summaries can run. */
function claudeLine(
  status: { found: boolean; signedIn: boolean | null; cmdShim: boolean } | undefined,
  failed: boolean,
): { text: string; ready: boolean } {
  if (failed) {
    return {
      text: "Kepler couldn't check Claude Code. Choose Retry, or go on and do it later in Settings.",
      ready: false,
    };
  }
  if (!status) return { text: "Checking Claude Code…", ready: false };
  if (!status.found) {
    return {
      text: "Kepler can't find Claude Code. Install it and sign in, then choose Retry.",
      ready: false,
    };
  }
  if (status.cmdShim) {
    return {
      text: "Kepler found Claude Code as a .cmd file, but summaries need claude.exe. Set summarizer.claudePath in config.json to your claude.exe, then choose Retry.",
      ready: false,
    };
  }
  if (status.signedIn === false) {
    return {
      text: "You're not signed in to Claude Code. Sign in to Claude Code (run claude in a terminal), then choose Retry.",
      ready: false,
    };
  }
  if (status.signedIn === null) {
    return {
      text: "Kepler couldn't check whether you're signed in to Claude Code. Choose Retry, or go on: summaries wait until Claude Code is ready.",
      ready: false,
    };
  }
  return { text: "Claude Code is ready to write summaries.", ready: true };
}

function Summaries(frame: FrameProps) {
  const claude = useClaudeStatus();
  const model = useSummaryModel();
  const { text, ready } = claudeLine(claude.data, claude.isError);
  const checking = claude.isFetching;
  return (
    <>
      <Body>
        <p className={styles.lead}>
          When a Claude Code session ends, Claude Code writes its summary on your Claude
          subscription, one session at a time in the background. There is no key to enter.
        </p>
        <p className={styles.status} role="status" data-ready={ready ? "" : undefined}>
          {checking && !claude.data ? "Checking Claude Code…" : text}
        </p>
        {ready && model.data && (
          <p
            className={styles.note}
          >{`Summaries are written with ${model.data.model}. You can change that in Settings.`}</p>
        )}
      </Body>
      <Footer frame={frame}>
        {ready ? (
          <button type="button" className={controls.primary} onClick={frame.next}>
            Next
          </button>
        ) : (
          <>
            <button
              type="button"
              className={controls.secondary}
              disabled={checking}
              onClick={() => void claude.refetch()}
            >
              {checking ? "Checking…" : "Retry"}
            </button>
            <button type="button" className={controls.button} onClick={frame.next}>
              Skip
            </button>
          </>
        )}
      </Footer>
    </>
  );
}

/**
 * Connect to Claude, the same component Settings shows, with the step's own buttons under it.
 * Next once every Claude app on this PC is connected; Claude Desktop's preferences paragraph
 * follows once Claude Desktop is.
 */
function Connect(frame: FrameProps) {
  const status = useJobStatus();
  const claude = useClaudeStatus();
  const codeOk = status.data?.claudeCode === "connected" || claude.data?.found === false;
  const desktopOk =
    status.data?.claudeDesktop === "connected" || claude.data?.desktopFound === false;
  const someConnected =
    status.data?.claudeCode === "connected" || status.data?.claudeDesktop === "connected";
  const connected = codeOk && desktopOk && someConnected;
  return (
    <>
      <Body>
        <ClaudeSection bare />
        {status.data?.claudeDesktop === "connected" && (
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
  const counting = scan.state === "scanning" || status.isFetching || !s;
  const found = s?.sessionsImported ?? 0;
  const recent = s?.backlog ?? 0;

  return (
    <>
      <Body>
        {counting ? (
          <p className={styles.status} role="status">
            Counting your Claude Code sessions…
          </p>
        ) : recent > 0 ? (
          <>
            <p className={styles.lead}>
              {`Found ${found.toLocaleString()} sessions. Summarize the ${recent.toLocaleString()} from the last 30 days, one at a time in the background?`}
            </p>
            <p className={styles.note}>
              {`Claude Code writes them on your Claude subscription${model.data ? ` with ${model.data.model}` : ""}. Kepler keeps a copy of every session either way, and older ones are summarized when you open them.`}
            </p>
          </>
        ) : (
          <p className={styles.lead}>
            {found === 0
              ? "Found no Claude Code sessions yet. Kepler keeps a copy of new ones as they appear."
              : `Found ${plural(found, "session", "sessions")}. None from the last 30 days need a summary. Kepler keeps a copy of every session, and older ones are summarized when you open them.`}
          </p>
        )}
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
        {!counting && recent > 0 ? (
          <>
            <button
              type="button"
              className={controls.secondary}
              disabled={backlog.isPending}
              onClick={frame.next}
            >
              Not now
            </button>
            <button
              type="button"
              className={controls.primary}
              disabled={backlog.isPending}
              onClick={() =>
                backlog.mutate(
                  {},
                  {
                    onSuccess: frame.next,
                    onSettled: () => refresh("importStatus", "jobStatus"),
                  },
                )
              }
            >
              {backlog.isPending ? "Queuing…" : "Summarize"}
            </button>
          </>
        ) : (
          <button
            type="button"
            className={counting ? controls.button : controls.primary}
            onClick={frame.next}
          >
            {counting ? "Skip" : "Next"}
          </button>
        )}
      </Footer>
    </>
  );
}

function Done(frame: FrameProps) {
  return (
    <>
      <Body>
        <p className={styles.lead}>
          Claude Code and Claude Desktop now share one memory. Every choice here is in Settings, and
          any step you skipped can be done there. The List shows what Kepler holds.
        </p>
      </Body>
      <Footer frame={frame} last>
        <button
          type="button"
          className={controls.primary}
          disabled={frame.saving}
          onClick={frame.finish}
        >
          Done
        </button>
      </Footer>
    </>
  );
}
