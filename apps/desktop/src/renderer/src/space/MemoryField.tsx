import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { KIND } from "../panel/labels";
import { useAppState } from "../state/app-state";
import type { Star, Topic } from "./galaxy/dynamics";
import { WorldMark } from "./galaxy/Marks";
import type { Knowledge } from "./knowledge";

const count = 18;
export function MemoryField({
  star,
  index,
  planet,

  read,
}: {
  star: Star;
  index: Knowledge;
  planet?: Topic;

  read: (id: string) => void;
}) {
  const [app, dispatch] = useAppState();
  const [page, setPage] = useState(0);
  const [selected, select] = useState<string>();
  const map = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = planet ? [...planet.list, ...planet.also] : star.free;
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / count) - 1)) * count;
  const related = Array.from(index.neighbors.get(selected ?? "") ?? []).flatMap((id) => {
    const dest = index.byId.get(id);
    return dest
      ? [{ id, label: [dest.star.name, dest.topic?.name ?? "Loose", dest.title].join(" / ") }]
      : [];
  });
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (
      !selected ||
      app.sheet ||
      app.paletteOpen ||
      app.activityOpen ||
      app.moonMenu ||
      app.editing !== "none"
    )
      return;
    function closeLinks(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        select(undefined);
      }
    }
    window.addEventListener("keydown", closeLinks, true);
    return () => window.removeEventListener("keydown", closeLinks, true);
  }, [selected, app.sheet, app.paletteOpen, app.activityOpen, app.editing, app.moonMenu]);
  // Only measure the active page. Branches join the owning topic to each
  // member. A dashed end means the record lives in a different topic.
  useLayoutEffect(() => {
    const root = map.current;
    if (!root || !planet || start > rows.length) return;
    const core = root.querySelector<HTMLElement>(".topicCore");
    if (!core) return;
    const members = Array.from(root.querySelectorAll<HTMLElement>(".member"));
    const paths = root.querySelectorAll("path[data-branch]");
    const draw = () => {
      const frame = root.getBoundingClientRect();
      const circle = core.getBoundingClientRect();
      const cx = circle.left - frame.left + circle.width / 2;
      const cy = circle.top - frame.top + circle.height / 2;
      for (const [i, node] of members.entries()) {
        const box = node.getBoundingClientRect();
        const left = box.left - frame.left < cx;
        const x = (left ? box.right - 7 : box.left + 7) - frame.left;
        const y = box.top - frame.top + 13;
        const source = cx + (left ? -1 : 1) * circle.width * 0.39;
        const mid = (x + source) / 2;
        paths[i]?.setAttribute("d", `M${source} ${cy} C${mid} ${cy} ${mid} ${y} ${x} ${y}`);
      }
    };
    const observer = new ResizeObserver(draw);
    for (const node of [root, core, ...members]) observer.observe(node);
    draw();
    return () => observer.disconnect();
  }, [planet, start, rows.length]);
  const controls = (
    <button
      type="button"
      onClick={() => dispatch({ type: "organize", owner: star.id, topic: planet?.id })}
    >
      Organize topics
    </button>
  );
  if (!planet)
    return (
      <div className="systemTools">
        <h2 tabIndex={-1} ref={heading}>
          {star.name}
        </h2>
        <select
          aria-label="Enter topic or open loose memory"
          value=""
          onChange={(event) => {
            const id = event.target.value;
            if (star.topics.some((t) => t.id === id)) dispatch({ type: "enterTopic", id });
            else if (id) read(id);
          }}
        >
          <option value="">
            {star.topics.length || rows.length ? "Find in system" : "No memories yet"}
          </option>
          {star.topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.list.length})
            </option>
          ))}
          {rows.map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
              {m.dependencyChanged ? " — Dependency changed" : ""}
            </option>
          ))}
        </select>
        {controls}
      </div>
    );
  return (
    <section className="interior" aria-label="Topic">
      <header>
        <button
          type="button"
          onClick={() => (selected ? select(undefined) : dispatch({ type: "enterTopic" }))}
        >
          ← {selected ? "Back" : star.name}
        </button>
        {controls}
      </header>
      <div className="topicMap" ref={map}>
        <svg className="branches" aria-hidden="true">
          {rows.slice(start, start + count).map((m) => (
            <path
              key={m.id}
              data-branch=""
              strokeDasharray={planet.also.includes(m) ? "4 5" : undefined}
            />
          ))}
        </svg>
        <div className="topicIdentity">
          <div className="topicCore">
            <WorldMark index={planet.slot + star.i * 3} count={planet.list.length} />
          </div>
          <h2 tabIndex={-1} ref={heading}>
            {planet.name}
          </h2>
          <p>
            {planet.list.length} {planet.list.length === 1 ? "home memory" : "home memories"}
            {planet.also.length > 0 && " / " + planet.also.length + " also listed here"}
          </p>
        </div>
        <nav aria-label="Topic memories" data-small={rows.length <= 3 ? "" : undefined}>
          {rows.slice(start, start + count).map((m) => {
            const secondary = planet.also.includes(m);
            const home = secondary ? index.byId.get(m.id)?.topic : undefined;
            const linked = index.neighbors.has(m.id);
            return (
              <div
                key={m.id}
                className="member"
                data-match={
                  app.searchLit.includes(m.id) || related.some((r) => r.id === m.id)
                    ? ""
                    : undefined
                }
              >
                <button
                  type="button"
                  data-body={m.id}
                  onClick={() => read(m.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    dispatch({ type: "openMoonMenu", id: m.id, x: e.clientX, y: e.clientY });
                  }}
                >
                  <strong>{m.title}</strong>
                  <small>
                    {KIND[m.kind]}
                    {m.pinned && " / Pinned"}
                    {secondary && " / Also here from " + (home?.name ?? "Loose")}
                    {m.dependencyChanged && " / ◯ Dependency changed"}
                  </small>
                </button>
                {linked && (
                  <button
                    type="button"
                    aria-expanded={selected === m.id}
                    onClick={() => select(selected === m.id ? undefined : m.id)}
                  >
                    Links
                  </button>
                )}
                {selected === m.id &&
                  related.map((r) => (
                    <button type="button" key={r.id} onClick={() => read(r.id)}>
                      ↗ {r.label}
                    </button>
                  ))}
              </div>
            );
          })}
        </nav>
      </div>
      {!rows.length && <p>No memories yet. Use Organize topics to move memories here.</p>}
      {start > 0 && (
        <button
          type="button"
          onClick={() => {
            select(undefined);
            setPage(start / count - 1);
            heading.current?.focus();
          }}
        >
          Previous
        </button>
      )}
      {start + count < rows.length && (
        <button
          type="button"
          onClick={() => {
            select(undefined);
            setPage(start / count + 1);
            heading.current?.focus();
          }}
        >
          Show {Math.min(count, rows.length - start - count)} more
        </button>
      )}
    </section>
  );
}
