import type { HandoffDetail, HandoffInputs, HandoffResults } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useRef, useState } from "react";
import { ActionMenu } from "../../components/ActionMenu";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import {
  ActivityIcon,
  ArchiveIcon,
  ChecklistIcon,
  ChevronIcon,
  ClockIcon,
  DecisionIcon,
  DocIcon,
  EditIcon,
  FailedIcon,
  FolderIcon,
  HandoffIcon,
  HistoryIcon,
  LinkIcon,
  MemoryIcon,
  NoteIcon,
  SkillsIcon,
  SummarizedIcon,
} from "../../components/icons";
import { ProjectIcon } from "../../components/ProjectIcon";
import { SideHandle } from "../../components/ResizeHandle";
import { SelectionGlide } from "../../components/SelectionGlide";
import { useElementWidth, useStoredSize } from "../../components/sizes";
import { useTravel } from "../../components/useTravel";
import { useMemory, useProjects, useSkill } from "../../data/queries";
import { BY } from "../../panel/labels";
import { date, message, relativeTime, request, useHandoff, useHandoffs } from "./api";
import { Continuation } from "./Continuation";
import { continuationPrompt } from "./continuation-prompt";
import { Editor } from "./Editor";
import { Files, OverviewFiles } from "./Files";
import s from "./Handoffs.module.css";
import { Author, Branch, Check, Clip, Next, OpenTask, PullLink, Status, Target } from "./Marks";

import { TaskList } from "./Tasks";

const tabs = [
  "Overview",
  "Tasks",
  "Changes",
  "Context",
  "Attachments",
  "Skills",
  "History",
] as const;
const tabIcons = {
  Overview: <NoteIcon />,
  Tasks: <ChecklistIcon />,
  Changes: <Branch />,
  Context: <MemoryIcon />,
  Attachments: <Clip />,
  Skills: <SkillsIcon />,
  History: <HistoryIcon />,
};
const headingIcons: Record<string, React.ReactNode> = {
  Objective: <Target />,
  "Work so far": <ActivityIcon />,
  "Next steps": <Next />,
  Links: <LinkIcon />,
  Blockers: <FailedIcon />,
  Errors: <FailedIcon />,
};
type Tab = (typeof tabs)[number];
type Action = "complete" | "force" | "archive" | "delete" | "update";
const actions = {
  complete: "Complete",
  force: "Force release",
  archive: "Archive",
  delete: "Delete forever",
  update: "Publish",
};
function Text({ title, value }: { title: string; value?: string | string[] }) {
  if (!value?.length) return null;
  return (
    <>
      <h3>
        {Object.hasOwn(headingIcons, title) && headingIcons[title]}
        {title}
      </h3>
      {Array.isArray(value) ? (
        <ul>
          {value.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : (
        <p>{value}</p>
      )}
    </>
  );
}
function Resource({ r }: { r: HandoffDetail["resources"][number] }) {
  const [open, setOpen] = useState(false),
    memory = r.type === "memory";
  const readable = open && r.state !== "unavailable";
  const m = useMemory(readable && memory ? r.id : null),
    skill = useSkill(readable && !memory ? r.id : null);
  return (
    <div>
      <div className={s.line}>
        <i className={memory ? s.neutral : s.purple}>{memory ? <MemoryIcon /> : <SkillsIcon />}</i>
        <span>{r.name ?? `Unavailable ${r.type}`}</span>
        {r.state === "current" ? (
          <i className={s.green} title="Current">
            <SummarizedIcon />
          </i>
        ) : (
          <small>{r.state}</small>
        )}
        {r.state !== "unavailable" && (
          <button type="button" className={controls.button} onClick={() => setOpen(!open)}>
            {open ? "Close" : "Read"}
          </button>
        )}
      </div>
      {readable && (
        <pre>
          {memory
            ? (m.data?.memory.body ?? (m.error ? "Memory unavailable" : "Loading…"))
            : (skill.data?.body ?? (skill.error ? "Skill unavailable" : "Loading…"))}
        </pre>
      )}
    </div>
  );
}
/** What may no longer hold, in the same words agents read. */
function Recheck({ items }: { items: NonNullable<HandoffResults["get"]["recheck"]>["items"] }) {
  return (
    <section className={s.next} aria-label="Check before continuing">
      <h3>Check before continuing</h3>
      <ul>
        {items.map((item) => (
          <li key={item.text}>
            {item.text}
            {item.cause === "disagreement" ? (
              <ul>
                {item.memories.map((m) => (
                  <li key={m.id}>
                    {m.title}
                    {m.saved_by && `, saved by ${BY[m.saved_by]}`}
                    {m.session?.title && ` in “${m.session.title}”`}
                  </li>
                ))}
              </ul>
            ) : (
              item.memories.length > 1 && (
                <ul>
                  {item.memories.map((m) => (
                    <li key={m.id}>{m.title}</li>
                  ))}
                </ul>
              )
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
function FilePath({ path }: { path: string }) {
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  if (!split || split === path.length) return <strong>{path}</strong>;
  return (
    <span className={s.path} title={path}>
      <span>{path.slice(0, split)}</span>
      <strong>{path.slice(split)}</strong>
    </span>
  );
}

function Content({
  d,
  tab,
  edit,
  history = false,
  navigate,
}: {
  d: HandoffDetail & { pulls?: HandoffResults["get"]["pulls"] };
  tab: Tab;
  edit?: (tasks: HandoffDetail["tasks"]) => void;
  history?: boolean;
  navigate?: (tab: Tab) => void;
}) {
  if (tab === "Tasks") return history ? null : <TaskList d={d} edit={edit} full />;
  if (tab === "Overview")
    return (
      <>
        <Text title="Objective" value={d.objective} />
        {!!d.next_steps?.length && (
          <section className={s.next}>
            <Text title="Next steps" value={d.next_steps} />
          </section>
        )}
        {d.total > 0 && (
          <TaskList d={d} edit={edit} viewAll={navigate && (() => navigate("Tasks"))} />
        )}
        <Text title="Work so far" value={d.summary} />
        <Text title="Note for the next agent" value={d.continuation_prompt} />
        {navigate && !!d.attachment_ids?.length && (
          <OverviewFiles d={d} viewAll={() => navigate("Context")} />
        )}
        <Text title="Background" value={d.description} />
        <Text title="Requirements" value={d.requirements} />
      </>
    );
  if (
    tab === "Changes" &&
    ![d.repository, d.branch, d.commits, d.pull_requests, d.files, d.tests, d.unverified].some(
      (x) => x?.length,
    )
  )
    return history ? null : (
      <div className={s.blank}>
        <Branch />
        No changes or tests recorded
      </div>
    );
  if (tab === "Changes")
    return (
      <>
        {(d.repository || d.branch) && (
          <div className={s.repo}>
            {d.repository && (
              <span title="Repository">
                <FolderIcon />
                {d.repository}
              </span>
            )}
            {d.branch && (
              <span title="Branch">
                <Branch />
                <code>{d.branch}</code>
              </span>
            )}
          </div>
        )}
        {!!d.commits?.length && (
          <section className={s.commits}>
            <h3>
              <HistoryIcon />
              Commits <small>{d.commits.length}</small>
            </h3>
            {d.commits.map((commit) => {
              const parts = /^([a-f0-9]{7,64})(?:\s+(?:[—–-]\s+)?([\s\S]*))?$/i.exec(commit);
              return (
                <div key={commit}>
                  {parts ? (
                    <>
                      <code>{parts[1]}</code>
                      {parts[2]}
                    </>
                  ) : (
                    commit
                  )}
                </div>
              );
            })}
          </section>
        )}
        {!!d.pull_requests?.length && (
          <>
            <h3>
              <Branch />
              Pull requests
            </h3>
            {d.pull_requests.map((ref, index) => {
              const pull = d.pulls?.find((p) => p.index === index);
              return pull ? (
                <PullLink
                  key={pull.index}
                  variant="detail"
                  live={!history && (d.pulls?.indexOf(pull) ?? 5) < 5}
                  pull={pull}
                />
              ) : (
                <p key={ref}>{ref}</p>
              );
            })}
          </>
        )}
        <h3>
          <DocIcon />
          Files <small>{d.files?.length ?? 0}</small>
        </h3>
        {d.files?.length ? (
          d.files.map((f) => (
            <div key={f.path} className={s.line}>
              <i
                className={
                  f.change === "deleted"
                    ? s.negative
                    : f.change === "created"
                      ? s.positive
                      : s.neutral
                }
              >
                <DocIcon />
              </i>
              <span>
                <FilePath path={f.path} />
                {f.description && <p>{f.description}</p>}
              </span>
              <small>{f.change}</small>
            </div>
          ))
        ) : (
          <p>No file changes recorded.</p>
        )}
        <h3>
          <ChecklistIcon />
          Verification <small>{d.tests?.length ?? 0}</small>
        </h3>
        {!!d.unverified?.length && (
          <div className={s.pending}>
            <h4>
              <OpenTask />
              Unverified
            </h4>
            <ul>
              {d.unverified.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
        {d.tests?.length ? (
          d.tests.map((t) => (
            <div key={t.name} className={s.line}>
              <i
                className={
                  t.result === "passed" ? s.positive : t.result === "failed" ? s.negative : s.quiet
                }
              >
                {t.result === "passed" ? (
                  <Check />
                ) : t.result === "failed" ? (
                  <FailedIcon />
                ) : (
                  <OpenTask />
                )}
              </i>
              <span>
                {t.name}
                {t.details && <p>{t.details}</p>}
              </span>
              <small>{t.result}</small>
            </div>
          ))
        ) : (
          <p>No tests recorded.</p>
        )}
      </>
    );
  if (
    tab === "Context" &&
    ![
      d.decisions,
      d.blockers,
      d.errors,
      d.questions,
      d.environment,
      d.dependencies,
      d.links,
      d.memories,
    ].some((x) => x?.length)
  )
    return history ? null : (
      <div className={s.blank}>
        <MemoryIcon />
        No context recorded
      </div>
    );
  if (tab === "Context")
    return (
      <>
        {!!d.decisions?.length && (
          <>
            <h3>
              <DecisionIcon />
              Decisions
            </h3>
            {d.decisions.map((a) => (
              <div className={s.decision} key={a.decision}>
                <strong>{a.decision}</strong>
                <p>{a.reason}</p>
              </div>
            ))}
          </>
        )}
        <Text title="Blockers" value={d.blockers} />
        <Text title="Errors" value={d.errors} />
        <Text title="Questions" value={d.questions} />
        <Text title="Environment" value={d.environment} />
        <Text title="Dependencies" value={d.dependencies} />
        <Text title="Links" value={d.links} />
        {!!d.memories?.length && (
          <>
            <h3>
              <MemoryIcon />
              Memories <small>{d.memories.length}</small>
            </h3>
            {d.resources
              .filter((r) => r.type === "memory")
              .map((r) => (
                <Resource key={r.id} r={r} />
              ))}
          </>
        )}
      </>
    );
  if (tab === "Skills" && !d.used_skills?.length && !d.required_skills?.length)
    return history ? null : (
      <div className={s.blank}>
        <SkillsIcon />
        No linked skills
      </div>
    );
  if (tab === "Skills")
    return (
      <>
        {(["required_skills", "used_skills"] as const).map(
          (k) =>
            !!d[k]?.length && (
              <div key={k}>
                <h3>
                  <SkillsIcon />
                  {k === "used_skills" ? "Previously used" : "Required"}{" "}
                  <small>{d[k]?.length ?? 0}</small>
                </h3>
                {d.resources
                  .filter((r) => r.type === "skill" && d[k]?.includes(r.id))
                  .map((r) => (
                    <Resource r={r} key={r.id} />
                  ))}
              </div>
            ),
        )}
      </>
    );
  if (tab === "Attachments") return <Files d={d} editable={!!edit} historical={history} />;
  return null;
}
const events: Record<string, string> = {
  created: "created the handoff",
  attached: "attached a file or link",
  detached: "detached a file or link",
  claim: "claimed the work",
  takeover: "took over the claim",
  update: "updated the handoff",
  published: "published the handoff",
  continued: "published a successor",
  release: "released the claim",
  "forced release": "cleared the claim",
  complete: "completed the work",
  archive: "archived the handoff",
};
function History({ d, select }: { d: HandoffDetail; select: (id: string | null) => void }) {
  const [offset, setOffset] = useState(0),
    [revision, setRevision] = useState<number>();
  const q = useHandoffs("history", { id: d.id, revision, offset });
  if (q.error) return <p role="alert">{message(q.error)}</p>;
  if (!q.data) return <p>Loading history…</p>;
  const snapshot = q.data.snapshot;
  return (
    <>
      <div className={s.actions}>
        {d.parent_id && (
          <button type="button" className={controls.secondary} onClick={() => select(d.parent_id)}>
            Continued from previous handoff
          </button>
        )}
        {d.successor_id && (
          <button
            type="button"
            className={controls.secondary}
            onClick={() => select(d.successor_id)}
          >
            Continued in next handoff
          </button>
        )}
      </div>
      {snapshot ? (
        <>
          <button
            className={controls.secondary}
            type="button"
            onClick={() => setRevision(undefined)}
          >
            Back to revisions
          </button>
          <h3>
            Revision {revision} — {snapshot.title}
          </h3>
          <Status value={snapshot.status} />
          {tabs.slice(0, -1).map((t) => (
            <Content key={t} d={snapshot} tab={t} history />
          ))}
        </>
      ) : (
        <>
          {q.data.items.map((r) => (
            <button
              className={`${controls.button} ${s.event}`}
              type="button"
              key={r.revision}
              onClick={() => setRevision(r.revision)}
            >
              <span className={s.node}>
                {r.event === "attached" || r.event === "detached" ? (
                  <Clip />
                ) : r.event === "complete" ? (
                  <Check />
                ) : r.event === "published" || r.event === "continued" ? (
                  <HandoffIcon />
                ) : (
                  <HistoryIcon />
                )}
              </span>
              <span className={s.eventDetail}>
                <span>
                  <Author name={r.actor.agent} /> {events[r.event] ?? r.event}
                </span>
                <small>{date(r.at)}</small>
              </span>
              <small>Revision {r.revision}</small>
              <ChevronIcon />
            </button>
          ))}
          {offset > 0 && (
            <button
              className={controls.button}
              type="button"
              onClick={() => setOffset(offset - 20)}
            >
              Newer
            </button>
          )}
          {q.data.next_offset !== null && (
            <button
              className={controls.button}
              type="button"
              onClick={() => setOffset(offset + 20)}
            >
              Older
            </button>
          )}
        </>
      )}
    </>
  );
}
function Ownership({ d, now }: { d: HandoffDetail; now: number }) {
  const activity = d.activity_at;
  const deadline = d.takeover_available_at;
  const eligible = deadline ? Date.parse(deadline) : Number.NaN;
  return (
    <div className={s.meta}>
      <span title={d.claimed_at ? `Claimed ${date(d.claimed_at)}` : undefined}>
        Claimed by <Author name={d.claimant?.agent} />
      </span>
      {activity && Number.isFinite(Date.parse(activity)) ? (
        <span title={date(activity)}>
          <ActivityIcon />
          Last active {relativeTime(activity, now)}
        </span>
      ) : (
        <span>Activity unknown</span>
      )}
      {deadline && Number.isFinite(eligible) ? (
        <span title={`Takeover available ${date(deadline)}`}>
          <HandoffIcon />
          {now >= eligible
            ? "Takeover available"
            : `Takeover ${relativeTime(deadline, now, "deadline")}`}
        </span>
      ) : (
        <span>Takeover time unknown</span>
      )}
    </div>
  );
}

export function Reader({
  id,
  select,
  now,
}: {
  id: string;
  select: (v: string | null) => void;
  now: number;
}) {
  const sections = useRef<HTMLElement>(null);
  const aside = useRef<HTMLElement>(null);
  const [columns, measure] = useState<HTMLDivElement | null>(null);
  const sideMax = Math.max(220, Math.min(520, (useElementWidth(columns) ?? 1000) - 380));
  const [side, resizeSide, resetSide] = useStoredSize("handoffs.progress", {
    min: 220,
    max: sideMax,
  });
  const query = useHandoff(id),
    client = useQueryClient(),
    d = query.data;
  const parent = useHandoff(d?.proposed_parent).data;
  const project = useProjects(true).data?.find((p) => p.id === d?.project_id);
  const [tab, setTab] = useState<Tab>("Overview"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const from = useTravel(tabs.indexOf(tab));
  const [confirm, setConfirm] = useState<{ action: Action; version: number }>();
  const [editing, setEditing] = useState<{ original: HandoffDetail; successor: boolean }>();
  if (editing)
    return (
      <Editor
        project={editing.original.project_id ?? "general"}
        {...editing}
        saved={(id) => {
          setEditing(undefined);
          select(id);
        }}
        cancel={() => setEditing(undefined)}
      />
    );
  if (query.error)
    return (
      <div className={s.empty} role="alert">
        {message(query.error)}
        <button type="button" className={controls.secondary} onClick={() => select(null)}>
          Back to list
        </button>
      </div>
    );
  if (!d) return <p>Loading handoff…</p>;
  const active = d.status === "in_progress",
    open = d.status === "open";
  // While an agent works on it, only that agent changes it. Until then it is yours to edit.
  const editable = open || d.status === "draft";
  function navigate(next: Tab) {
    const nav = sections.current;
    nav
      ?.querySelector<HTMLButtonElement>(`button[aria-label="${next}"]`)
      ?.focus({ preventScroll: true });
    nav?.closest("[data-handoff-reader]")?.scrollTo?.(0, 0);
    setTab(next);
  }
  function edit(original: HandoffDetail, successor: boolean) {
    // Pin an automatically selected row before a live list refresh can reorder it.
    select(original.id);
    setEditing({ original, successor });
  }
  async function act(action: Action, patch?: HandoffInputs["update"]["patch"]) {
    if (!d || busy) return;
    select(id);
    setBusy(true);
    setError("");
    try {
      const input = { id, expected_version: confirm?.version ?? d.revision };
      if (action === "update")
        await request("update", {
          ...input,
          patch: patch ?? {},
          publish: !patch,
          parent_expected_version: parent?.revision,
        });
      else await request(action, input);
      await client.invalidateQueries({ queryKey: ["handoffs"] });
      if (action === "delete" || action === "archive") select(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }
  const ask = (action: Action) => setConfirm({ action, version: d?.revision ?? 0 });
  function button(action: Action, primary = false, confirmFirst = false) {
    return (
      <button
        key={action}
        className={
          primary ? controls.primary : action === "archive" ? controls.button : controls.secondary
        }
        type="button"
        disabled={busy}
        onClick={() => (confirmFirst ? ask(action) : void act(action))}
      >
        {action === "archive" ? <ArchiveIcon /> : action === "complete" ? <SummarizedIcon /> : null}
        {actions[action]}
      </button>
    );
  }
  return (
    <>
      <header className={s.readerHead}>
        <div className={s.topRow}>
          <Status value={d.status} label={open ? "Waiting for an agent" : undefined} />
          {d.pulls?.[0] && <PullLink pull={d.pulls[0]} variant="header" />}
          <div className={s.actions}>
            {d.status === "draft" && button("update", true)}
            {open && <Continuation d={d} primary />}
            {editable && (
              <button className={controls.secondary} type="button" onClick={() => edit(d, false)}>
                <EditIcon />
                Edit
              </button>
            )}
            {open && button("complete", false, true)}
            {active && button("force", false, true)}
            {open ? (
              <ActionMenu
                name="Handoff actions"
                entries={[
                  { label: "Create successor", icon: <Next />, run: () => edit(d, true) },
                  { label: "Archive", icon: <ArchiveIcon />, run: () => ask("archive") },
                ]}
              />
            ) : (
              !active &&
              (d.status === "archived"
                ? button("delete", false, true)
                : button("archive", false, true))
            )}
          </div>
        </div>
        <h2>{d.title}</h2>
        <div className={s.meta}>
          <span>
            <ProjectIcon project={project ?? null} />
            {project?.name ?? (d.project_id ? "Project unavailable" : "You & General")}
          </span>
          <span>
            Created by <Author name={d.origin?.agent} />
            {d.origin?.platform &&
              d.origin.platform !== d.origin.agent &&
              ` / ${d.origin.platform}`}
          </span>
          <span title={`Created ${date(d.created_at)}\nUpdated ${date(d.updated_at)}`}>
            <ClockIcon />
            Updated {relativeTime(d.updated_at, now)}
          </span>
        </div>
      </header>
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {d.status !== "archived" && (
        <ol className={s.lifecycle} aria-label="Handoff progress">
          {(["draft", "open", "in_progress", "completed"] as const).map((stage, i) => (
            <li
              key={stage}
              data-active={stage === d.status || undefined}
              aria-current={stage === d.status ? "step" : undefined}
            >
              <Status value={stage} compact />
              {["Draft", "Waiting for an agent", "In progress", "Done"][i]}
            </li>
          ))}
        </ol>
      )}
      <nav ref={sections} className={s.tabs} aria-label="Handoff sections">
        {tabs
          .filter((t) => t !== "Skills" && t !== "Attachments")
          .map((t) => (
            <button
              type="button"
              key={t}
              className={controls.button}
              title={t === "Changes" ? "Code" : t}
              aria-label={t === "Changes" ? "Code" : t}
              aria-pressed={tab === t}
              onClick={() => {
                if (tab !== t) navigate(t);
              }}
            >
              {tabIcons[t]}
              <span>{t === "Changes" ? "Code" : t}</span>
              {t === "Context" && d.attachment_count ? <small>{d.attachment_count}</small> : null}
            </button>
          ))}
        <SelectionGlide />
      </nav>
      <div
        ref={measure}
        className={s.columns}
        style={side ? ({ "--side-width": `${side}px` } as CSSProperties) : undefined}
      >
        <div key={tab} data-arrive="page" data-from={from} className={s.content}>
          {tab === "Overview" && (
            <section className={s.nextAction}>
              <strong>
                {d.questions?.length
                  ? "Open question"
                  : d.blockers?.length
                    ? "Blocked"
                    : d.status === "draft"
                      ? "Ready to publish?"
                      : d.status === "open"
                        ? "Waiting for an agent"
                        : active
                          ? "In progress"
                          : d.status === "archived"
                            ? "Archived"
                            : "Done"}
              </strong>
              <p>
                {d.questions?.[0] ??
                  d.blockers?.[0] ??
                  (d.status === "draft"
                    ? "Check the objective and tasks before publishing."
                    : d.status === "open"
                      ? "Copy the prompt into the session that will continue this work."
                      : active
                        ? "An agent is working on this."
                        : d.summary)}
              </p>
            </section>
          )}
          {tab === "Overview" && d.recheck && <Recheck items={d.recheck.items} />}
          {tab === "History" ? (
            <History d={d} select={select} />
          ) : (
            <Content
              d={d}
              tab={tab}
              navigate={navigate}
              edit={editable && !busy ? (tasks) => void act("update", { tasks }) : undefined}
            />
          )}
          {tab === "Context" && (
            <>
              {!!(d.used_skills?.length || d.required_skills?.length) && (
                <Content d={d} tab="Skills" />
              )}

              <Content
                d={d}
                tab="Attachments"
                edit={editable && !busy ? (tasks) => void act("update", { tasks }) : undefined}
              />
            </>
          )}
        </div>
        <SideHandle
          pane={aside}
          min={220}
          max={sideMax}
          onChange={resizeSide}
          onReset={resetSide}
          label="Resize the handoff progress"
        />
        <aside ref={aside} className={s.aside}>
          {active && (
            <>
              <h3>Who has it</h3>
              <Ownership d={d} now={now} />
            </>
          )}
          <h3>Progress</h3>
          {d.total > 0 && <progress aria-label="Completed tasks" value={d.done} max={d.total} />}
          <p>{d.total > 0 ? `${d.done} of ${d.total} tasks complete` : "No tasks"}</p>
          <h3>Details</h3>
          <dl className={s.properties}>
            <dt>Created</dt>
            <dd>{date(d.created_at)}</dd>
            <dt>Updated</dt>
            <dd>{date(d.updated_at)}</dd>
            <dt>Revision</dt>
            <dd>{d.revision}</dd>
            <dt>ID</dt>
            <dd>
              <code>{d.id}</code>
            </dd>
          </dl>
          {d.status === "open" && (
            <>
              <details className={s.prompt}>
                <summary>Prompt for the next agent</summary>
                <pre>{continuationPrompt(d)}</pre>
              </details>
              <Continuation d={d} />
            </>
          )}
        </aside>
      </div>
      {confirm && (
        <ConfirmDialog
          title={`${actions[confirm.action]} this handoff?`}
          destructive={confirm.action === "delete" || confirm.action === "force"}
          confirmLabel={actions[confirm.action]}
          busy={busy}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() => void act(confirm.action)}
        >
          {confirm.action === "delete"
            ? "The handoff and its revisions will be deleted. Backups may retain copies. Referenced originals and linked handoffs are untouched."
            : confirm.action === "force"
              ? "The previous claim will immediately stop working. Saved progress stays in History."
              : confirm.action === "complete"
                ? d.total > d.done
                  ? "Unfinished tasks will stay unchecked."
                  : "This marks the work as done."
                : "You can still find this handoff using the Archived filter."}
        </ConfirmDialog>
      )}
    </>
  );
}
