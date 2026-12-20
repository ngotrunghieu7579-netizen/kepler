import {
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  type Ref,
  useId,
  useState,
} from "react";
import controls from "../../components/controls.module.css";
import { ChevronIcon } from "../../components/icons";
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
  description,
}: {
  description?: string;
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
      {description && <p className={styles.intro}>{description}</p>}
      {children}
    </section>
  );
}

/** A framed group of rows: the one shape every Settings page uses. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className={styles.rows}>{children}</div>;
}

/**
 * One setting: its title, at most one short line (only a value, a consequence or why it is off),
 * and its control on the right (the children). `titleFor` makes the title the label of a field in
 * the control. `helpProps` is for a line that is also a status (role) or that takes focus when its
 * control goes away (useKeepFocus). `hint` is longer explanation for a tooltip, never on screen.
 */
export function SettingRow({
  icon,
  title,
  titleFor,
  hint,
  help,
  helpProps,
  children,
}: {
  icon?: ReactNode;
  title: string;
  titleFor?: string;
  hint?: string;
  help?: ReactNode;
  helpProps?: ComponentProps<"p">;
  children?: ReactNode;
}) {
  const { className, ...rest } = helpProps ?? {};
  return (
    <div className={styles.row}>
      {icon && (
        <span className={styles.rowIcon} aria-hidden="true">
          {icon}
        </span>
      )}
      <div className={styles.rowText} title={hint}>
        {titleFor ? (
          <label className={styles.rowLabel} htmlFor={titleFor}>
            {title}
          </label>
        ) : (
          <p className={styles.rowLabel}>{title}</p>
        )}
        {help !== undefined && (
          <p className={`${styles.rowHelp} ${className ?? ""}`.trim()} {...rest}>
            {help}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * A quiet row that opens to the options most people never need. It is a button (aria-expanded) with
 * a turning chevron; the rows inside open in place, their height going from 0fr to 1fr, and while
 * shut they are inert, so Tab and screen readers skip them. Press the row again to fold them.
 */
export function MoreOptions({
  title = "More options",
  help,
  lazy = false,
  children,
}: {
  title?: string;
  help?: ReactNode;
  /** Mount the rows when first opened, not before: for text that shouldn't be on the page until asked for. */
  lazy?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const bodyId = useId();
  return (
    <div className={`${styles.rows} ${styles.moreGroup}`}>
      <button
        type="button"
        className={styles.moreToggle}
        aria-label={title}
        aria-describedby={help !== undefined ? `${bodyId}-description` : undefined}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen((o) => !o);
          setOpened(true);
        }}
      >
        <span className={styles.rowText}>
          <span className={styles.rowLabel}>{title}</span>
          {help !== undefined && (
            <span id={`${bodyId}-description`} className={styles.rowHelp}>
              {help}
            </span>
          )}
        </span>
        <span className={styles.moreChevron} aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
      <div id={bodyId} className={styles.more} data-open={open}>
        <div inert={!open} aria-hidden={!open}>
          {(!lazy || opened) && children}
        </div>
      </div>
    </div>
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
        {`Memento couldn't read ${what}. ${reason}`}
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
