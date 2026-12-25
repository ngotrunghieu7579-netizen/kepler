import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { ChevronIcon, ClearIcon } from "../components/icons";
import { useHostMutation } from "../data/mutations";
import { currentPlatform } from "../data/platform";
import { useReviewCounts } from "../data/queries";
import { rpc } from "../host";
import { BY } from "../panel/labels";
import type { HostParams, HostResult } from "../rpc";
import { ErrorText } from "../sheets/settings/Section";
import css from "./ConflictReview.module.css";
import { leaveBehind } from "./leaveBehind";

type Page = NonNullable<HostResult<"reviewPage">>;
type Side = Page["first"];
type Decision = HostParams<"reviewConflict">;

const TITLES = {
  replaced: "Is one of these out of date?",
  conflict: "Do these disagree?",
  same: "Are these the same?",
} as const;
/** How long the buttons of the next pair wait, so a double click can't decide it too. */
export const SETTLE_MS = 400;
/** Text longer than this is clamped, with "Show more". */
const LONG_BODY = 160;
const LONG_TITLE = 90;

/** What the AI suggests a pair is. A suggestion is a guess until the user chooses. */
const suggestion = ({ row }: Page) => (row.state === "possible" ? (row.verdict ?? null) : null);
/** The memory the AI takes for the newer one, when it says one of the two is out of date. */
const newerOf = (page: Page) => {
  const { a, b, newer } = page.row;
  return suggestion(page) === "replaced" && (newer === a || newer === b) ? newer : null;
};

export function ConflictReview({ close, id }: { close: () => void; id?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => leaveBehind(el);
  }, []);
  const cache = useQueryClient();
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["conflicts"] });
    void cache.invalidateQueries({ queryKey: ["memory"] });
    void cache.invalidateQueries({ queryKey: ["knowledge"] });
  };
  const counts = useReviewCounts();
  const total = id ? 1 : (counts.data?.total ?? 0);
  const [position, setPosition] = useState(0);
  const offset = Math.min(position, Math.max(0, total - 1));
  /** Goes up after each decision, so the next pair is read fresh. */
  const [round, setRound] = useState(0);
  /**
   * The pair on screen. It stays until the user decides or moves on, whatever changes meanwhile,
   * so a click can't land on a pair that just swapped in. The back end rejects a stale decision.
   */
  const [held, setHeld] = useState<Page | null>(null);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState("");
  const page = useQuery({
    queryKey: ["conflicts", "review", offset, round, ...(id ? [id] : [])],
    queryFn: () => rpc.call("reviewPage", { offset, ...(id ? { id } : {}) }),
    enabled: total > 0 && !held,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
  if (!held && total > 0 && page.data && !page.isFetching) {
    setHeld(page.data);
    setPosition(offset);
  }
  // The count can drop by several after one decision, so a place read with the old count can be gone.
  if (!held && !id && page.data === null && !page.isFetching && offset > 0) setPosition(0);

  const next = (to: number) => {
    setHeld(null);
    setDirty(false);
    setPosition(to);
  };
  const empty = !held && !counts.isPending && (!total || (!!id && page.data === null));
  // The dialog's focus goes to Close when there is no pair left to act on.
  const closer = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (empty && round > 0) closer.current?.focus();
  }, [empty, round]);

  const suggested = held ? suggestion(held) : null;
  const title = !held
    ? "Memories to review"
    : suggested
      ? TITLES[suggested]
      : held.row.state === "confirmed"
        ? "Confirmed conflict"
        : TITLES.conflict;

  return (
    <dialog
      aria-modal="true"
      aria-label="Memories to review"
      ref={dialog}
      className={css.dialog}
      onCancel={(event) => {
        if (currentPlatform() !== "darwin") return;
        // Close by unmounting, so there is still something to fade.
        event.preventDefault();
        close();
      }}
      onClose={close}
    >
      <header className={css.header}>
        {/* Focus lands on the title after a decision: a second Enter there does nothing. */}
        <h2 tabIndex={-1} data-review-title>
          {title}
        </h2>
        {held && total > 1 && (
          <nav className={css.navigation} aria-label="Reviews">
            <button
              type="button"
              className={`${controls.icon} ${css.previous}`}
              aria-label="Previous review"
              title="Previous review"
              disabled={dirty || offset === 0}
              onClick={() => next(offset - 1)}
            >
              <ChevronIcon />
            </button>
            <span>
              {offset + 1} of {total}
            </span>
            <button
              type="button"
              className={controls.icon}
              aria-label="Next review"
              title="Next review"
              disabled={dirty || offset + 1 >= total}
              onClick={() => next(offset + 1)}
            >
              <ChevronIcon />
            </button>
          </nav>
        )}
        <button
          ref={closer}
          type="button"
          className={controls.icon}
          aria-label="Close review"
          onClick={() => dialog.current?.close()}
        >
          <ClearIcon />
        </button>
      </header>
      <p className={css.status} role="status">
        {message}
      </p>
      <ErrorText error={counts.error ?? page.error} />
      {empty && <p className={css.note}>Nothing to review.</p>}
      {!held && !empty && !page.error && <p className={css.note}>Loading memories…</p>}
      {held && (
        <Review
          key={`${round}-${held.row.id}-${held.row.state}`}
          page={held}
          stale={!total}
          advanced={round > 0}
          onDirty={setDirty}
          onReload={() => {
            setRound((r) => r + 1);
            next(offset);
            setMessage("");
            refresh();
          }}
          onDone={(text, confirmed) => {
            if (id) close();
            setMessage(text);
            setRound((r) => r + 1);
            // A confirmed conflict stays open and sorts first, so move past it.
            next(confirmed && offset + 1 < total ? offset + 1 : offset);
            refresh();
          }}
        />
      )}
    </dialog>
  );
}

/** A date only where it tells the two apart: the day, or the day and time on the same day. */
function when(mine: string, other: string): string {
  const a = new Date(mine);
  const b = new Date(other);
  if (Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000)) return "";
  const sameDay = a.toDateString() === b.toDateString();
  return a.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(sameDay ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

const projectLabel = ({ project }: Side) =>
  project === "General memory" ? project : `Project: ${project}`;

function Card({
  side,
  other,
  project,
  tag,
  name,
  checked,
  onSelect,
}: {
  side: Side;
  other: Side;
  /** Named on the card only when the two come from different projects. */
  project: string | null;
  /** "Older" or "Newer", when the AI says one is out of date. */
  tag: string | null;
  name: string;
  checked: boolean;
  onSelect(): void;
}) {
  const { memory: m, session } = side;
  const id = useId();
  const [open, setOpen] = useState(false);
  const body = m.body !== m.title ? m.body : "";
  const long =
    m.title.length > LONG_TITLE || body.length > LONG_BODY || body.split("\n").length > 4;
  const date = when(m.createdAt, other.memory.createdAt);
  return (
    // The whole card selects; the radio inside is the control the keyboard and readers use.
    // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut to the radio inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: the radio inside takes the keys
    <div
      className={css.card}
      data-checked={checked}
      data-testid="review-card"
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("button, summary, input, label")) onSelect();
      }}
    >
      {(tag || project) && (
        <div className={css.tags}>
          {tag && <span className={css.tag}>{tag}</span>}
          {project && (
            <span id={`${id}-project`} className={css.project}>
              {project}
            </span>
          )}
        </div>
      )}
      <label className={css.cardTitle}>
        <input
          type="radio"
          name={name}
          value={m.id}
          checked={checked}
          aria-describedby={`${project ? `${id}-project ` : ""}${id}-body ${id}-meta`}
          onChange={onSelect}
          onKeyDown={(event) => {
            // Enter picks nothing for good: it moves to the button that says what will happen.
            if (event.key !== "Enter") return;
            event.preventDefault();
            event.currentTarget
              .closest("dialog")
              ?.querySelector<HTMLButtonElement>("[data-primary]")
              ?.focus();
          }}
        />
        <span className={open ? undefined : css.clampTitle}>{m.title}</span>
        {tag && <span className={controls.hidden}>, {tag}</span>}
      </label>
      <p id={`${id}-body`} className={`${css.body} ${open ? "" : css.clamp}`}>
        {body}
      </p>
      {long && (
        <button
          type="button"
          className={css.more}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
      {session && (
        <details className={css.session}>
          <summary>From session: {session.title}</summary>
          {session.summary && <p>{session.summary}</p>}
        </details>
      )}
      <p id={`${id}-meta`} className={css.meta}>
        Saved by {BY[m.source]}
        {date && `, ${date}`}
      </p>
    </div>
  );
}

const focusOnce = (field: HTMLTextAreaElement | null) => field?.focus();

function Review({
  page,
  stale,
  advanced,
  onDirty,
  onReload,
  onDone,
}: {
  page: Page;
  stale: boolean;
  /** This pair followed a decision: it takes focus, and waits a moment before it can be decided. */
  advanced: boolean;
  onDirty(dirty: boolean): void;
  onReload(): void;
  onDone(text: string, confirmed: boolean): void;
}) {
  const { row, first, second } = page;
  const newer = newerOf(page);
  // Older on the left, newer on the right: the AI's word for which is which, else the save time.
  const sides = [first, second].sort((x, y) =>
    newer
      ? Number(x.memory.id === newer) - Number(y.memory.id === newer)
      : x.memory.createdAt.localeCompare(y.memory.createdAt),
  ) as [Side, Side];
  const name = useId();
  const decide = useHostMutation("reviewConflict");
  const [keep, setKeep] = useState(newer ?? "");
  const [reason, setReason] = useState("");
  const [body, setBody] = useState("");
  const [extra, setExtra] = useState(false);
  const [merging, setMerging] = useState(false);
  const [settled, setSettled] = useState(!advanced);
  const root = useRef<HTMLDivElement>(null);
  const extraId = useId();

  useEffect(() => {
    const dialog = root.current?.closest("dialog");
    if (advanced) dialog?.querySelector<HTMLElement>("[data-review-title]")?.focus();
    else
      (
        root.current?.querySelector<HTMLInputElement>("input[type=radio]:checked") ??
        root.current?.querySelector<HTMLInputElement>("input[type=radio]")
      )?.focus({ preventScroll: true });
    if (!advanced) return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [advanced]);

  // What the AI found needs no reason, confirmed or not: the back end records its point.
  const found = !!row.verdict;
  const needsReason = !found && !reason.trim();
  const off = stale || !settled || decide.isPending || decide.isSuccess;
  const blocked = off || needsReason;
  // An AI suggestion can join two projects: then each side, and what gets replaced, is named.
  const cross = first.memory.projectId !== second.memory.projectId;
  const tagOf = (memory: string) => (newer ? (memory === newer ? "Newer" : "Older") : null);
  const primary = !newer ? "Keep selected" : keep === newer || !keep ? "Keep newer" : "Keep older";
  const kept = sides.find((s) => s.memory.id === keep)?.memory;
  const loser = sides.find((s) => s.memory.id !== keep);
  const dropped = loser?.memory;
  const where =
    cross && loser
      ? `, in ${loser.project === "General memory" ? "General memory" : loser.project},`
      : "";

  // What the back end does with each choice (ops/reviews.ts): replace only marks the other one.
  const effect = !kept
    ? "Select the one to keep. The other is marked as replaced, not deleted."
    : `The other one${where} is marked as replaced, not deleted.${dropped?.pinned ? " It is pinned, so agents still see it." : ""}`;

  function send(action: Decision["action"], done: string) {
    if (blocked) return;
    const chooses = action === "replace" || action === "merge";
    if (chooses && !keep) return;
    decide.mutate(
      {
        id: row.id,
        expected: row.state,
        action,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(chooses ? { keep } : {}),
        ...(action === "merge" ? { body } : {}),
      },
      { onSuccess: () => onDone(done, action === "confirm") },
    );
  }

  const typed = (nextReason: string, nextBody: string) => onDirty(!!nextReason || !!nextBody);
  const reasonField = (
    <label className={css.field}>
      {found ? "Reason (optional)" : "Reason"}
      <input
        className={controls.field}
        required={!found}
        maxLength={500}
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          typed(e.target.value, body);
        }}
      />
    </label>
  );

  return (
    <div ref={root} className={css.review}>
      <div className={css.content}>
        <p className={css.point}>
          {found && row.point
            ? row.point
            : row.model === "checkout"
              ? "These memories point to different working folders. Check the original instructions before deciding."
              : "Read both memories before choosing."}
        </p>
        <p className={css.context}>
          {cross ? "From two projects" : projectLabel(first)}
          {row.verdict && " · Suggested by AI"}
        </p>
        <fieldset className={css.choice}>
          <legend>Which one should Memento keep?</legend>
          <div className={css.cards}>
            {sides.map((side, i) => (
              <Card
                key={side.memory.id}
                side={side}
                other={sides[1 - i] as Side}
                project={cross ? projectLabel(side) : null}
                tag={tagOf(side.memory.id)}
                name={name}
                checked={keep === side.memory.id}
                onSelect={() => setKeep(side.memory.id)}
              />
            ))}
          </div>
        </fieldset>
      </div>
      <form
        className={css.footer}
        onSubmit={(e: FormEvent) => e.preventDefault()}
        aria-label="Decide"
      >
        {extra && (
          <section id={extraId} className={css.extra} aria-label="More actions">
            {found && reasonField}
            <div className={css.extraRow}>
              {row.state === "possible" && (
                <>
                  <button
                    type="button"
                    className={controls.secondary}
                    aria-disabled={blocked || undefined}
                    onClick={() => send("confirm", "Confirmed as a conflict")}
                  >
                    Confirm as a conflict
                  </button>
                  <span>Stays open. Agents are told these disagree.</span>
                </>
              )}
            </div>
            <div className={css.extraRow}>
              <button
                type="button"
                className={controls.secondary}
                aria-disabled={blocked || undefined}
                onClick={() => send("context", "Kept both for different contexts")}
              >
                Different contexts
              </button>
              <span>Keeps both and records that each applies somewhere else.</span>
            </div>
            <div className={css.extraRow}>
              <button
                type="button"
                className={controls.secondary}
                aria-expanded={merging}
                onClick={() => setMerging((m) => !m)}
              >
                Merge
              </button>
              <span>
                {keep
                  ? `Your text replaces the selected one; the other${where} is archived.`
                  : "Select the one to keep first."}
              </span>
            </div>
            {merging && (
              <>
                <label className={css.field}>
                  Combined text
                  <textarea
                    // Opened by the Merge button: the writing starts here, scrolled into view.
                    ref={focusOnce}
                    className={controls.field}
                    rows={3}
                    maxLength={20000}
                    value={body}
                    onChange={(e) => {
                      setBody(e.target.value);
                      typed(reason, e.target.value);
                    }}
                  />
                </label>
                <div className={css.extraRow}>
                  <button
                    type="button"
                    className={controls.secondary}
                    aria-disabled={blocked || !keep || !body.trim() || undefined}
                    onClick={() => {
                      if (body.trim()) send("merge", "Merged");
                    }}
                  >
                    Save merged text
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {!found && reasonField}
        <p className={css.effect}>{effect}</p>
        <ErrorText error={decide.error} />
        <div className={css.actions}>
          <button
            type="button"
            className={`${controls.button} ${css.moreToggle}`}
            aria-expanded={extra}
            aria-controls={extra ? extraId : undefined}
            onClick={() => setExtra((e) => !e)}
          >
            More
          </button>
          {(decide.error || stale) && (
            <>
              {stale && <span role="status">This review is no longer open.</span>}
              <button type="button" className={controls.secondary} onClick={onReload}>
                Reload
              </button>
            </>
          )}
          <button
            type="button"
            className={controls.secondary}
            aria-disabled={blocked || undefined}
            onClick={() => send("dismiss", "Kept both")}
          >
            Keep both
          </button>
          <button
            type="button"
            data-primary
            className={controls.primary}
            aria-disabled={blocked || !keep || undefined}
            onClick={() =>
              send("replace", newer ? `Kept ${keep === newer ? "newer" : "older"}` : "Kept one")
            }
          >
            {primary}
          </button>
        </div>
      </form>
    </div>
  );
}
