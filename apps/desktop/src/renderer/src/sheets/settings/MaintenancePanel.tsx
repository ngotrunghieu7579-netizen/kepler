import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import controls from "../../components/controls.module.css";
import { useHostMutation } from "../../data/mutations";
import { rpc } from "../../host";
import type { HostResult } from "../../rpc";
import { ConflictReview } from "../../shell/ConflictReview";
import { ErrorText, formatWhen, Rows, SettingRow } from "./Section";
import styles from "./settings.module.css";

export function MaintenancePanel() {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<string>();
  const [tab, setTab] = useState<"question" | "suggestion" | "history">("question");
  const cache = useQueryClient();
  const report = useQuery({
    queryKey: ["conflicts", "maintenance"],
    queryFn: () => rpc.call("maintenanceReport", {}),
    enabled: open,
    refetchOnMount: "always",
  });
  const capture = useHostMutation("captureMaintenance");
  const repair = useHostMutation("repairMaintenance");
  const undo = useHostMutation("undoMaintenance");
  const busy = capture.isPending || repair.isPending || undo.isPending || report.isFetching;
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ["conflicts"] });
    void cache.invalidateQueries({ queryKey: ["memory"] });
    void cache.invalidateQueries({ queryKey: ["knowledge"] });
  };
  const data = report.data;
  const questions = data?.groups.filter((g) => g.kind === "question").length ?? 0;
  const suggestions = (data?.groups.length ?? 0) - questions;
  return (
    <>
      <Rows>
        <SettingRow
          title="Library review"
          help="Check existing suggestions locally, track repairs and undo automatic changes."
        >
          <button
            className={controls.secondary}
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "Close" : "Preview"}
          </button>
        </SettingRow>
      </Rows>
      {open && (
        <>
          <ErrorText error={report.error ?? capture.error ?? repair.error ?? undo.error} />
          {report.isPending && <p role="status">Reading reviews…</p>}
          {data && (
            <>
              <Rows>
                <SettingRow
                  title={
                    data.total
                      ? `${data.total - data.remaining} of ${data.total} tracked pairs addressed`
                      : `${data.open} open comparisons`
                  }
                  help={
                    data.total
                      ? `${data.blocked.length} need verification after a change. ${data.additional} new comparisons outside this cleanup.`
                      : "Back up the library and track all pending comparisons, including hidden alternatives. No AI calls or corrections."
                  }
                >
                  {!data.total && data.open > 0 && (
                    <button
                      type="button"
                      className={controls.secondary}
                      disabled={busy}
                      onClick={() => capture.mutate({}, { onSuccess: refresh })}
                    >
                      Back up and track
                    </button>
                  )}
                </SettingRow>
                {data.total > 0 &&
                  data.ready.map((p) => (
                    <SettingRow key={p.id} title={p.title} help={p.reason}>
                      <button
                        type="button"
                        disabled={busy}
                        className={controls.secondary}
                        onClick={() =>
                          repair.mutate(
                            { items: [{ id: p.id, ax: p.ax, bx: p.bx }] },
                            { onSettled: refresh },
                          )
                        }
                      >
                        Apply fix
                      </button>
                    </SettingRow>
                  ))}
              </Rows>
              {data.alternatives.map((a) => (
                <details key={a.token} className={styles.updateGroup}>
                  <summary>Verify a related change · {a.oldTitle}</summary>
                  <p>{a.point}</p>
                  <strong>Previous · {a.oldTitle}</strong>
                  <p>{a.oldBody}</p>
                  <strong>Current · {a.currentTitle}</strong>
                  <p>{a.currentBody}</p>
                  <strong>Also compared · {a.otherTitle}</strong>
                  <p>{a.otherBody}</p>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const reason = new FormData(event.currentTarget).get("reason");
                      if (typeof reason === "string" && reason.trim())
                        repair.mutate({ verify: a.token, reason }, { onSettled: refresh });
                    }}
                  >
                    <label>
                      Why does this change resolve the comparison?
                      <input className={controls.field} name="reason" maxLength={500} required />
                    </label>
                    <button className={controls.secondary} type="submit" disabled={busy}>
                      Confirm resolved
                    </button>
                  </form>
                </details>
              ))}
              {data.updates.length > 0 && (
                <details className={styles.updateGroup}>
                  <summary>Review related updates together · {data.updates.length}</summary>
                  {data.updates.map((group) => (
                    <UpdateGroup
                      key={JSON.stringify([
                        group.keep,
                        group.choices.map((c) => [c.id, c.ax, c.bx]),
                      ])}
                      group={group}
                      busy={busy}
                      onApply={(ids) =>
                        repair.mutate(
                          {
                            keep: group.keep,
                            items: group.choices
                              .filter((c) => ids.includes(c.id))
                              .map(({ id, ax, bx }) => ({ id, ax, bx })),
                          },
                          { onSettled: refresh },
                        )
                      }
                    />
                  ))}
                </details>
              )}
              <div className={styles.reviewTabs}>
                {(["question", "suggestion", "history"] as const).map((value, i) => (
                  <button
                    type="button"
                    key={value}
                    className={controls.secondary}
                    aria-pressed={tab === value}
                    onClick={() => setTab(value)}
                  >
                    {["Needs you", "Suggestions", "Activity"][i]} ·{" "}
                    {[questions, suggestions, data.history.length][i]}
                  </button>
                ))}
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={busy}
                  onClick={refresh}
                >
                  Refresh
                </button>
              </div>
              <Rows>
                {tab === "history" ? (
                  data.history.length ? (
                    data.history.map((h) => (
                      <SettingRow
                        key={h.id}
                        title={h.title ?? "Previous memory"}
                        help={`${h.actor === "system" ? "Automatic" : "Manual"} · ${formatWhen(h.at)} · ${h.reason}`}
                      >
                        {h.undone ? (
                          "Undone"
                        ) : (
                          <button
                            type="button"
                            className={controls.secondary}
                            disabled={busy}
                            onClick={() => undo.mutate({ id: h.id }, { onSettled: refresh })}
                          >
                            Undo
                          </button>
                        )}
                      </SettingRow>
                    ))
                  ) : (
                    <SettingRow title="No maintenance changes yet" />
                  )
                ) : data.groups.some((g) => g.kind === tab) ? (
                  data.groups
                    .filter((g) => g.kind === tab)
                    .map((g) => (
                      <SettingRow key={g.ids[0]} title={g.title} help={g.point}>
                        <div className={styles.reviewTabs}>
                          {g.ids.map((id, i) => (
                            <button
                              type="button"
                              className={controls.secondary}
                              key={id}
                              onClick={() => setReview(id)}
                            >
                              {g.ids.length === 1 ? "Review" : `Pair ${i + 1}`}
                            </button>
                          ))}
                        </div>
                      </SettingRow>
                    ))
                ) : (
                  <SettingRow
                    title={tab === "question" ? "No questions waiting" : "No suggestions waiting"}
                  />
                )}
              </Rows>
            </>
          )}
        </>
      )}
      {review && (
        <ConflictReview
          id={review}
          close={() => {
            setReview(undefined);
            refresh();
          }}
        />
      )}
    </>
  );
}

function UpdateGroup({
  group,
  busy,
  onApply,
}: {
  group: HostResult<"maintenanceReport">["updates"][number];
  busy: boolean;
  onApply(ids: string[]): void;
}) {
  const [ids, setIds] = useState<string[]>([]);
  return (
    <details className={styles.updateGroup}>
      <summary>
        {group.title} · {group.choices.length} possible updates
      </summary>
      <p>{group.project} · Proposed current memory</p>
      <strong>{group.title}</strong>
      <p>{group.body}</p>
      <p>
        Select up to five notes that this fully replaces. The selected notes will remain in history.
        Review partial changes separately.
      </p>
      {group.choices.map((c) => (
        <label key={c.id}>
          <input
            type="checkbox"
            checked={ids.includes(c.id)}
            disabled={busy || (!ids.includes(c.id) && ids.length >= 5)}
            onChange={(event) =>
              setIds(event.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))
            }
          />
          <strong>{c.title}</strong>
          <p>{c.body}</p>
          <small>{c.point}</small>
        </label>
      ))}
      <button
        type="button"
        className={controls.secondary}
        disabled={busy || !ids.length}
        onClick={() => onApply(ids)}
      >
        Replace selected notes ({ids.length})
      </button>
    </details>
  );
}
