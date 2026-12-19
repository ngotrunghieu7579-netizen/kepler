import type { HandoffDetail, HandoffWork } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import controls from "../../components/controls.module.css";
import {
  ActivityIcon,
  ChecklistIcon,
  ChevronIcon,
  ClearIcon,
  HandoffIcon,
  LinkIcon,
  MemoryIcon,
  PlusIcon,
} from "../../components/icons";
import { useMemories, useProjects, useSkills } from "../../data/queries";
import { claims, message, request } from "./api";
import s from "./Handoffs.module.css";
import { Branch, Next, Target } from "./Marks";

type Props = {
  project: string;
  original?: HandoffDetail;
  successor?: boolean;
  saved: (id: string, scope: string) => void;
  cancel: () => void;
};
const groups = [
  ["Pull requests", ["pull_requests"]],
  [
    "Context",
    [
      "requirements",
      "decisions",
      "blockers",
      "errors",
      "questions",
      "environment",
      "dependencies",
      "links",
    ],
  ],
  ["Changes and verification", ["files", "repository", "branch", "commits", "tests", "unverified"]],
] as const;
const records = {
  decisions: { noun: "decision", fields: ["decision", "reason"], options: [] },
  files: {
    noun: "file",
    fields: ["path", "description"],
    options: ["created", "modified", "deleted"],
  },
  tests: {
    noun: "test",
    fields: ["name", "details"],
    options: ["unverified", "passed", "failed", "skipped"],
  },
} as const;
type Group = keyof typeof records;
function Entries({ kind, original }: { kind: Group; original?: HandoffDetail }) {
  const { noun, fields, options } = records[kind];
  const [rows, setRows] = useState(() =>
    (original?.[kind] ?? []).map((item) => ({
      key: crypto.randomUUID(),
      item: item as Record<string, string>,
    })),
  );
  return (
    <div>
      <h3>{kind[0]?.toUpperCase() + kind.slice(1)}</h3>
      {rows.map(({ key, item }) => (
        <div key={key} className={s.record}>
          {options.length > 0 && (
            <label className={s.field}>
              {kind === "files" ? "Change" : "Result"}
              <select
                name={`${kind}-state`}
                defaultValue={item.change ?? item.result ?? options[0]}
              >
                {options.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
          {fields.map((field) => (
            <label key={field} className={s.field}>
              {field[0]?.toUpperCase() + field.slice(1)}
              <textarea
                required={field === fields[0]}
                name={`${kind}-${field}`}
                defaultValue={item[field]}
              />
            </label>
          ))}
          <button
            className={controls.button}
            type="button"
            onClick={() => setRows(rows.filter((r) => r.key !== key))}
          >
            Remove {noun}
          </button>
        </div>
      ))}
      <button
        type="button"
        className={controls.secondary}
        onClick={() => setRows([...rows, { key: crypto.randomUUID(), item: {} }])}
      >
        Add {noun}
      </button>
    </div>
  );
}
const lines = (value: string) =>
  value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
function extras(data: FormData, original?: HandoffDetail) {
  const out: Record<string, unknown> = {};
  for (const [, keys] of groups)
    for (const key of keys) {
      if (key in records) {
        const [main, detail] = records[key as Group].fields;
        const notes = data.getAll(`${key}-${detail}`),
          states = data.getAll(`${key}-state`);
        out[key] = data.getAll(`${key}-${main}`).map((v, j) => ({
          [main]: String(v).trim(),
          [detail]: String(notes[j] ?? "").trim() || undefined,
          ...(states[j] ? { [key === "files" ? "change" : "result"]: states[j] } : {}),
        }));
      } else {
        const v = String(data.get(key) ?? "").trim();
        const prior = original?.[key];
        out[key] = ["repository", "branch", "environment"].includes(key)
          ? v || undefined
          : Array.isArray(prior) && prior.join("\n") === v
            ? prior
            : lines(v);
      }
    }
  return out;
}
function LinkPicker({
  label,
  options,
  ids,
  change,
}: {
  label: string;
  options: { id: string; name: string }[];
  ids: string[];
  change: (v: string[]) => void;
}) {
  return (
    <div className={s.field}>
      {label}
      <select aria-label={label} value="" onChange={(e) => change([...ids, e.target.value])}>
        <option value="" disabled>
          Choose {label.toLowerCase()}
        </option>
        {options
          .filter((x) => !ids.includes(x.id))
          .map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
      </select>
      {ids.map((id) => (
        <div className={s.between} key={id}>
          {options.find((x) => x.id === id)?.name ?? "Unavailable"}
          <button
            type="button"
            className={controls.button}
            onClick={() => change(ids.filter((x) => x !== id))}
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}
export function Editor({ project, original: d, successor, saved, cancel }: Props) {
  const client = useQueryClient();
  const [note, setNote] = useState(successor ? "" : (d?.continuation_prompt ?? ""));
  const [scope, setScope] = useState(project || "general");
  const projects = useProjects().data ?? [];
  const memories = useMemories({ project: scope === "general" ? null : scope });
  const skills = useSkills();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [tasks, setTasks] = useState(d?.tasks ?? []);
  function changeTask(task: HandoffDetail["tasks"][number], patch: Partial<typeof task>) {
    setTasks((current) => current.map((t) => (t.id === task.id ? { ...t, ...patch } : t)));
  }
  const [links, setLinks] = useState({
    memories: d?.memories ?? [],
    used_skills: d?.used_skills ?? [],
    required_skills: d?.required_skills ?? [],
  });
  const [objective, setObjective] = useState(d?.objective ?? ""),
    [title, setTitle] = useState(d?.title ?? "");
  async function submit(data: FormData, draft: boolean) {
    setBusy(true);
    setError("");
    try {
      const summary = String(data.get("summary") ?? "").trim(),
        description = String(data.get("description") ?? "").trim();
      if (tasks.some((t) => !t.text.trim() && (t.details?.trim() || t.verify?.trim())))
        throw Error("Name the task before saving its details.");
      const work: HandoffWork = {
        ...extras(data, d),
        ...links,
        title,
        continuation_prompt: String(data.get("continuation_prompt") ?? "").trim() || undefined,
        objective: objective.trim() || undefined,
        description: description || undefined,
        summary: summary || undefined,
        tasks: tasks
          .filter((t) => t.text.trim())
          .map((t) => ({
            ...t,
            details: t.details?.trim() || undefined,
            verify: t.verify?.trim() || undefined,
          })),
        next_steps: lines(String(data.get("next_steps") ?? "")),
      };
      if (!work.objective && !work.tasks.some((t) => !t.done) && !work.next_steps?.length)
        throw Error("Add an objective, unfinished task or next step.");
      const result =
        d && !successor
          ? await request("update", {
              id: d.id,
              expected_version: d.revision,
              claim_token: claims.get(d.id),
              patch: { ...work, continuation_prompt: work.continuation_prompt ?? null },
            })
          : await request("create", {
              ...work,
              ...(scope === "general" ? { general: true } : { project: scope }),
              status: draft ? "draft" : "open",
              ...(d && successor
                ? {
                    parent_id: d.id,
                    parent_expected_version: d.revision,
                    claim_token: claims.get(d.id),
                  }
                : {}),
            });
      if (successor && d) claims.delete(d.id);
      await client.invalidateQueries({ queryKey: ["handoffs"] });
      saved(result.id, scope);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className={s.editor}
      onSubmit={(e) => {
        e.preventDefault();
        void submit(
          new FormData(e.currentTarget),
          (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "draft",
        );
      }}
    >
      <div>
        <h2>
          <HandoffIcon />
          {successor ? "Continue in a new handoff" : d ? "Edit handoff" : "New handoff"}
        </h2>
        {successor && (
          <p>
            Publishing archives the original and links both entries. Evidence stays in its history.
          </p>
        )}
        <div className={s.editorHead}>
          <label className={s.field}>
            Title
            <input
              required
              maxLength={240}
              value={title}
              placeholder="What needs to continue?"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className={s.field}>
            Project
            <select
              value={scope}
              disabled={!!d}
              onChange={(e) => {
                setScope(e.target.value);
                setLinks({ memories: [], used_skills: [], required_skills: [] });
              }}
            >
              <option value="general">General</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={s.field}>
          <span>
            <Target />
            Objective
          </span>
          <textarea
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="What should someone be able to do, and why does it matter?"
          />
        </label>
        <label className={s.field}>
          <span>
            <ActivityIcon />
            Progress
          </span>
          <textarea
            name="summary"
            defaultValue={d?.summary}
            placeholder="What changed, how does it work, and what did you check? Mention relevant files or commands."
          />
        </label>
        <label className={s.field}>
          <span>
            <HandoffIcon />
            Note for the next agent
          </span>
          <textarea
            name="continuation_prompt"
            maxLength={1200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Copy prompt includes this note. Leave blank to use the standard prompt."
          />
        </label>
        <div className={s.between}>
          <h3>
            <ChecklistIcon />
            Tasks
          </h3>
          <button
            className={controls.secondary}
            type="button"
            onClick={() => setTasks([...tasks, { text: "", done: false, id: crypto.randomUUID() }])}
          >
            <PlusIcon />
            Add task
          </button>
        </div>
        {tasks.map((task, n) => (
          <div className={s.editTask} key={task.id}>
            <div className={s.line}>
              <input
                type="checkbox"
                aria-label={`Done ${n + 1}`}
                checked={task.done}
                onChange={() => changeTask(task, { done: !task.done })}
              />
              <input
                type="text"
                aria-label={`Task ${n + 1}`}
                value={task.text}
                placeholder="Name one action and its outcome"
                required={!!(task.details?.trim() || task.verify?.trim())}
                onChange={(e) => changeTask(task, { text: e.target.value })}
              />
              <button
                type="button"
                className={controls.icon}
                title="Remove task"
                aria-label={`Remove task ${n + 1}`}
                onClick={() => setTasks(tasks.filter((t) => t !== task))}
              >
                <ClearIcon />
              </button>
            </div>
            <details>
              <summary>
                Task details and verification
                <ChevronIcon />
              </summary>
              <label className={s.field}>
                What to do and why
                <textarea
                  aria-label={`Task ${n + 1} details`}
                  value={task.details ?? ""}
                  onChange={(e) => changeTask(task, { details: e.target.value })}
                  placeholder="Explain the problem, where to start and what matters. Include a file or command when useful."
                />
              </label>
              <label className={s.field}>
                How to verify
                <textarea
                  aria-label={`Task ${n + 1} verification`}
                  value={task.verify ?? ""}
                  onChange={(e) => changeTask(task, { verify: e.target.value })}
                  placeholder="What should happen? Include any checks already run and their actual results."
                />
              </label>
            </details>
          </div>
        ))}

        <label className={s.field}>
          <span>
            <Next />
            Next steps
          </span>
          <textarea
            name="next_steps"
            defaultValue={d?.next_steps?.join("\n")}
            placeholder="Where should the next person start? Give one concrete action per line."
          />
        </label>
        {(memories.data ?? []).some((m) => m.pinned) && (
          <fieldset className={s.suggestions}>
            <legend>Suggested facts</legend>
            {memories.data
              ?.filter((m) => m.pinned)
              .slice(0, 5)
              .map((m) => (
                <label key={m.id}>
                  <input
                    type="checkbox"
                    checked={links.memories.includes(m.id)}
                    onChange={(event) =>
                      setLinks({
                        ...links,
                        memories: event.target.checked
                          ? [...links.memories, m.id]
                          : links.memories.filter((id) => id !== m.id),
                      })
                    }
                  />
                  {m.title}
                  <small>Pinned</small>
                </label>
              ))}
          </fieldset>
        )}
        <details>
          <summary>
            <LinkIcon />
            Description and resources
            <ChevronIcon />
          </summary>
          <label className={s.field}>
            Description
            <textarea name="description" defaultValue={d?.description} />
          </label>
          <LinkPicker
            label="Memories"
            options={(memories.data ?? []).map((m) => ({ id: m.id, name: m.title }))}
            ids={links.memories}
            change={(v) => setLinks({ ...links, memories: v })}
          />
          {(["required_skills", "used_skills"] as const).map((key) => (
            <LinkPicker
              key={key}
              label={key === "required_skills" ? "Required skills" : "Used skills"}
              options={(skills.data ?? []).filter((x) => !x.removed && !x.archived)}
              ids={links[key]}
              change={(v) => setLinks({ ...links, [key]: v })}
            />
          ))}
        </details>
        {groups.map(([name, keys]) => (
          <details key={name}>
            <summary>
              {name === "Context" ? <MemoryIcon /> : <Branch />}
              {name}
              <ChevronIcon />
            </summary>
            {keys.map((k) => {
              if (k in records) return <Entries key={k} kind={k as Group} original={d} />;
              const v = d?.[k];
              if (k === "pull_requests")
                return (
                  <label key={k} className={s.field}>
                    GitHub links
                    <textarea
                      aria-label="Pull requests"
                      name={k}
                      placeholder="Paste a PR URL or owner/repo#42, one per line"
                      defaultValue={d?.pull_requests?.join("\n")}
                    />
                    <small>
                      Public PR status refreshes automatically unless disabled in Handoff
                      permissions.
                    </small>
                  </label>
                );
              return (
                <label className={s.field} key={k}>
                  {k[0]?.toUpperCase() + k.slice(1).replaceAll("_", " ")}
                  <textarea
                    name={k}
                    placeholder={
                      ["repository", "branch", "environment"].includes(k)
                        ? undefined
                        : "One entry per line"
                    }
                    defaultValue={Array.isArray(v) ? v.join("\n") : typeof v === "string" ? v : ""}
                  />
                </label>
              );
            })}
          </details>
        ))}
      </div>
      <div className={s.footer}>
        <h3>What the next agent gets</h3>
        <strong>{title || "Untitled handoff"}</strong>
        <p>{objective || "Add an objective to describe the result."}</p>
        {tasks
          .filter((t) => t.text.trim())
          .map((t) => (
            <p className={s.previewTask} key={t.id}>
              {t.done ? "✓" : "○"} {t.text}
            </p>
          ))}
        <h3>Continuation note</h3>
        <pre>{note.trim() || "The standard continuation prompt will be used."}</pre>
        <small>
          {note.trim() ? note.trim().split(/\s+/).length : 0} words, {note.length}/1,200 characters
        </small>
        {links.memories.length > 0 && <p>{links.memories.length} linked memories</p>}

        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
        <div className={s.actions}>
          <button type="submit" className={controls.primary} disabled={busy}>
            {successor ? "Publish successor" : d ? "Save changes" : "Open handoff"}
          </button>
          {!d && (
            <button type="submit" className={controls.secondary} value="draft" disabled={busy}>
              Save draft
            </button>
          )}
          <button type="button" className={controls.button} onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
