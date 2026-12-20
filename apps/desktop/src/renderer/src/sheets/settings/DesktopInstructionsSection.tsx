import { useEffect, useState } from "react";
import controls from "../../components/controls.module.css";
import { useDesktopInstructions } from "../../data/queries";
import { ErrorText, MoreOptions, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { DESKTOP_COPY } from "./settings-copy";

const COPIED_MS = 2_000;

/**
 * The paragraph to paste into Claude Desktop's personal preferences, now optional (CF-32): Kepler's
 * tool descriptions and Claude Desktop's briefing already say to read the memory at the start of
 * a chat, search before saving and save a summary before a long chat ends. The paragraph only
 * makes that happen in every chat without being asked. Copy is the row's one control; reading the
 * text first sits under a quiet "Show the text" row that opens in place.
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
      .catch(() => setError(new Error(DESKTOP_COPY.copyFailed)));
  };

  return (
    <Section
      id="desktop-instructions"
      bare={bare}
      description="Give Claude Desktop guidance on when to read and save memories in Memento."
    >
      <Rows>
        <SettingRow title={DESKTOP_COPY.title} help={DESKTOP_COPY.help}>
          <span role="status" className={styles.hint}>
            {copied ? DESKTOP_COPY.copied : ""}
          </span>
          <button type="button" className={controls.secondary} disabled={!text.data} onClick={copy}>
            Copy
          </button>
        </SettingRow>
      </Rows>
      <MoreOptions
        title={DESKTOP_COPY.showText}
        help={bare ? undefined : "Review the instructions before copying them."}
        lazy
      >
        <div className={styles.quoteRow}>
          {text.data && <p className={styles.quote}>{text.data}</p>}
        </div>
      </MoreOptions>
      <ErrorText error={error ?? text.error} />
    </Section>
  );
}
