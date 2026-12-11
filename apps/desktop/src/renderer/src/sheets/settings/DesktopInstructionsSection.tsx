import { useEffect, useId, useState } from "react";
import controls from "../../components/controls.module.css";
import { useDesktopInstructions } from "../../data/queries";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

const COPIED_MS = 2_000;

/**
 * The paragraph to paste into Claude Desktop's personal preferences, now optional (CF-32): Kepler's
 * tool descriptions and Claude Desktop's briefing already say to read the memory at the start of
 * a chat, search before saving and save a summary before a long chat ends. The paragraph only
 * makes that happen in every chat without being asked. Collapsed, with Copy beside it.
 */
export function DesktopInstructionsSection({ bare }: { bare?: boolean }) {
  const text = useDesktopInstructions();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const id = useId();
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    if (!text.data) return;
    setError(null);
    navigator.clipboard
      .writeText(text.data)
      .then(() => setCopied(true))
      .catch(() => setError(new Error("Couldn't copy it. Select the text and copy it by hand.")));
  };

  return (
    <Section id="desktop-instructions" bare={bare}>
      <p className={styles.lead}>
        Claude Desktop already learns from Kepler how to use your memory. If you want every chat to
        start from your memory without asking, you can also paste this into your personal
        preferences in Claude Desktop's settings.
      </p>
      <button
        type="button"
        className={styles.disclosure}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.5 2 L6.5 5 L3.5 8" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        Show the text
      </button>
      <div id={id} className={styles.instructionsText} hidden={!open}>
        {open && text.data && <p className={styles.quote}>{text.data}</p>}
      </div>
      <div className={styles.actions}>
        <button type="button" className={controls.secondary} disabled={!text.data} onClick={copy}>
          Copy
        </button>
        <span role="status" className={styles.hint}>
          {copied ? "Copied" : ""}
        </span>
      </div>
      <ErrorText error={error ?? text.error} />
    </Section>
  );
}
