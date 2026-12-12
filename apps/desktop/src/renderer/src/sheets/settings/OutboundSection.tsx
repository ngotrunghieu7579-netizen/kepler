import { useOutboundLog } from "../../data/queries";
import { ErrorText, formatWhen, Section } from "./Section";
import styles from "./settings.module.css";

const RECENT = 10;

/** Everything that ever goes over the network, and the last calls from logs\network.log. */
export function OutboundSection() {
  const log = useOutboundLog(RECENT);
  const entries = log.data ?? [];

  return (
    <Section id="outbound">
      <p className={styles.lead}>
        Your memory stays on this PC. Only three things go out, and a fourth if you turn it on:
      </p>
      <ul className={styles.sources}>
        <li>
          <strong>Summaries.</strong> Claude Code runs on your Claude subscription to write each
          session's summary, so that session's transcript goes to Claude.
        </li>
        <li>
          <strong>The search model.</strong> It is downloaded once, from Hugging Face, when you
          choose Download model in Search model. Searching never leaves this PC.
        </li>
        <li>
          <strong>Update checks.</strong> The installed app asks this project's GitHub Releases for
          a new version at start and every 4 hours, and downloads it when there is one. GitHub sees
          the request as it would a web page visit; nothing from your memory goes with it.
        </li>
        <li>
          <strong>The usage count, if you turn it on.</strong> Off unless you turn on Share an
          anonymous daily usage count in Updates. Then, once a day, the installed app sends the
          Kepler website only its version and Windows or Mac, so active users can be counted. No ID,
          nothing about you or your memory.
        </li>
      </ul>
      <h3 className={styles.subheading}>Recent</h3>
      {log.isSuccess && entries.length === 0 && (
        <p className={styles.empty}>Nothing has left this PC yet.</p>
      )}
      {entries.length > 0 && (
        <ul className={`${styles.list} ${styles.outbound}`}>
          {entries.map((e, i) => (
            // Two lines can share a time and text; their place in the log tells them apart.
            // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows at the top
            <li key={`${e.time}-${i}`}>
              <span className={styles.when}>{formatWhen(e.time)}</span>
              <span className={styles.what}>{e.text}</span>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={log.error} />
    </Section>
  );
}
