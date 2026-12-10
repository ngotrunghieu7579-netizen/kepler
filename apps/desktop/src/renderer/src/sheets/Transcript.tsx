import { useEffect, useMemo, useState } from "react";
import controls from "../components/controls.module.css";
import { useSessionPages } from "../data/queries";
import { Markdown } from "./docs/Markdown";
import styles from "./SessionPage.module.css";
import { parseTranscript, type TranscriptBlock } from "./transcript-model";
import { splitInsights } from "./transcript-text";

/** Another page is asked for when the reader is this close to the end of what is loaded. */
const LOAD_AHEAD_PX = 600;

interface Props {
  sessionId: string;
  /** The element the session page scrolls in. */
  scroller: HTMLElement | null;
}

/**
 * The conversation, a page (20,000 characters) at a time: the next page is asked for when the
 * reader gets near the end of the last one, and the button below is the same for the keyboard.
 * Each run of tool calls is folded into one line until it is opened.
 */
export function Transcript({ sessionId, scroller }: Props) {
  const [wanted, setWanted] = useState(1);
  const pages = useSessionPages(sessionId, wanted);
  const first = pages[0]?.data?.transcript;
  const total = first?.available ? first.pages : 1;

  // Contiguous pages that have arrived. They are joined before reading, because a page can cut a line in two.
  const arrived: string[] = [];
  for (const page of pages) {
    const transcript = page.data?.transcript;
    if (!transcript?.available) break;
    arrived.push(transcript.text);
  }
  const text = arrived.join("");
  const blocks = useMemo(() => parseTranscript(text), [text]);
  const loading = arrived.length < wanted && !pages.some((p) => p.isError);
  const hasMore = !loading && wanted < total;

  // Near the end of what is shown: ask for the next page. A scroller with no size is not on screen.
  const nearEnd = () =>
    scroller !== null &&
    scroller.clientHeight > 0 &&
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= LOAD_AHEAD_PX;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `arrived.length` is what says a page has landed, so the end is checked again (folded pages can be short)
  useEffect(() => {
    if (!scroller || !hasMore) return;
    const check = () => {
      if (nearEnd()) setWanted((n) => Math.min(n + 1, total));
    };
    check();
    scroller.addEventListener("scroll", check, { passive: true });
    return () => scroller.removeEventListener("scroll", check);
  }, [scroller, hasMore, total, arrived.length]);

  if (!first) {
    const failed = pages[0]?.error;
    return (
      <p className={styles.quiet} role={failed ? "alert" : "status"}>
        {failed ? `Couldn't load the transcript. ${failed.message}` : "Loading the transcript…"}
      </p>
    );
  }
  if (!first.available) return <p className={styles.quiet}>{first.note}</p>;

  return (
    <div className={styles.transcript}>
      {blocks.map((block, i) => (
        // The text only grows at its end, so a block's place is its identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <Block key={i} block={block} />
      ))}
      {loading && (
        <p className={styles.quiet} role="status">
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
          className={controls.secondary}
          onClick={() => setWanted((n) => Math.min(n + 1, total))}
        >
          Load more
        </button>
      )}
    </div>
  );
}

function Block({ block }: { block: TranscriptBlock }) {
  switch (block.type) {
    case "user":
    case "claude":
      return (
        <div className={styles.message} data-from={block.type}>
          <span className={styles.who}>{block.type === "user" ? "You" : "Claude"}</span>
          <Said text={block.text} />
        </div>
      );
    case "note":
      return <p className={styles.cut}>{block.text}</p>;
    case "tools":
      return <ToolSteps block={block} />;
  }
}

const noDocument = () => null;
const noOpen = () => {};

/** A message, rendered as Markdown; Claude's Insight notes become a callout. */
function Said({ text }: { text: string }) {
  const segments = useMemo(() => splitInsights(text), [text]);
  return (
    <div className={styles.said}>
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
    </div>
  );
}

/** A run of tool calls and results, folded. The label counts the calls and names the tools. */
function ToolSteps({ block }: { block: Extract<TranscriptBlock, { type: "tools" }> }) {
  const [open, setOpen] = useState(false);
  const calls = block.steps.filter((step) => step.startsWith("→ ")).length || block.steps.length;
  return (
    <div className={styles.tools}>
      <button
        type="button"
        className={styles.fold}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{`${calls} tool ${calls === 1 ? "step" : "steps"}`}</span>
        {block.names.length > 0 && <span className={styles.names}>{block.names.join(", ")}</span>}
      </button>
      {open && (
        <ul className={styles.steps}>
          {block.steps.map((step, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the steps only ever grow at the end
            <li key={i} data-step={step.startsWith("→ ") ? "call" : "result"}>
              {step.slice(2)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
