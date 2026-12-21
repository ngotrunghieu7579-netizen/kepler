import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon, FailedIcon } from "../components/icons";
import { useHostMutation } from "../data/mutations";
import { useReviewCounts } from "../data/queries";
import { rpc } from "../host";
import { BY } from "../panel/labels";
import type { HostParams, HostResult } from "../rpc";
import { ErrorText, formatWhen, Result } from "../sheets/settings/Section";
import styles from "../sheets/settings/settings.module.css";
import css from "./ConflictReview.module.css";

type Page = NonNullable<HostResult<"reviewPage">>;
type Decision = HostParams<"reviewConflict">;

export function ConflictReview({ close, id }: { close: () => void; id?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);
  const cache = useQueryClient();
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["conflicts"] });
    void cache.invalidateQueries({ queryKey: ["memory"] });
    void cache.invalidateQueries({ queryKey: ["knowledge"] });
  };
  // Keep the user's exact snapshot while they write. The back end rejects stale decisions.
  const [editing, setEditing] = useState<Page | null>(null);
  const counts = useReviewCounts();
  const total = id ? 1 : (counts.data?.total ?? 0);
  const [position, setPosition] = useState(0);
  const offset = Math.min(position, Math.max(0, total - 1));
  const [message, setMessage] = useState("");
  const page = useQuery({
    queryKey: ["conflicts", "review", offset, ...(id ? [id] : [])],
    queryFn: () => rpc.call("reviewPage", { offset, ...(id ? { id } : {}) }),
    enabled: total > 0,
    refetchInterval: 5000,
  });

  const shown = editing ?? (total ? page.data : null);
  return (
    <dialog
      aria-modal="true"
      aria-labelledby="conflicts-title"
      ref={dialog}
      className={css.dialog}
      onClose={close}
    >
      <header className={css.header}>
        <h2 id="conflicts-title">Memory conflicts</h2>
        <button
          type="button"
          className={controls.icon}
          aria-label="Close memory conflicts"
          onClick={() => dialog.current?.close()}
        >
          <ClearIcon />
        </button>
      </header>
      <ErrorText error={counts.error ?? page.error} />
      {!shown && !counts.isPending && (!total || (id && page.data === null)) && (
        <p className={styles.text}>No open conflicts.</p>
      )}
      {total > 0 && !shown && page.isPending && <p className={styles.text}>Loading memories…</p>}
      <Result>{message}</Result>
      {shown && (
        <div className={css.review}>
          <div className={css.navigation}>
            <strong data-state={shown.row.state}>
              <FailedIcon />
              {shown.row.state === "confirmed" ? "Confirmed conflict" : "Possible conflict"}
            </strong>
            {total ? (
              <span>
                {offset + 1} of {total}
              </span>
            ) : (
              <>
                <span role="status">This review is no longer open.</span>
                <button
                  type="button"
                  className={controls.secondary}
                  onClick={() => {
                    setEditing(null);
                    refresh();
                  }}
                >
                  Reload
                </button>
              </>
            )}
            <button
              type="button"
              className={controls.button}
              disabled={!!editing || offset === 0}
              onClick={() => setPosition(offset - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className={controls.button}
              disabled={!!editing || offset + 1 >= total}
              onClick={() => setPosition(offset + 1)}
            >
              Next
            </button>
          </div>
          <Review
            key={shown.row.id + shown.row.state}
            page={shown}
            stale={!total}
            onEdit={(dirty) => setEditing(dirty ? shown : null)}
            onDone={(text) => {
              setEditing(null);
              if (id) close();
              setMessage(text);
              refresh();
            }}
          />
        </div>
      )}
    </dialog>
  );
}
function Claim({ side, label }: { side: Page["first"]; label: string }) {
  const { memory: m, session } = side;
  return (
    <article className={css.claim}>
      <h3>
        {label}. {m.title}
      </h3>
      {m.body !== m.title && <p>{m.body}</p>}
      <div className={css.meta}>
        Saved by {BY[m.source]} on {formatWhen(m.createdAt)}
        {m.updatedAt !== m.createdAt && `. Edited ${formatWhen(m.updatedAt)}`}
      </div>
      {session && (
        <details>
          <summary>{session.title}</summary>
          {session.summary && <p>{session.summary}</p>}
        </details>
      )}
    </article>
  );
}
function Review({
  page,
  stale,
  onDone,
  onEdit,
}: {
  page: Page;
  stale: boolean;
  onEdit: (dirty: boolean) => void;
  onDone: (text: string) => void;
}) {
  const { row, first, second } = page;
  const decide = useHostMutation("reviewConflict");
  const [action, setAction] = useState<Decision["action"] | "">("");
  const [keep, setKeep] = useState("");
  const [reason, setReason] = useState("");
  const [body, setBody] = useState("");
  const chooses = action === "replace" || action === "merge";
  return (
    <>
      <p className={styles.text}>
        {page.project}.{" "}
        {row.model === "checkout" ? (
          "These memories point to different working folders. Check the original instructions before deciding."
        ) : (
          <>
            {row.model === "small" ? "DeBERTa" : "mDeBERTa"} flagged these related memories. The
            model score of {row.score.toFixed(2)} cannot tell you which claim is correct.
          </>
        )}
      </p>
      <Claim side={first} label="A" />
      <Claim side={second} label="B" />
      <form
        className={css.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (stale || !action || !reason.trim() || decide.isPending) return;
          decide.mutate(
            {
              id: row.id,
              expected: row.state,
              action,
              reason,
              ...(chooses ? { keep } : {}),
              ...(action === "merge" ? { body } : {}),
            },
            {
              onSuccess: () =>
                onDone(
                  action === "confirm"
                    ? "Conflict confirmed. Both memories remain open for review."
                    : "Decision recorded in memory history.",
                ),
            },
          );
        }}
      >
        <label>
          Decision
          <select
            aria-label="Decision"
            className={controls.select}
            value={action}
            onChange={(e) => {
              setAction(e.target.value as typeof action);
              onEdit(!!e.target.value);
            }}
          >
            <option value="">Leave unresolved</option>
            {row.state === "possible" && (
              <option value="confirm">Confirm conflict and leave open</option>
            )}
            <option value="context">Keep both for different contexts</option>
            <option value="dismiss">Dismiss as a false alarm</option>
            <option value="replace">Mark one as replaced</option>
            <option value="merge">Merge and archive the other</option>
          </select>
        </label>
        {chooses && (
          <label>
            Memory to keep
            <select
              required
              className={controls.select}
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
            >
              <option value="">Choose a memory</option>
              <option value={row.a}>A. {first.memory.title}</option>
              <option value={row.b}>B. {second.memory.title}</option>
            </select>
          </label>
        )}
        {action === "merge" && (
          <label>
            Combined text
            <textarea
              className={controls.field}
              rows={4}
              required
              maxLength={20000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        )}
        {action && (
          <>
            <label>
              Reason
              <input
                aria-label="Reason"
                className={controls.field}
                required
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <div>
              <button
                type="submit"
                className={controls.primary}
                disabled={
                  stale ||
                  decide.isPending ||
                  !reason.trim() ||
                  (chooses && !keep) ||
                  (action === "merge" && !body.trim())
                }
              >
                Save decision
              </button>
            </div>
          </>
        )}
        <ErrorText error={decide.error} />
        {decide.error && (
          <button
            type="button"
            className={controls.secondary}
            onClick={() => onDone("Review refreshed.")}
          >
            Reload review
          </button>
        )}
      </form>
    </>
  );
}
