import type { MemoryListRow, ProjectSummary } from "@kepler/backend/protocol";
import { useId, useMemo, useState } from "react";
import controls from "../../components/controls.module.css";
import { ChevronIcon } from "../../components/icons";
import { ProjectIcon } from "../../components/ProjectIcon";
import { KINDS_PLURAL } from "../project/OverviewTab";
import { kindCounts } from "../project-stats";
import { memoriesLabel, type ProjectStats, sessionsLabel } from "../projects-model";
import { ago, STRIP_DAYS } from "./activity";
import styles from "./ProjectRow.module.css";

export function ProjectHeader({ id, count }: { id: string; count: number }) {
  return (
    <div className={styles.header}>
      <h2 id={id}>
        Projects <span>{count}</span>
      </h2>
      <span>Memories</span>
      <span>Sessions</span>
      <span>Last active</span>
    </div>
  );
}

function LastActive({ at }: { at: string | null }) {
  return at ? (
    <time dateTime={at} title={new Date(at).toLocaleString()}>
      <span className={styles.hidden}>Active </span>
      {ago(at)}
    </time>
  ) : (
    <span>No activity</span>
  );
}

export function PersonalRow({ stats, onOpen }: { stats: ProjectStats; onOpen(): void }) {
  const id = useId();
  return (
    <button
      type="button"
      className={styles.personal}
      aria-label="About me"
      aria-describedby={id}
      onClick={onOpen}
    >
      <span className={styles.emblem}>
        <ProjectIcon project={null} />
      </span>
      <span className={styles.identity}>
        <span className={styles.name}>About me</span>
        <span className={styles.description} id={id}>
          {memoriesLabel(stats.memories)} and {sessionsLabel(stats.sessions)} outside projects
        </span>
      </span>
      <ChevronIcon />
    </button>
  );
}

export function ProjectRow({
  project,
  stats,
  series,
  rows,
  onOpen,
}: {
  project: ProjectSummary;
  starIndex: number;
  stats: ProjectStats;
  series: readonly number[];
  rows: readonly MemoryListRow[];
  onOpen(): void;
}) {
  const id = useId();
  // Mount charts on first use and keep them inert on collapse so the transition can reverse.
  const [open, setOpen] = useState<boolean>();
  const expanded = open === true;
  const { name, memoryCount, description } = project;
  return (
    <li className={styles.item} data-expanded={expanded || undefined}>
      <button
        type="button"
        className={styles.row}
        aria-labelledby={id}
        aria-describedby={`${id}-stats`}
        aria-expanded={expanded}
        aria-controls={`${id}-detail`}
        onClick={() => setOpen(!expanded)}
      >
        <span className={styles.emblem}>
          <ProjectIcon project={project} />
        </span>
        <span className={styles.identity}>
          <span className={styles.name} id={id}>
            {name}
          </span>
          {description.trim() && <span className={styles.description}>{description}</span>}
        </span>
        <span className={styles.stats} id={`${id}-stats`}>
          <span className={styles.figure}>
            {memoryCount.toLocaleString()}
            <span className={styles.unit}>{memoryCount === 1 ? " memory" : " memories"}</span>
          </span>{" "}
          <span className={styles.figure}>
            {stats.sessions.toLocaleString()}
            <span className={styles.unit}>{stats.sessions === 1 ? " session" : " sessions"}</span>
          </span>{" "}
          <LastActive at={stats.lastActivity} />
        </span>
        <span className={styles.chevron}>
          <ChevronIcon />
        </span>
      </button>
      <div className={styles.fold} id={`${id}-detail`} inert={!expanded} aria-hidden={!expanded}>
        <div className={styles.clip}>
          {open !== undefined && (
            <div className={styles.details}>
              <Activity series={series} />
              <Breakdown rows={rows} projectId={project.id} />
              <div className={styles.actions}>
                <button className={controls.secondary} type="button" onClick={onOpen}>
                  Open project <ChevronIcon />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

const dateLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function Activity({ series }: { series: readonly number[] }) {
  const total = series.reduce((a, b) => a + b, 0);
  const peak = Math.max(1, ...series);
  const today = new Date();
  const day = (index: number) =>
    dateLabel.format(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() - STRIP_DAYS + 1 + index),
    );
  return (
    <section>
      <h3>Last 30 days</h3>
      <p>{memoriesLabel(total)} added</p>
      <div
        className={styles.plot}
        role="img"
        aria-label={
          series
            .map((n, i) => (n ? `${day(i)}, ${memoriesLabel(n)}` : ""))
            .filter(Boolean)
            .join(". ") || "No memories added"
        }
      >
        {series.map((n, i) => (
          <span key={day(i)} title={`${day(i)}: ${memoriesLabel(n)}`} data-on={n || undefined}>
            <span className={styles.bar} style={{ height: n ? `${(100 * n) / peak}%` : 2 }} />
          </span>
        ))}
      </div>
      <div className={styles.axis}>
        <span>{day(0)}</span>
        <span>Today</span>
      </div>
    </section>
  );
}

function Breakdown({ rows, projectId }: { rows: readonly MemoryListRow[]; projectId: string }) {
  const kinds = useMemo(
    () => kindCounts(rows.filter((row) => row.projectId === projectId && !row.archived)),
    [rows, projectId],
  );
  const total = kinds.reduce((n, item) => n + item.count, 0);
  return (
    <section className={styles.kinds}>
      <h3>Memories by type</h3>
      {total === 0 ? (
        <p>No memories yet</p>
      ) : (
        <dl>
          {kinds.map(({ kind, count }) => (
            <div key={kind}>
              <dt>{KINDS_PLURAL[kind]}</dt>
              <dd>
                <span className={styles.track}>
                  <span className={styles.share} style={{ width: `${(100 * count) / total}%` }} />
                </span>
                {count.toLocaleString()}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
