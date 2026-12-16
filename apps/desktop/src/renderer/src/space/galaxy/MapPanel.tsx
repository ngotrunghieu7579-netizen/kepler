import type { HostApi } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useMemo, useState } from "react";
import {
  BackIcon,
  ChevronIcon,
  ClearIcon,
  LinkIcon,
  MemoryIcon,
  PinIcon,
  PlusIcon,
  SessionsIcon,
  SpaceIcon,
} from "../../components/icons";
import { ResizeHandle } from "../../components/ResizeHandle";
import { keys, useMemories } from "../../data/queries";
import { rpc } from "../../host";
import { ProjectSystem } from "../../sheets/projects/ProjectSystem";
import { DependencyChanged, dependencyChangedIds } from "../DependencyRings";
import { groupRows, MemoryGroups } from "../PlanetList";
import type { Body, Galaxy, Star } from "./dynamics";
import { StarMark, WorldMark } from "./Marks";

interface Props {
  size: {
    width: number;
    min: number;
    max: number;
    setWidth: (width: number) => void;
    resetWidth: () => void;
  };
  scene: Galaxy;
  pair: [string, string] | null;
  compare: (p: [string, string] | null) => void;
  star: Star;
  selected: string | null | undefined;
  setTopic: (id?: string | null) => void;
  read: (id: string) => void;
  leave: () => void;
  allMemories: boolean;
  showMemories: (show: boolean) => void;
  lit: string | null;
  highlight: (id: string | null) => void;
  undo: string[];
  remember: (list: string[]) => void;
}
type Request = Parameters<HostApi["editTopic"]>[0];
function Collection({
  title,
  icon,
  count,
  children,
  initial = false,
}: {
  title: string;
  icon: ReactNode;
  count: number;
  children: ReactNode;
  initial?: boolean;
}) {
  const [expanded, toggle] = useState(initial);
  if (!count) return null;
  return (
    <section className="collection">
      <button
        className="collectionTitle"
        type="button"
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        {icon}
        <span>{title}</span>
        <span className="quantity">{count}</span>
        <ChevronIcon />
      </button>
      {expanded && <div className="children">{children}</div>}
    </section>
  );
}

export function MapPanel({
  size,
  scene,
  compare,
  pair,
  star,
  selected,
  setTopic,
  read,
  undo,
  remember,
  leave,
  allMemories,
  showMemories,
  highlight,
  lit,
}: Props) {
  const client = useQueryClient();
  const memories = useMemories({ project: star.projectId });
  const groups = groupRows(memories.data ?? []);
  const changed = useMemo(() => dependencyChangedIds([star]), [star]);
  const panelId = useId();
  const sessions = groups.find((g) => g.key === "session_summary")?.rows ?? [];
  const [busy, working] = useState(false);
  const [error, warn] = useState("");
  async function edit(request: Request) {
    if (busy) return;
    working(true);
    warn("");
    try {
      const result = await rpc.call("editTopic", {
        project: star.projectId ?? undefined,
        ...request,
      });
      remember(result.undoId ? [...undo.slice(-19), result.undoId] : undo.slice(0, -1));
      await client.invalidateQueries({ queryKey: keys.spaceScene() });
      compare(null);
      setTopic(request.action === "undo" ? undefined : result.topicId);
      pick([]);
      explain("");
      setForm("");
    } catch (e) {
      warn(e instanceof Error ? e.message : "Couldn't save topics. Try again.");
      if (request.action === "undo") remember([]);
    } finally {
      working(false);
    }
  }
  const [showAll, expand] = useState(false);
  const pinned = star.memories.filter((m) => m.pinned);
  const [hint, explain] = useState("");
  async function suggest() {
    if (busy) return;
    working(true);
    warn("");
    try {
      const result = await rpc.call("listTopics", {
        project: star.projectId ?? undefined,
        suggest: true,
      });
      const group = result.suggestions[0];
      if (!group) {
        explain("No group of three similar memories found. You can still select memories by hand.");
        return;
      }
      expand(true);
      pick(group);
      explain("Review the selected memories, then create a topic or move them to an existing one.");
    } catch (e) {
      warn(e instanceof Error ? e.message : "Couldn't check for similar memories.");
    } finally {
      working(false);
    }
  }
  const [picked, pick] = useState<string[]>([]);
  const [form, setForm] = useState<Request["action"] | "">("");
  const [name, rename] = useState("");
  const [dest, move] = useState("");
  const topic = star.topics.find((t) => t.id === selected);
  const related = scene.pairs.flatMap<[Body, Body]>(({ from, to }) => {
    const belongs = (n: Body) =>
      n.star.id === star.id && (selected === undefined || (n.topic?.id ?? null) === selected);
    if (belongs(from)) return [[from, to]];
    if (belongs(to)) return [[to, from]];
    return [];
  });
  const linked = new Map<Body, Body[]>();
  for (const [source, target] of related) {
    const targets = linked.get(source) ?? [];
    targets.push(target);
    linked.set(source, targets);
  }
  const others = star.topics.filter((t) => t !== topic);
  const rows = topic?.list ?? star.free;
  const shown = showAll ? rows : rows.slice(0, 60);
  const label = topic?.name ?? "Asteroid belt";
  const invalid =
    !name.trim() || star.topics.some((t) => t.name.toLowerCase() === name.trim().toLowerCase());
  function begin(action: Request["action"]) {
    setForm(action);
    rename(action === "rename" ? label : "");
    move(action === "merge" || action === "add_secondary" ? (others[0]?.id ?? "") : "");
  }
  function apply(e: FormEvent) {
    e.preventDefault();
    if (form)
      void edit({
        action: form,
        name: name.trim() || undefined,
        // Secondary topics name only the topic to list in; the memories keep their home.
        id: form === "add_secondary" ? undefined : selected,
        ids: picked,
        destination: dest || null,
      });
  }
  return (
    <aside className="branchPanel" aria-label="Organize topics" style={{ width: size.width }}>
      <ResizeHandle
        edge="left"
        label="Resize the topics panel"
        onReset={size.resetWidth}
        x={{
          measure: () => size.width,
          min: size.min,
          max: () => size.max,
          grow: -1,
          onChange: size.setWidth,
        }}
      />
      <header>
        <ProjectSystem
          index={star.i}
          projectId={star.projectId ?? undefined}
          ramp={star.ramp}
          memories={star.memories.length}
        />
        <h2>{star.name}</h2>
        <button type="button" className="cross" aria-label="Close project" onClick={leave}>
          <ClearIcon />
        </button>
      </header>
      <div className="switcher">
        <button
          type="button"
          aria-label="Topics"
          aria-pressed={!allMemories}
          onClick={() => showMemories(false)}
        >
          <SpaceIcon />
          Topics <span className="quantity">{star.topics.length}</span>
        </button>
        <button
          type="button"
          aria-label="All memories"
          aria-pressed={allMemories}
          onClick={() => showMemories(true)}
        >
          <MemoryIcon />
          All memories <span className="quantity">{star.memories.length}</span>
        </button>
      </div>
      {allMemories ? (
        <MemoryGroups
          groups={groups}
          pending={memories.isPending}
          projectId={star.projectId}
          onOpen={read}
          changed={changed}
        />
      ) : (
        <>
          <div className="branchBody" inert={busy}>
            {selected === undefined && !form && (
              <>
                {[...star.topics, { id: null, name: "Asteroid belt", list: star.free }].map((t) => (
                  <button
                    type="button"
                    key={t.id ?? "free"}
                    className="row"
                    data-belt={!t.id ? "" : undefined}
                    onPointerEnter={() => highlight(t.id)}
                    onPointerLeave={() => highlight(null)}
                    aria-label={t.name + " " + t.list.length}
                    onClick={() => setTopic(selected === t.id ? undefined : t.id)}
                  >
                    <WorldMark
                      index={"slot" in t ? t.slot + star.i * 3 : null}
                      count={t.list.length}
                    />
                    <b>{t.name}</b>
                    <span className="quantity">{t.list.length}</span>
                    <ChevronIcon />
                  </button>
                ))}
                <button
                  className="addTopic"
                  type="button"
                  onClick={() => {
                    pick([]);
                    begin("new");
                  }}
                >
                  <PlusIcon />
                  New topic
                </button>
              </>
            )}
            {selected !== undefined && (
              <>
                <button
                  type="button"
                  className="return"
                  aria-label="← All topics"
                  onClick={() => setTopic(undefined)}
                >
                  <BackIcon /> All topics
                </button>
                <div className="line detail">
                  <WorldMark index={topic ? topic.slot + star.i * 3 : null} count={rows.length} />
                  <strong>{label}</strong>
                  {!topic && star.free.length >= 3 && !form && !picked.length && (
                    <button type="button" onClick={() => void suggest()}>
                      Find similar
                    </button>
                  )}
                  {topic && (
                    <>
                      <button type="button" onClick={() => begin("rename")}>
                        Rename
                      </button>
                      {others.length > 0 && (
                        <button type="button" onClick={() => begin("merge")}>
                          Merge
                        </button>
                      )}
                    </>
                  )}
                </div>
                {!form && hint && <p role="status">{hint}</p>}
                {!form && picked.length > 0 && (
                  <div className="line">
                    <span>{picked.length} selected</span>
                    <button type="button" onClick={() => begin("move")}>
                      Move
                    </button>
                    {topic && others.length > 0 && (
                      <button type="button" onClick={() => begin("add_secondary")}>
                        Also list in…
                      </button>
                    )}
                    <button type="button" onClick={() => begin("new")}>
                      {topic ? "Split off" : "Create topic"}
                    </button>
                  </div>
                )}
              </>
            )}
            {form && (
              <form onSubmit={apply}>
                {form === "new" || form === "rename" ? (
                  <label>
                    {form === "rename"
                      ? "Rename topic"
                      : picked.length
                        ? "New topic for selection"
                        : "New topic"}
                    <input
                      aria-label="Topic name"
                      // biome-ignore lint/a11y/noAutofocus: this form opens on an explicit edit action
                      autoFocus
                      value={name}
                      onChange={(e) => rename(e.target.value)}
                      maxLength={80}
                      placeholder="Topic name"
                    />
                    {name.trim() && invalid && <small>Choose a different name.</small>}
                  </label>
                ) : (
                  <label>
                    {form === "merge"
                      ? "Merge all into"
                      : form === "add_secondary"
                        ? "Also list in"
                        : "Move selection to"}
                    <select
                      required={!topic || form === "merge" || form === "add_secondary"}
                      value={dest}
                      onChange={(e) => move(e.target.value)}
                    >
                      {form === "move" && (
                        <option value="">{topic ? "Asteroid belt" : "Select topic"}</option>
                      )}
                      {others.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="line">
                  <button type="button" onClick={() => setForm("")}>
                    Cancel
                  </button>
                  <button
                    className="save"
                    type="submit"
                    disabled={(form === "new" || form === "rename") && invalid}
                  >
                    {form === "new"
                      ? "Create"
                      : form === "merge"
                        ? "Merge"
                        : form === "move"
                          ? "Move"
                          : form === "add_secondary"
                            ? "List"
                            : "Save"}
                  </button>
                </div>
              </form>
            )}
            {selected !== undefined && (
              <>
                {!rows.length && (
                  <p>No memories here yet. Select memories in another topic to move them here.</p>
                )}
                {shown.map((m) => (
                  <div
                    className="entry"
                    data-hovered={lit === m.id ? "" : undefined}
                    key={m.id}
                    onPointerEnter={() => highlight(m.id)}
                    onPointerLeave={() => highlight(null)}
                  >
                    <input
                      type="checkbox"
                      aria-label={"Select " + m.title}
                      disabled={!!form}
                      checked={picked.includes(m.id)}
                      onChange={(e) =>
                        pick(
                          e.target.checked ? [...picked, m.id] : picked.filter((k) => k !== m.id),
                        )
                      }
                    />
                    <button
                      type="button"
                      data-row-id={m.id}
                      aria-describedby={
                        m.dependencyChanged === true ? `${panelId}-changed-${m.id}` : undefined
                      }
                      onClick={() => read(m.id)}
                    >
                      {m.title}
                    </button>
                    {m.dependencyChanged === true && (
                      <DependencyChanged id={`${panelId}-changed-${m.id}`} />
                    )}
                  </div>
                ))}
                {shown.length < rows.length && (
                  <button type="button" onClick={() => expand(true)}>
                    Show all {rows.length}
                  </button>
                )}
                {topic && (
                  <Collection
                    title="Also in this topic"
                    icon={<SpaceIcon />}
                    count={topic.also.length}
                    initial
                  >
                    {topic.also.map((m) => {
                      const home = star.topics.find((t) => t.list.includes(m));
                      return (
                        <div
                          className="also"
                          key={m.id}
                          data-hovered={lit === m.id ? "" : undefined}
                          onPointerEnter={() => highlight(m.id)}
                          onPointerLeave={() => highlight(null)}
                        >
                          <button
                            type="button"
                            className="open"
                            data-row-id={m.id}
                            onClick={() => read(m.id)}
                          >
                            <span>{m.title}</span>
                            {home && <small>Home: {home.name}</small>}
                          </button>
                          <button
                            type="button"
                            className="remove"
                            disabled={!!form}
                            aria-label={`Remove ${m.title} from ${topic.name}`}
                            onClick={() =>
                              void edit({
                                action: "remove_secondary",
                                ids: [m.id],
                                destination: topic.id,
                              })
                            }
                          >
                            Remove
                          </button>
                        </div>
                      );
                    })}
                  </Collection>
                )}
              </>
            )}
            {selected === undefined && !form && (
              <>
                {!star.memories.length && <p>No memories yet.</p>}
                <Collection title="Pinned" icon={<PinIcon />} count={pinned.length} initial>
                  {pinned.map((m) => (
                    <button type="button" key={m.id} data-row-id={m.id} onClick={() => read(m.id)}>
                      {m.title}
                    </button>
                  ))}
                </Collection>
                <Collection title="Sessions" icon={<SessionsIcon />} count={sessions.length}>
                  {sessions.map((m) => (
                    <button type="button" key={m.id} data-row-id={m.id} onClick={() => read(m.id)}>
                      {m.title}
                    </button>
                  ))}
                </Collection>
              </>
            )}
            {!form && (
              <Collection
                title="Linked memories"
                count={related.length}
                icon={<LinkIcon />}
                initial={selected !== undefined || !!pair}
              >
                {Array.from(linked, ([a, targets]) => (
                  <div className="connection" key={a.id}>
                    <strong>{a.title}</strong>
                    {targets.map((b) => {
                      const local = b.star.id === a.star.id;
                      const owner = local ? (b.topic?.name ?? "Asteroid belt") : b.star.name;
                      const active = pair?.[0] === a.id && pair[1] === b.id;
                      return (
                        <button
                          type="button"
                          key={b.id}
                          aria-pressed={active}
                          aria-label={`${a.title} ↔ ${owner} / ${b.title}`}
                          title={`${owner} / ${b.title}`}
                          onClick={() => compare(active ? null : [a.id, b.id])}
                        >
                          {local ? (
                            <WorldMark index={b.topic ? b.topic.slot + b.star.i * 3 : null} />
                          ) : (
                            <StarMark index={b.star.i} />
                          )}
                          <span>{b.title}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </Collection>
            )}
          </div>
          {error && <div role="alert">{error}</div>}
          {(busy || undo.length > 0) && (
            <footer>
              <span role="status">{busy ? "Saving…" : "Topic changes"}</span>
              <button
                type="button"
                disabled={busy || !undo.length}
                onClick={() => void edit({ action: "undo", undoId: undo.at(-1) })}
              >
                Undo
              </button>
            </footer>
          )}
        </>
      )}
    </aside>
  );
}
