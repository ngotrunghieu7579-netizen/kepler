import styles from "./FailedWhy.module.css";
import { FAILED } from "./labels";

/** Why a failed approach was ruled out. `tag` also names it, where the reader has no context line. */
export function FailedWhy({ why, tag = false }: { why: string; tag?: boolean }) {
  return (
    <dl className={styles.why}>
      {tag && <dd className={styles.tag}>{FAILED}</dd>}
      <dt>Why it failed</dt>
      <dd>{why}</dd>
    </dl>
  );
}
