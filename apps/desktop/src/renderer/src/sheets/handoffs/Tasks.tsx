import type { HandoffDetail } from "@kepler/backend/protocol";
import { useId, useLayoutEffect, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import { ChecklistIcon, ChevronIcon } from "../../components/icons";
import { Check, OpenTask } from "./Marks";
import styles from "./Tasks.module.css";

type Tasks = HandoffDetail["tasks"];
type Filter = "All" | "Remaining" | "Completed";
function Task({
  task,
  expanded,
  toggle,
}: {
  task: Tasks[number];
  expanded: boolean;
  toggle?: () => void;
}) {
  const id = useId();
  const [open, show] = useState(expanded);
  const explanation = task.details || task.verify;
  return (
    <div className={styles.item} data-done={task.done}>
      <div className={styles.row}>
        <label className={styles.check}>
          <input
            type="checkbox"
            disabled={!toggle}
            aria-label={task.text}
            checked={task.done}
            onChange={toggle}
          />
          {task.done ? <Check /> : <OpenTask />}
          {!explanation && <span>{task.text}</span>}
        </label>
        {explanation && (
          <button
            type="button"
            className={styles.expand}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => show(!open)}
          >
            <span>{task.text}</span>
            <ChevronIcon />
          </button>
        )}
      </div>
      {explanation && (
        <div id={id} className={styles.explanation} data-fold="" hidden={!open}>
          {task.details && <p>{task.details}</p>}
          {task.verify && (
            <div className={styles.verify}>
              <strong>How to verify</strong>
              <p>{task.verify}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function TaskList({
  d,
  edit,
  full = false,
  viewAll,
}: {
  d: HandoffDetail;
  edit?: (tasks: Tasks) => void;
  full?: boolean;
  viewAll?: () => void;
}) {
  const [filter, choose] = useState<Filter>("All");
  const mixed = d.done > 0 && d.done < d.total;
  const active = full || mixed ? filter : "All";
  const counts = { All: d.total, Remaining: d.total - d.done, Completed: d.done };
  const limit = 5;
  const truncated = viewAll && d.total > limit;
  // Only sort the display copy. Updates and historical snapshots retain the author's order.
  const tasks =
    viewAll || full ? [...d.tasks].sort((a, b) => Number(a.done) - Number(b.done)) : d.tasks;
  const filtered = tasks.filter((t) => active === "All" || t.done === (active === "Completed"));
  const visible = truncated ? filtered.slice(0, limit) : filtered;
  const list = useRef<HTMLElement>(null);
  const pendingFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    // Saving disables checkboxes briefly. Filtering or sorting can move the checked task away.
    if (!edit || pendingFocus.current === null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    if (document.activeElement !== document.body) return;
    const rows = list.current?.querySelectorAll<HTMLInputElement>("input");
    const target =
      rows?.[index] ??
      rows?.[rows.length - 1] ??
      list.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    target?.focus();
  }, [edit]);
  if (!d.total)
    return (
      <div className={styles.empty}>
        <ChecklistIcon />
        No tasks recorded
      </div>
    );
  return (
    <section ref={list} className={styles.card} aria-label="Task list">
      <div className={styles.heading}>
        <h3>
          <ChecklistIcon />
          Tasks
        </h3>
        <span className={styles.count}>
          {d.done} of {d.total}
        </span>
        {full ? (
          <span className={styles.state}>
            {d.total === d.done ? "All done" : `${d.total - d.done} remaining`}
          </span>
        ) : truncated ? (
          <button type="button" className={controls.button} onClick={viewAll}>
            View all {d.total} tasks
          </button>
        ) : (
          mixed && (
            <button
              type="button"
              className={controls.button}
              onClick={() => choose(active === "All" ? "Remaining" : "All")}
            >
              {active === "All" ? "Hide completed" : "Show completed"}
            </button>
          )
        )}
      </div>
      <progress
        className={styles.meter}
        aria-label="Tasks completed"
        value={d.done}
        max={d.total}
      />
      {full && (
        <nav className={styles.filters} aria-label="Filter tasks">
          {(["All", "Remaining", "Completed"] as const).map((name) => (
            <button
              type="button"
              className={controls.button}
              aria-pressed={name === active}
              key={name}
              onClick={() => choose(name)}
            >
              {name} <span>{counts[name]}</span>
            </button>
          ))}
        </nav>
      )}
      {visible.map((t, index) => (
        <Task
          key={t.id}
          task={t}
          expanded={full && !t.done}
          toggle={
            edit
              ? () => {
                  if (list.current?.contains(document.activeElement)) pendingFocus.current = index;
                  edit(d.tasks.map((u) => (u === t ? { ...t, done: !t.done } : u)));
                }
              : undefined
          }
        />
      ))}
      {!visible.length && (
        <p className={styles.blank}>
          {active === "Remaining" ? "All tasks completed." : "No completed tasks yet."}
        </p>
      )}
    </section>
  );
}
