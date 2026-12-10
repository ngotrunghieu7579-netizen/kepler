import { useEffect, useState } from "react";
import controls from "../../components/controls.module.css";
import { useDesktopInstructions } from "../../data/queries";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

const COPIED_MS = 2_000;

/**
 * The paragraph to paste into Claude Desktop's personal preferences. Claude Desktop doesn't pass
 * the memory server's own instructions to Claude, so this is how its chats know to use Kepler.
 */
export function DesktopInstructionsSection({ bare }: { bare?: boolean }) {
  const text = useDesktopInstructions();
  const [copied, setCopied] = useState(false);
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
        Claude Desktop doesn't pass Kepler's own instructions on to Claude. Paste this into your
        personal preferences in Claude Desktop's settings, so every chat starts from your memory and
        ends with a summary.
      </p>
      {text.data && <p className={styles.quote}>{text.data}</p>}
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
