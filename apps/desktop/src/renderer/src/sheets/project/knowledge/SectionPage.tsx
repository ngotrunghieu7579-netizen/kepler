import { useEffect, useId, useRef, useState } from "react";
import controls from "../../../components/controls.module.css";
import { contextMenu } from "../../../components/native";
import { useMemoryMenu } from "../../../data/memory-menu";
import { FAILED, formatDay } from "../../../panel/labels";
import { ConflictReview } from "../../../shell/ConflictReview";
import { useAppState } from "../../../state/app-state";
import { type KnowledgeView, labels, type Navigate, type View } from "./api";
import { Citation, type Reference } from "./Citation";
import article from "./Knowledge.module.css";
import { Outdated } from "./Outdated";
import { SubjectSearch } from "./ReadingTools";
import s from "./SectionPage.module.css";

type Statement = KnowledgeView["facets"][number]["statements"][number];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const STATUS: Record<string, string> = {
  superseded: "Replaced",
  conflicting: "Disputed",
  review: "To check",
};
/** Statements per block, as the backend pages them. */
const step = (subject: string | null) => (subject ? 8 : 5);

/** Each memory gets one number, in the order the page first cites it. */
function numbering() {
  const seen = new Map<string, number>();
  return {
    of: (id: string) => {
      const n = seen.get(id) ?? seen.size + 1;
      seen.set(id, n);
      return n;
    },
    known: (id: string) => seen.get(id),
  };
}

/** One section on one page: what is true now, what is undecided, how it got here and the sources. */
export function SectionPage({
  data,
  busy,
  title,
  arrived,
  focus,
  statementOffset,
  statements,
  briefOffset,
  briefs,
  earlier,
  select,
  go,
  organize,
  show,
}: {
  data: KnowledgeView;
  busy: boolean;
  title: string;
  /** The reader came here from another view or page of statements, so focus starts at the title. */
  arrived: boolean;
  focus: (subject: string) => void;
  statementOffset: number;
  statements: (offset: number) => void;
  briefOffset: number;
  briefs: (offset: number) => void;
  /** Asks for the whole timeline. Not given once it has been. */
  earlier?: () => void;
  select: (section: string) => void;
  go: Navigate;
  organize: () => void;
  show: (view: View) => void;
}) {
  const [, dispatch] = useAppState();
  const memoryMenu = useMemoryMenu();
  const [dispute, compare] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const timeline = useId();
  const story = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (arrived) heading.current?.focus();
  }, [arrived]);

  const first = !data.subject && !statementOffset;
  const numbers = numbering();
  const cite = (source: Reference, earlier?: { text: string; at: string }) => (
    <Citation key={source.id} n={numbers.of(source.id)} source={source} earlier={earlier} />
  );
  const sentence = (item: Statement) => (
    <>
      {item.text}
      {item.sources.map((source) => cite(source))}
      {item.support > item.sources.length && (
        <small> and {item.support - item.sources.length} more</small>
      )}
    </>
  );
  const lead = first
    ? (["implementation", "decisions", "constraints"] as const)
        .map((type) => data.facets.find((f) => f.type === type)?.statements[0])
        .find(Boolean)
    : undefined;
  // A change the timeline tells is not said twice.
  const told = new Set(first ? data.timeline.items.map((entry) => entry.id) : []);
  const blocks = data.facets
    .map((f) => ({
      ...f,
      statements: f.statements.filter(
        (item) =>
          item !== lead && !(f.type === "changes" && item.sources.every((m) => told.has(m.id))),
      ),
    }))
    .filter((f) => f.statements.length);
  const names = new Map(data.sections.map((t) => [t.id, t.name]));
  const related = [
    ...data.related.map((t) => ({ ...t, note: `${t.count} linked` })),
    ...data.suggestedSections
      .filter((t) => !data.related.some((r) => r.id === t.id))
      .map((t) => ({ ...t, note: "May relate" })),
  ];
  const checks = [
    data.review.total ? `${data.review.total} to check` : "",
    data.suggestions.length
      ? plural(data.suggestions.length, "suggested section", "suggested sections")
      : "",
  ].filter(Boolean);
  const memories = data.records.items.filter((m) => m.status !== "archived");
  const more = data.facets.some((f) => f.nextOffset !== null);

  // Written in reading order, so the numbers count up down the page.
  return (
    <article className={article.article} aria-label={title} aria-busy={busy || undefined}>
      <header className={s.header}>
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {!!data.current && (
          <p>
            {`Taken from ${plural(data.current, "memory", "memories")}.`}
            {data.lastChanged && ` Last changed ${formatDay(data.lastChanged)}.`}
          </p>
        )}
        {!!checks.length && (
          <button type="button" className={article.attention} onClick={() => show("Review")}>
            {checks.join(", ")} →
          </button>
        )}
      </header>

      {data.subject && (
        <>
          <SubjectSearch focus={focus} subject={data.subject} />
          <h3>{`About “${data.subject}”`}</h3>
          {!data.facets.length && <p>No current sources match this subject in this section.</p>}
        </>
      )}

      {!data.current && (
        <p className={s.lead}>
          {data.review.total
            ? "Nothing here is settled yet. Check the memories below before relying on them."
            : data.active
              ? "Only replaced memories are left here."
              : "No active memories here yet. Save a memory or file existing ones in this section."}
        </p>
      )}
      {!data.archived && !data.active && (
        <button type="button" className={controls.button} onClick={organize}>
          {data.section && data.section !== "unfiled"
            ? "File existing memories"
            : "Create a section"}
        </button>
      )}
      {lead && <p className={s.lead}>{sentence(lead)}</p>}

      {first &&
        data.disputes.items.slice(0, 3).map((edge) => (
          <div className={s.ask} key={edge.reviewId}>
            <strong>Which one holds?</strong>
            <p>
              “{edge.source.title}”{cite(edge.source)} and “{edge.target.title}”
              {cite({ ...edge.target, version: edge.target.version ?? 0 })} disagree. Neither is
              used on this page until you decide.
            </p>
            <button
              type="button"
              className={controls.button}
              onClick={() => compare(edge.reviewId)}
            >
              Compare and decide
            </button>
          </div>
        ))}
      {first && data.disputes.total > 3 && (
        <button type="button" className={controls.button} onClick={() => show("Review")}>
          See all {data.disputes.total} disagreements
        </button>
      )}
      {dispute && <ConflictReview id={dispute} close={() => compare(undefined)} />}

      {blocks.map((f) => (
        <section key={f.type}>
          <h3>{labels[f.type]}</h3>
          <ul className={s.facts}>
            {f.statements.map((item) => (
              <li key={JSON.stringify([item.sources[0]?.id, item.text])}>{sentence(item)}</li>
            ))}
          </ul>
        </section>
      ))}
      {(statementOffset > 0 || more) && (
        <div className={article.paging}>
          {statementOffset > 0 && (
            <button
              type="button"
              className={controls.button}
              onClick={() => statements(Math.max(0, statementOffset - step(data.subject)))}
            >
              Previous statements
            </button>
          )}
          {more && (
            <button
              type="button"
              className={controls.button}
              onClick={() => statements(statementOffset + step(data.subject))}
            >
              More statements
            </button>
          )}
        </div>
      )}

      {first && !!data.briefs.total && (
        <section>
          <h3>Across sources</h3>
          {data.briefs.items.map((g) => (
            <details key={g.name} className={article.proposal}>
              <summary>
                {g.name} <small>{plural(g.count, "memory", "memories")}</small>
              </summary>
              <ul className={s.facts}>
                {g.statements.map((item) => (
                  <li key={item.source.id}>
                    {item.text}
                    {cite(item.source)}
                  </li>
                ))}
              </ul>
              <button type="button" className={controls.button} onClick={() => focus(g.name)}>
                Read about {g.name}
              </button>
            </details>
          ))}
          {(briefOffset > 0 || data.briefs.nextOffset !== null) && (
            <div className={article.paging}>
              {briefOffset > 0 && (
                <button
                  type="button"
                  className={controls.button}
                  onClick={() => briefs(Math.max(0, briefOffset - 6))}
                >
                  Previous subjects
                </button>
              )}
              {data.briefs.nextOffset !== null && (
                <button
                  type="button"
                  className={controls.button}
                  onClick={() => briefs(data.briefs.nextOffset ?? 0)}
                >
                  More subjects
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {first && !!data.timeline.total && (
        <section>
          <h3 id={timeline} ref={story} tabIndex={-1}>
            How it got here
          </h3>
          <ol className={s.timeline} aria-labelledby={timeline}>
            {data.timeline.items.map((entry) => (
              <li key={`${entry.id}-${entry.version}`} data-replaced={entry.replaced || undefined}>
                <time dateTime={entry.at}>{formatDay(entry.at)}</time>
                <div>
                  {entry.text}
                  {cite(
                    entry,
                    // The same memory comes back later with its newer wording.
                    data.timeline.items.some((e) => e.id === entry.id && e.version > entry.version)
                      ? entry
                      : undefined,
                  )}
                  {entry.replaced && <small> Replaced</small>}
                </div>
              </li>
            ))}
          </ol>
          {data.timeline.total > data.timeline.items.length &&
            (earlier ? (
              <button
                type="button"
                className={controls.button}
                onClick={() => {
                  earlier();
                  // The button goes away once they are here.
                  story.current?.focus();
                }}
              >
                Show earlier changes
              </button>
            ) : (
              !busy && (
                <small className={s.partial}>
                  Showing the newest {data.timeline.items.length} of {data.timeline.total}
                </small>
              )
            ))}
        </section>
      )}

      {first && <Outdated data={data} go={go} all={() => show("Review")} />}

      {first && !!(related.length || data.linkSuggestions.total) && (
        <section>
          <h3>Related sections</h3>
          {!!related.length && (
            <ul className={s.rows}>
              {related.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => select(t.id)}>
                    <span>{names.get(t.id)}</span>
                    <small>{t.note}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!!data.linkSuggestions.total && (
            <button type="button" className={controls.button} onClick={() => show("Connections")}>
              Review {plural(data.linkSuggestions.total, "suggested link", "suggested links")}
            </button>
          )}
        </section>
      )}

      {!!data.active && !data.subject && (
        <details className={s.sources}>
          <summary>{data.active === 1 ? "The only memory" : `All ${data.active} memories`}</summary>
          <SubjectSearch focus={focus} subject={null} />
          <ul className={s.rows}>
            {memories.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                  {...contextMenu(() => memoryMenu(m))}
                >
                  <i>{numbers.known(m.id)}</i>
                  <span>{m.title}</span>
                  <small>
                    {m.failedWhy ? `${FAILED} · ` : ""}
                    {STATUS[m.status]}
                  </small>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={controls.button} onClick={() => show("Records")}>
            Open list
          </button>
          {data.active > memories.length && (
            <small className={s.partial}>
              Showing {memories.length} of {data.active}, newest first
            </small>
          )}
        </details>
      )}
    </article>
  );
}
