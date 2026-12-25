import type { ConnectClient } from "@kepler/backend/protocol";
import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import controls from "../../components/controls.module.css";
import { ChevronIcon, SearchIcon } from "../../components/icons";
import { ListGlide } from "../../components/SelectionGlide";
import { agentName } from "../../data/agents";
import { useSessionPages } from "../../data/queries";
import { Markdown } from "../docs/Markdown";
import { parseTranscript, type TranscriptBlock } from "../transcript-model";
import { splitInsights } from "../transcript-text";
import { AgentGlyph } from "./AgentGlyph";
import { EscStep } from "./EscStep";
import styles from "./ReadingPane.module.css";
import {
  parseSteps,
  splitTarget,
  stepsSentence,
  type ToolIcon,
  type ToolStep,
  toolWords,
} from "./tool-steps";

/** Another page is asked for when the reader is this close to the end of what is loaded. */
const LOAD_AHEAD_PX = 600;
/** A message longer than this many lines is cut there, with Show more. */
const CLAMP_LINES = 6;
/** The prompt the outline marks is the last one whose top is this far into the pane, or above. */
const READING_LINE_PX = 110;

const OMITTED = /^\[… \d+ characters omitted …\]$/;
const EARLIER = "Earlier conversation, summarized:";

const reduceMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The CSS Custom Highlight API, where the browser has it (Chromium; not jsdom). */
type Highlights = { set(name: string, h: unknown): void; delete(name: string): void };
const highlights = (): Highlights | null =>
  (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown })
  .Highlight;

/**
 * A session's transcript in the reading pane, a page (20,000 characters) at a time as the reader
 * scrolls. Each message says who spoke and can be copied; a long one is cut to six lines with
 * Show more; each run of tool steps is one line that opens into its steps. Find in transcript
 * marks every match in what is shown (tool lines included) and steps through them; the outline
 * on the right (a select when narrow) jumps to any of your prompts.
 */
export function TranscriptView({
  sessionId,
  client,
  scroller,
  openAll,
  onOpenAll,
}: {
  sessionId: string;
  client: ConnectClient;
  /** The pane's scrolling panel. */
  scroller: HTMLElement | null;
  openAll: boolean;
  onOpenAll(open: boolean): void;
}) {
  const uid = useId();
  const [wanted, setWanted] = useState(1);
  const pages = useSessionPages(sessionId, wanted);
  const first = pages[0]?.data?.transcript;
  const total = first?.available ? first.pages : 1;

  // Contiguous pages that have arrived, joined before reading: a page can cut a line in two.
  const arrived: string[] = [];
  for (const page of pages) {
    const transcript = page.data?.transcript;
    if (!transcript?.available) break;
    arrived.push(transcript.text);
  }
  const text = arrived.join("");
  const blocks = useMemo(() => parseTranscript(text), [text]);
  // The text only grows at its end, so a block's place is its identity.
  const entries = useMemo(() => joinRuns(blocks), [blocks]);
  const loading = arrived.length < wanted && !pages.some((p) => p.isError);
  const hasMore = !loading && wanted < total;

  // ---- Find in transcript ----
  const [findText, setFindText] = useState("");
  const query = useDeferredValue(findText.trim());
  const [hit, setHit] = useState(0);
  const [hits, setHits] = useState(0);
  // Find looks through the whole transcript, so the rest is fetched once there is something to find.
  useEffect(() => {
    if (query !== "" && wanted < total) setWanted(total);
  }, [query, wanted, total]);

  // ---- What is open ----
  /** A run's own choice, over "Open all tool steps". Keyed by the run's place in the transcript. */
  const [override, setOverride] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const isOpen = (i: number) => override.get(i) ?? openAll;
  const setRun = (i: number, open: boolean) =>
    setOverride((was) => {
      const next = new Map(was);
      if (open === openAll) next.delete(i);
      else next.set(i, open);
      return next;
    });

  // Near the end of what is shown: ask for the next page. A scroller with no size is not on screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a page landing re-checks the end (folded pages can be short)
  useEffect(() => {
    if (!scroller || !hasMore) return;
    const check = () => {
      const near =
        scroller.clientHeight > 0 &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= LOAD_AHEAD_PX;
      if (near) setWanted((n) => Math.min(n + 1, total));
    };
    check();
    scroller.addEventListener("scroll", check, { passive: true });
    return () => scroller.removeEventListener("scroll", check);
  }, [scroller, hasMore, total, arrived.length]);

  // ---- Marking matches ----
  const turns = useRef<HTMLDivElement>(null);
  const ranges = useRef<Range[]>([]);
  const lastShown = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text on screen changes with blocks, override and expanded
  useLayoutEffect(() => {
    const root = turns.current;
    const found: Range[] = [];
    if (root && query !== "") {
      const needle = query.toLocaleLowerCase();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node.parentElement?.closest("[data-no-find]")
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = (node.nodeValue ?? "").toLocaleLowerCase();
        for (
          let at = value.indexOf(needle);
          at >= 0;
          at = value.indexOf(needle, at + needle.length)
        ) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          found.push(range);
        }
      }
    }
    ranges.current = found;
    setHits(found.length);
    const n = found.length;
    const current = n ? ((hit % n) + n) % n : 0;
    const paint = highlights();
    if (paint && HighlightCtor) {
      paint.set("kepler-find", new HighlightCtor(...found.filter((_, i) => i !== current)));
      paint.set("kepler-find-current", new HighlightCtor(...(n ? [found[current] as Range] : [])));
    }
    const target = found[current];
    if (!target) return;
    // A match inside closed tool steps opens them; the next pass scrolls to it.
    const fold = target.startContainer.parentElement?.closest<HTMLElement>("[data-run]");
    if (fold && fold.dataset.open !== "true") {
      setRun(Number(fold.dataset.run), true);
      return;
    }
    const key = `${query}|${current}`;
    if (key !== lastShown.current) {
      lastShown.current = key;
      target.startContainer.parentElement?.scrollIntoView?.({ block: "center" });
    }
  }, [query, hit, blocks, override, expanded, openAll]);
  useEffect(
    () => () => {
      highlights()?.delete("kepler-find");
      highlights()?.delete("kepler-find-current");
    },
    [],
  );
  const step = (dir: 1 | -1) => {
    if (hits > 0) setHit((h) => (((h + dir) % hits) + hits) % hits);
  };
  const shownHit = hits ? ((hit % hits) + hits) % hits : 0;

  // ---- The outline ----
  const prompts = useMemo(
    () =>
      blocks
        .map((b, i) => ({ b, i }))
        .filter(({ b }) => b.type === "user")
        .map(({ b, i }) => ({ i, text: b.type === "user" ? b.text : "" })),
    [blocks],
  );
  const [currentPrompt, setCurrentPrompt] = useState<number | null>(null);
  const jumping = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnId = useCallback((i: number) => `${uid}-t${i}`, [uid]);
  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (jumping.current) return;
      const top = scroller.getBoundingClientRect().top;
      let at: number | null = prompts[0]?.i ?? null;
      for (const p of prompts) {
        const el = document.getElementById(turnId(p.i));
        if (el && el.getBoundingClientRect().top <= top + READING_LINE_PX) at = p.i;
      }
      // At the very bottom the last prompts can't reach the reading line: take the last one in view.
      const bottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      if (bottom && scroller.scrollTop > 0) {
        const edge = scroller.getBoundingClientRect().bottom - 40;
        for (const p of prompts) {
          const el = document.getElementById(turnId(p.i));
          if (el && el.getBoundingClientRect().top < edge) at = p.i;
        }
      }
      setCurrentPrompt(at);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const release = () => {
      if (jumping.current) clearTimeout(jumping.current);
      jumping.current = null;
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", release);
    scroller.addEventListener("wheel", release, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", release);
      scroller.removeEventListener("wheel", release);
    };
  }, [scroller, prompts, turnId]);
  const jumpTo = (i: number) => {
    const el = document.getElementById(turnId(i));
    if (!el || !scroller) return;
    const bar = scroller.querySelector<HTMLElement>("[data-transcript-tools]")?.offsetHeight ?? 0;
    const y =
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    setCurrentPrompt(i);
    if (jumping.current) clearTimeout(jumping.current);
    jumping.current = setTimeout(() => {
      jumping.current = null;
    }, 1500);
    scroller.scrollTo?.({ top: y - bar - 12, behavior: reduceMotion() ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
  };

  if (!first) {
    const failed = pages[0]?.error;
    return (
      <p className={styles.note} role={failed ? "alert" : "status"}>
        {failed ? `Couldn't load the transcript. ${failed.message}` : "Loading the transcript…"}
      </p>
    );
  }
  if (!first.available) return <p className={styles.note}>{first.note}</p>;

  const agentLabel = agentName(client);
  const finding = query !== "";

  return (
    <div className={styles.transcript}>
      {findText !== "" && (
        <EscStep
          onEsc={() => {
            setFindText("");
            setHit(0);
          }}
        />
      )}
      <div className={styles.tools} data-transcript-tools="">
        <label className={styles.field}>
          <SearchIcon />
          <input
            type="search"
            placeholder="Find in transcript"
            aria-label="Find in transcript"
            autoComplete="off"
            spellCheck={false}
            value={findText}
            onChange={(e) => {
              setFindText(e.target.value);
              setHit(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape" && findText !== "") {
                // Esc clears the find first; the sheet stays.
                e.stopPropagation();
                setFindText("");
                setHit(0);
              }
            }}
          />
          <span className={styles.findCount} aria-live="polite">
            {finding ? (hits ? `${shownHit + 1} of ${hits}` : "None") : ""}
          </span>
          <button
            type="button"
            className={styles.stepButton}
            aria-label="Previous match"
            disabled={hits < 2}
            onClick={() => step(-1)}
          >
            <span className={styles.up}>
              <ChevronIcon />
            </span>
          </button>
          <button
            type="button"
            className={styles.stepButton}
            aria-label="Next match"
            disabled={hits < 2}
            onClick={() => step(1)}
          >
            <span className={styles.down}>
              <ChevronIcon />
            </span>
          </button>
        </label>
        <div className={styles.toolsRight}>
          {prompts.length > 0 && (
            <select
              className={styles.jump}
              aria-label="Jump to one of your prompts"
              value=""
              onChange={(e) => {
                if (e.target.value !== "") jumpTo(Number(e.target.value));
              }}
            >
              <option value="">Your prompts</option>
              {prompts.map((p, k) => (
                <option key={p.i} value={p.i}>
                  {`${k + 1}. ${p.text.slice(0, 60)}`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={openAll}
            className={styles.switch}
            onClick={() => {
              setOverride(new Map());
              onOpenAll(!openAll);
            }}
          >
            <span className={styles.track} aria-hidden="true" />
            <span className={styles.long}>Open all tool steps</span>
            <span className={styles.short}>Open all steps</span>
          </button>
        </div>
      </div>

      <div className={styles.body}>
        <div ref={turns} className={styles.turns}>
          {entries.map(({ block, at: i }) => (
            <Block
              key={i}
              block={block}
              id={turnId(i)}
              agentName={agentLabel}
              client={client}
              clampable={!finding}
              expanded={expanded.has(i)}
              onExpand={(open) =>
                setExpanded((was) => {
                  const next = new Set(was);
                  if (open) next.add(i);
                  else next.delete(i);
                  return next;
                })
              }
              run={i}
              runOpen={isOpen(i)}
              onRun={(open) => setRun(i, open)}
            />
          ))}
          {loading && (
            <p className={styles.note} role="status">
              Loading more…
            </p>
          )}
          {pages.some((p) => p.isError) && (
            <p className={controls.error} role="alert">
              Couldn't load the next part of the transcript.
            </p>
          )}
          {hasMore && (
            <button
              type="button"
              className={styles.button}
              onClick={() => setWanted((n) => Math.min(n + 1, total))}
            >
              Load more
            </button>
          )}
        </div>
        {prompts.length > 0 && (
          <nav className={styles.outline} aria-label="Your prompts">
            <p className={styles.outlineHeading} aria-hidden="true">
              Your prompts
            </p>
            {prompts.map((p) => (
              <button
                key={p.i}
                type="button"
                className={styles.outlineItem}
                aria-current={currentPrompt === p.i || undefined}
                data-glide-to={currentPrompt === p.i || undefined}
                onClick={() => jumpTo(p.i)}
              >
                <span className={styles.outlineText}>{p.text}</span>
              </button>
            ))}
            <ListGlide />
          </nav>
        )}
      </div>
    </div>
  );
}

/**
 * The blocks to draw, each with its place. An agent can write between a call and its result
 * ("→ memory_save", then text, then "← saved"): the results that open a run whose calls came
 * earlier go back to that earlier run, so no run is a lone "1 result".
 */
export function joinRuns(
  blocks: readonly TranscriptBlock[],
): { block: TranscriptBlock; at: number }[] {
  const out: { block: TranscriptBlock; at: number }[] = [];
  let open: { steps: string[]; waiting: number } | null = null;
  blocks.forEach((block, at) => {
    if (block.type !== "tools") {
      out.push({ block, at });
      return;
    }
    let steps = block.steps;
    if (open && open.waiting > 0) {
      let lead = 0;
      while (lead < steps.length && lead < open.waiting && steps[lead]?.startsWith("← ")) lead++;
      if (lead > 0) {
        open.steps.push(...steps.slice(0, lead));
        open.waiting -= lead;
        steps = steps.slice(lead);
      }
    }
    if (steps.length === 0) return;
    const copy: TranscriptBlock = { type: "tools", steps: [...steps], names: block.names };
    out.push({ block: copy, at });
    const calls = steps.filter((l) => l.startsWith("→ ")).length;
    const results = steps.length - calls;
    open = { steps: copy.steps, waiting: Math.max(0, calls - results) };
  });
  return out;
}

function Block({
  block,
  id,
  agentName,
  client,
  clampable,
  expanded,
  onExpand,
  run,
  runOpen,
  onRun,
}: {
  block: TranscriptBlock;
  id: string;
  agentName: string;
  client: ConnectClient;
  clampable: boolean;
  expanded: boolean;
  onExpand(open: boolean): void;
  run: number;
  runOpen: boolean;
  onRun(open: boolean): void;
}) {
  if (block.type === "tools") {
    return <ToolRun steps={block.steps} id={id} run={run} open={runOpen} onOpen={onRun} />;
  }
  if (block.type === "note" && OMITTED.test(block.text)) {
    return (
      <p className={styles.gap} id={id}>
        Some of the conversation is left out here
      </p>
    );
  }
  const earlier = block.type === "note";
  const who: ReactNode =
    block.type === "user" ? (
      "You"
    ) : earlier ? (
      "Earlier conversation, summarized"
    ) : (
      <>
        <AgentGlyph client={client} size={13} />
        {agentName}
      </>
    );
  const text = earlier ? block.text.slice(EARLIER.length).trim() : block.text;
  return (
    <Message
      id={id}
      who={who}
      from={block.type === "user" ? "user" : "agent"}
      text={text}
      clampable={clampable}
      expanded={expanded}
      onExpand={onExpand}
    />
  );
}

function Message({
  id,
  who,
  from,
  text,
  clampable,
  expanded,
  onExpand,
}: {
  id: string;
  who: ReactNode;
  from: "user" | "agent";
  text: string;
  clampable: boolean;
  expanded: boolean;
  onExpand(open: boolean): void;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [copied, setCopied] = useState<"" | "Copied" | "Couldn't copy">("");

  // Cut only a message that really runs past six lines, measured after layout and again when
  // the pane's width changes.
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 0;
      const max = line * CLAMP_LINES;
      setLimit(max > 0 && el.scrollHeight > max + 2 ? max : null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const long = limit !== null && clampable;
  const clamped = long && !expanded;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Copied");
    } catch {
      setCopied("Couldn't copy");
    }
  };

  return (
    <div className={styles.turn} data-from={from} id={id} tabIndex={-1}>
      <div className={styles.who}>
        <span className={styles.speaker}>{who}</span>
        <button
          type="button"
          className={styles.copy}
          data-no-find=""
          data-copied={copied !== "" || undefined}
          onClick={() => void copy()}
        >
          {copied || "Copy"}
          <span className={styles.srOnly}>{copied ? "" : " this message"}</span>
        </button>
        <span className={styles.srOnly} role="status" data-no-find="">
          {copied}
        </span>
      </div>
      <div
        className={styles.message}
        data-clamped={clamped || undefined}
        style={clamped ? { maxHeight: limit ?? undefined } : undefined}
      >
        <div ref={inner}>
          <Said text={text} />
        </div>
      </div>
      {long && (
        <button
          type="button"
          className={styles.more}
          data-no-find=""
          aria-expanded={!clamped}
          onClick={() => onExpand(clamped)}
        >
          {clamped ? "Show more" : "Show less"}
        </button>
      )}
    </div>
  );
}

const noDocument = () => null;
const noOpen = () => {};

/** A message, rendered as Markdown; Claude's Insight notes become a callout. */
function Said({ text }: { text: string }) {
  const segments = useMemo(() => splitInsights(text), [text]);
  return (
    <>
      {segments.map((segment, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a message's segments never reorder
        <div key={i} className={segment.kind === "insight" ? styles.insight : undefined}>
          {segment.kind === "insight" && <span className={styles.insightLabel}>Insight</span>}
          <Markdown
            className={styles.prose}
            content={segment.text}
            resolve={noDocument}
            onOpen={noOpen}
          />
        </div>
      ))}
    </>
  );
}

/** A run of tool steps: one summary line that opens into a timeline of its steps. */
function ToolRun({
  steps: lines,
  id,
  run,
  open,
  onOpen,
}: {
  steps: string[];
  id: string;
  run: number;
  open: boolean;
  onOpen(open: boolean): void;
}) {
  const steps = useMemo(() => parseSteps(lines), [lines]);
  const failed = steps.filter((s) => s.failed).length;
  const foldId = `${id}-steps`;
  return (
    <div className={styles.run} id={id}>
      <button
        type="button"
        className={styles.runHead}
        aria-expanded={open}
        aria-controls={foldId}
        onClick={() => onOpen(!open)}
      >
        <span className={styles.runState} data-failed={failed > 0 || undefined} aria-hidden="true">
          {failed > 0 ? <AlertGlyph /> : <CheckGlyph />}
        </span>
        <span className={styles.runText}>{stepsSentence(steps)}</span>
        {failed > 0 && <span className={styles.runFailed}>{failed} failed</span>}
        <span className={styles.runChevron} aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
      <div id={foldId} className={styles.fold} data-run={run} data-open={open} inert={!open}>
        <div>
          <ol className={styles.steps}>
            {steps.map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the steps only ever grow at the end
              <Step key={i} step={s} />
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

function Step({ step }: { step: ToolStep }) {
  const words = toolWords(step.name);
  const { lead, main } = splitTarget(step);
  return (
    <li className={styles.step} data-failed={step.failed || undefined}>
      <span className={styles.stepIcon} aria-hidden="true">
        {step.failed ? <CrossGlyph /> : <StepGlyph icon={words.icon} />}
      </span>
      <span className={styles.stepVerb}>
        {words.verb}
        {step.failed ? " (failed)" : ""}
      </span>
      <span className={styles.target} title={step.args || undefined}>
        {lead && (
          // Cut from the left (rtl), the path itself kept in its own order.
          <span className={styles.targetLead}>
            <bdi dir="ltr">{lead}</bdi>
          </span>
        )}
        <span className={styles.targetMain}>{main}</span>
      </span>
      <span className={styles.result} title={step.result || undefined}>
        {step.result}
      </span>
    </li>
  );
}

// ---- Small glyphs (Lucide shapes, as in components/icons.tsx) ----

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}
const CheckGlyph = () => (
  <Glyph>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Glyph>
);
const AlertGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16h.01" />
  </Glyph>
);
const CrossGlyph = () => (
  <Glyph>
    <path d="M18 6 6 18M6 6l12 12" />
  </Glyph>
);
const STEP_PATHS: Record<ToolIcon, ReactNode> = {
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.5-4.5" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="m7 10 3 2-3 2M12 15h5" />
    </>
  ),
  web: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  memory: (
    <>
      <circle cx="12" cy="12" r="3" />
      <ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(-20 12 12)" />
    </>
  ),
  plan: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  step: <circle cx="12" cy="12" r="7" />,
};
const StepGlyph = ({ icon }: { icon: ToolIcon }) => <Glyph>{STEP_PATHS[icon]}</Glyph>;
