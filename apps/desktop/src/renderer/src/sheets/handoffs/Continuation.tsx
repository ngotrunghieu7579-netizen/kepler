import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import controls from "../../components/controls.module.css";
import { ChosenIcon, CopiesIcon } from "../../components/icons";
import s from "./Continuation.module.css";
import { continuationPrompt, type PromptSource } from "./continuation-prompt";

const label = "Copy continuation prompt";

export function Continuation({
  d,
  primary,
  title,
}: {
  d: PromptSource;
  primary?: boolean;
  /** The handoff's title, where several are on one page: each button then says which it copies. */
  title?: string;
}) {
  if (d.status === "completed" || d.status === "archived") return null;
  const prompt = continuationPrompt(d);
  if (prompt) return <CopyPrompt key={prompt} prompt={prompt} primary={primary} title={title} />;
  const reason =
    d.status === "draft"
      ? "Publish this draft before copying a continuation prompt."
      : d.status === "in_progress"
        ? "Copy is available only for open handoffs. An agent is already working on this one."
        : "This handoff has no valid ID.";
  return (
    <button
      type="button"
      className={`${controls.secondary} ${s.copy}`}
      aria-label={label}
      aria-description={reason}
      title={reason}
      aria-disabled="true"
    >
      <CopiesIcon />
      <span>Copy prompt</span>
    </button>
  );
}

function CopyPrompt({
  prompt,
  primary,
  title,
}: {
  prompt: string;
  primary?: boolean;
  title?: string;
}) {
  const [state, setState] = useState<"idle" | "copying" | "copied" | "manual">("idle");
  const copied = state === "copied";
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (state === "copying") return;
    setState("copying");
    try {
      await navigator.clipboard.writeText(prompt);
      setState("copied");
    } catch {
      setState("manual");
    }
  }

  return (
    <>
      <button
        type="button"
        className={`${primary ? controls.primary : controls.secondary} ${s.copy}`}
        aria-label={title ? `Copy prompt for ${title}` : label}
        title={copied ? "Continuation prompt copied" : label}
        aria-disabled={state === "copying"}
        onClick={copy}
      >
        {copied ? <ChosenIcon /> : <CopiesIcon />}
        <span>{copied ? "Copied" : "Copy prompt"}</span>
      </button>
      <span className={controls.hidden} role="status">
        {copied && "Continuation prompt copied"}
      </span>
      {state === "manual" && <ManualCopy prompt={prompt} close={() => setState("idle")} />}
    </>
  );
}

function ManualCopy({ prompt, close }: { prompt: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    field.current?.select();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className={s.manual}
      aria-modal="true"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <p role="alert">Couldn’t access the clipboard. Copy the selected prompt manually.</p>
      <textarea
        ref={field}
        aria-label="Continuation prompt"
        className={controls.field}
        value={prompt}
        readOnly
        spellCheck={false}
      />
      <button type="button" className={controls.secondary} onClick={close}>
        Close
      </button>
    </dialog>,
    document.body,
  );
}
