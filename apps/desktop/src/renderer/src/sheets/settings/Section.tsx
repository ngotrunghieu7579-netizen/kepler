import type { FocusEvent, ReactNode, Ref } from "react";
import controls from "../../components/controls.module.css";
import { SETTINGS } from "../../palette/commands";
import { errorSentence, isStillRunning } from "../../rpc";
import styles from "./settings.module.css";

/** The DOM id of a Settings section; its heading is `${sectionDomId(id)}-title`. */
export const sectionDomId = (id: string) => `settings-${id}`;

/**
 * One Settings section: a labelled region whose heading can take focus, so opening Settings at a
 * section (the palette, the status chip, the index) can say where you landed. The title comes
 * from the palette's list, so the two never disagree.
 *
 * `bare` is for a section shown inside another screen (first-run setup) that has its own heading:
 * no heading and no rule above, and the region keeps its name. `onFocus` watches focus inside it
 * (useKeepFocus).
 */
export function Section({
  id,
  bare = false,
  onFocus,
  children,
}: {
  id: string;
  bare?: boolean;
  onFocus?: (e: FocusEvent) => void;
  children: ReactNode;
}) {
  const title = SETTINGS.find((s) => s.section === id)?.title ?? id;
  const domId = sectionDomId(id);
  if (bare) {
    return (
      <section id={domId} className={styles.bareSection} aria-label={title} onFocus={onFocus}>
        {children}
      </section>
    );
  }
  return (
    <section
      id={domId}
      className={styles.section}
      aria-labelledby={`${domId}-title`}
      onFocus={onFocus}
    >
      <h2 id={`${domId}-title`} className={styles.heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * Says why something failed, as the sentence the back end or main gave. A long call that ran out
 * of time didn't fail (it may still be running): `stillRunning` says so, and where to check.
 */
export function ErrorText({ error, stillRunning }: { error: unknown; stillRunning?: string }) {
  if (!error) return null;
  if (stillRunning && isStillRunning(error)) {
    return (
      <p className={styles.result} role="status">
        {stillRunning}
      </p>
    );
  }
  const text = errorSentence(error);
  return (
    <p className={`${controls.error} ${styles.error}`} role="alert">
      {text}
    </p>
  );
}

/**
 * A setting that couldn't be read (G-14): what went wrong, and Try again. Pass the failed
 * queries; nothing shows while they all answered.
 */
export function ReadError({
  what,
  queries,
}: {
  what: string;
  queries: readonly { error: unknown; refetch: () => unknown }[];
}) {
  const failed = queries.filter((q) => q.error);
  if (failed.length === 0) return null;
  const first = failed[0]?.error;
  const reason = errorSentence(first);
  return (
    <div className={styles.block}>
      <p className={`${controls.error} ${styles.error}`} role="alert">
        {`Kepler couldn't read ${what}. ${reason}`}
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.secondary}
          onClick={() => {
            for (const q of failed) void q.refetch();
          }}
        >
          Try again
        </button>
      </div>
    </div>
  );
}

/** A short answer to an action, announced without moving focus. */
export function Result({
  children,
  ref,
}: {
  children?: ReactNode;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p ref={ref} className={`${styles.result} ${styles.holder}`} role="status" tabIndex={-1}>
      {children}
    </p>
  );
}

const when = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export const formatWhen = (iso: string) => when.format(new Date(iso));

export const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** The last part of a Windows or POSIX path. */
export const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
