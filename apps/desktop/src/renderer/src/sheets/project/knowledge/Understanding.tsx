import { type ReactNode, useRef, useState } from "react";
import { FAILED, formatMoment } from "../../../panel/labels";
import { errorSentence } from "../../../rpc";
import { ConflictReview } from "../../../shell/ConflictReview";
import { useAppState } from "../../../state/app-state";
import {
  type KnowledgeView,
  labels,
  type Navigate,
  type Offer,
  useKnowledge,
  type View,
} from "./api";
import type { Reference } from "./Citation";
import s from "./Knowledge.module.css";
import { Answer, useStillTrue } from "./Outdated";
import { LinkOptions } from "./ReadingTools";
import { type Link, useOpenTarget } from "./targets";

function Source({ source, children }: { source: Reference; children?: ReactNode }) {
  const [, dispatch] = useAppState();
  return (
    <button
      type="button"
      className={s.source}
      title={`${source.title} · v${source.version}`}
      onClick={() => dispatch({ type: "selectMemory", id: source.id })}
    >
      {children ?? source.title} <small>v{source.version}</small>
    </button>
  );
}

const relations: Record<string, string> = {
  suggested: "May relate to",
  used_by: "Used by",
  depends_on: "Depends on",
  supports: "Supported by",
  related: "Related to",
  supersedes: "Replaces",
  conflicts_with: "Conflicts with",
  possible_conflict: "May conflict with",
  derived_from: "Derived from",
  possible_impact: "Possible impact",
  shared_evidence: "Shares evidence with",
};
function Connections({
  items,
  go,
  compact = false,
  suggest,
  answer,
}: {
  items: Link[];
  go: Navigate;
  compact?: boolean;
  suggest?: string | null;
  answer?: (edge: Link) => ReactNode;
}) {
  const open = useOpenTarget(go);
  return items.map((edge) => {
    const { source, target, relation, review, via } = edge;
    return (
      <div
        className={compact ? s.support : s.item}
        key={JSON.stringify([
          source.id,
          source.version,
          target.id,
          target.version,
          relation,
          review,
          edge.previous,
        ])}
      >
        {!compact && <Source source={source} />} <span>{relations[relation] ?? relation}</span>{" "}
        {target.type === "file" ? (
          <span title={target.path}>
            {target.title} <small>file</small>
          </span>
        ) : (
          <button type="button" className={s.source} onClick={() => open(target)}>
            {target.title || target.path || target.type}{" "}
            <small>{target.failedWhy ? FAILED : target.type}</small>
          </button>
        )}
        {via && (
          <div>
            {relation === "suggested" ? "" : "Shared source · "}
            {via}
          </div>
        )}
        {suggest !== undefined && <LinkOptions edge={edge} projectId={suggest} />}
        {review && <div className={s.warning}>{review}</div>}
        {answer?.(edge)}
      </div>
    );
  });
}

function Impacts({ data, go, done }: { data: KnowledgeView; go: Navigate; done: () => void }) {
  const { items } = data.impacts;
  const { confirming, busy, error } = useStillTrue(data, done);
  const answer = (edge: Link) => (
    <Answer edge={edge} go={go} busy={busy} confirm={confirming(edge)} />
  );
  const groups = new Map<string, Link[]>();
  for (const item of items) {
    if (item.relation !== "possible_impact") continue;
    const key = JSON.stringify(item.previous);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const direct = items.filter((e) => e.relation !== "possible_impact");
  return (
    <>
      {error && <p role="alert">{errorSentence(error)}</p>}
      {!!direct.length && (
        <section>
          <h3>Changed evidence and dependencies</h3>
          <Connections items={direct} go={go} answer={answer} />
        </section>
      )}
      {!!groups.size && (
        <section>
          <h3>Possible mentions</h3>
          <p>
            These matches may be historical. A text match alone never changes a memory’s status.
          </p>
          {[...groups].map(([key, list]) => {
            const old = list[0]?.previous;
            return (
              <details key={key} className={s.proposal} open={groups.size === 1}>
                <summary>
                  {old?.title} · v{old?.version} · {list.length}{" "}
                  {list.length === 1 ? "match" : "matches"}
                </summary>
                {old && <Source source={old}>Previous source</Source>}
                <Connections items={list} go={go} answer={answer} />
              </details>
            );
          })}
        </section>
      )}
    </>
  );
}

export function Understanding({
  data,
  view,
  select,
  go,
  propose,
  offset,
  page,
}: {
  data: KnowledgeView;
  view: View;
  select: (id: string) => void;
  go: Navigate;
  propose: (o: Offer) => void;
  offset: number;
  page: (delta: number) => void;
}) {
  const [dispute, compare] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const count = data.review.total + data.impacts.total;
  const names = new Map(data.sections.map((t) => [t.id, t.name]));
  const related = !!(data.related.length + data.suggestedSections.length) && (
    <section>
      <h3>Related sections</h3>
      {data.related.map((t) => (
        <button type="button" className={s.link} key={t.id} onClick={() => select(t.id)}>
          {names.get(t.id)} <small>{t.count} linked</small>
        </button>
      ))}
      {data.suggestedSections
        .filter((t) => !data.related.some((r) => r.id === t.id))
        .map((t) => (
          <button
            type="button"
            className={s.link}
            key={`suggested${t.id}`}
            onClick={() => select(t.id)}
          >
            {names.get(t.id)} <small>suggested · {t.count} matches</small>
          </button>
        ))}
    </section>
  );
  const next =
    view === "History"
      ? (data.history.nextOffset ?? data.previous.nextOffset)
      : view === "Review"
        ? (data.review.nextOffset ?? data.impacts.nextOffset ?? data.disputes.nextOffset)
        : (data.connections.nextOffset ?? data.linkSuggestions.nextOffset);
  return (
    <article className={s.article}>
      {view === "Review" ? (
        <>
          <h2 ref={heading} tabIndex={-1}>
            Review
          </h2>
          {!count && !data.suggestions.length && !data.scan.partial && (
            <p>No open checks or suggested sections here.</p>
          )}
          {!!data.disputes.items.length && (
            <section>
              <h3>Compare disputed claims</h3>
              {data.disputes.items.map((e) => (
                <div className={s.item} key={e.reviewId}>
                  <Source source={e.source} /> · {e.target.title}
                  <button type="button" className={s.link} onClick={() => compare(e.reviewId)}>
                    Compare and decide →
                  </button>
                </div>
              ))}
            </section>
          )}
          {dispute && <ConflictReview id={dispute} close={() => compare(undefined)} />}
          {!!data.review.items.length && (
            <section>
              <h3>Memories to check</h3>
              <p>
                These are excluded from the overview. Open the memory to inspect both sides or check
                the source.
              </p>
              {data.review.items.map((m) => (
                <div className={s.item} key={m.id}>
                  <Source source={m} />
                  <div className={s.warning}>{m.reason}</div>
                </div>
              ))}
            </section>
          )}
          <Impacts data={data} go={go} done={() => heading.current?.focus()} />
          {!!(data.scan.evolutions + data.scan.replacements) && (
            <p className={s.scan}>
              {data.scan.partial && <strong>Partial scan. </strong>}Checked {data.scan.tested} of{" "}
              {data.scan.candidates} distinctive terms from {data.scan.evolutions} evolutions and{" "}
              {data.scan.replacements} replacements across this project.
              {data.scan.olderChanges &&
                " Older changes outside the latest 32 of each kind are excluded."}
              {!!data.scan.trimmed && (
                <>
                  {" "}
                  Some matches exceeded the limit of {data.scan.resultLimit} per term and resource
                  type.
                </>
              )}
            </p>
          )}
          {!offset && data.suggestions.length > 0 && (
            <section>
              <h3>Suggested sections</h3>
              {data.suggestions.map((o) => (
                <div className={s.item} key={o.name}>
                  <strong>{o.name}</strong> · {o.count} recurring mentions{" "}
                  {o.parentId ? `in ${names.get(o.parentId)}` : "in unfiled memories"}
                  {!!o.overlap && <> · {o.overlap} overlap other suggestions</>}
                  {!data.archived && (
                    <button type="button" className={s.link} onClick={() => propose(o)}>
                      Review suggestion →
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
        </>
      ) : view === "History" ? (
        <>
          <h2>History</h2>
          {!data.history.items.length && !data.previous.items.length && (
            <p>No earlier versions or replacements here.</p>
          )}
          {!!data.previous.items.length && (
            <section>
              <h3>Superseded</h3>
              {data.previous.items.map((m) => (
                <div className={s.item} key={m.id}>
                  <Source source={m} />
                  <p>{m.text}</p>
                </div>
              ))}
            </section>
          )}
          {!!data.history.items.length && (
            <section>
              <h3>Source revisions</h3>
              {data.history.items.map((h) => (
                <div className={s.item} key={`${h.id}-${h.version}`}>
                  <Source source={h} /> · {h.archived ? "archived" : h.change} · {h.actor} ·{" "}
                  {formatMoment(h.at)}
                  {h.reason && <p>{h.reason}</p>}
                  {h.prior && <p>Previously · {h.prior}</p>}
                </div>
              ))}
            </section>
          )}
        </>
      ) : (
        <>
          <h2>Connections</h2>
          {related}
          {!!data.linkSuggestions.items.length && (
            <section>
              <h3>Suggested links</h3>
              <p>
                Shared sources or wording suggest a connection. Confirm each relationship before
                using it as evidence.
              </p>
              <Connections
                items={data.linkSuggestions.items}
                go={go}
                suggest={data.archived ? undefined : data.projectId}
              />
            </section>
          )}
          <section>
            <h3>Evidence and dependencies</h3>
            {!data.connections.items.length && (
              <p>
                No links in this section yet. Open a memory to connect it to supporting evidence.
              </p>
            )}
            <Connections items={data.connections.items} go={go} />
          </section>
        </>
      )}
      {(offset > 0 || next !== null) && (
        <footer>
          <button type="button" className={s.link} disabled={!offset} onClick={() => page(-1)}>
            ← Previous
          </button>
          <button type="button" className={s.link} disabled={next === null} onClick={() => page(1)}>
            Next →
          </button>
        </footer>
      )}
    </article>
  );
}

// Project overview and the full reader share a query and the same validity rules.
export function Digest({ project, open }: { project: string | null; open: () => void }) {
  const { data, error } = useKnowledge(project);
  return (
    <section className={s.digest}>
      <header>
        <h3>Project knowledge</h3>
        <button type="button" className={s.link} onClick={open}>
          All knowledge →
        </button>
      </header>
      {error ? (
        <p role="alert">Couldn’t load knowledge.</p>
      ) : !data ? (
        <p>Loading knowledge…</p>
      ) : (
        <>
          {data.facets.slice(0, 3).map((f) => (
            <div key={f.type}>
              <small>{labels[f.type]}</small>
              <p>{f.statements[0]?.text}</p>
              {f.statements[0]?.sources[0] && <Source source={f.statements[0].sources[0]} />}
            </div>
          ))}
          {!data.current && (
            <p>
              {data.active
                ? "Check the records in Review and History."
                : "Save project memories or organize your first section."}
            </p>
          )}
          <button type="button" className={s.link} onClick={open}>
            {data.sections.length} sections · {data.current} current ·{" "}
            {data.review.total + data.impacts.total} to check
          </button>
        </>
      )}
    </section>
  );
}
