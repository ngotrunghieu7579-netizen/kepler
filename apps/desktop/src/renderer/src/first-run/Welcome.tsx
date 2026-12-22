// First run's welcome: what Memento is for, where the library lives, and how work is organised.
import styles from "./FirstRun.module.css";
import { BEATS, WELCOME_COPY } from "./first-run-copy";

export function Welcome() {
  return (
    <>
      <p className={styles.lead}>{WELCOME_COPY.sub}</p>
      <ul className={styles.beats} aria-label={WELCOME_COPY.beatsLabel}>
        {BEATS.map((b) => (
          <li key={b.id}>
            <strong>{b.title}</strong>
            <span>{b.text}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
