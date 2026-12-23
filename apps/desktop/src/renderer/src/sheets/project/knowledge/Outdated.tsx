import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import controls from "../../../components/controls.module.css";
import { useHostMutation } from "../../../data/mutations";
import { useMemory, useMemoryHistory } from "../../../data/queries";
import { errorSentence } from "../../../rpc";
import type { KnowledgeView, Navigate } from "./api";
import { preview } from "./Citation";
import s from "./SectionPage.module.css";
import { type Link, useOpenTarget } from "./targets";

/** The page shows a few. Review has the rest. */
const shown = 5;
const evidence = new Set(["depends_on", "supports", "derived_from"]);

/** Which end may be out of date, and which end changed. */
function ends({ source, target, relation }: Link) {
  const from: Link["target"] = { ...source, type: "memory" };
  return evidence.has(relation) ? { item: from, change: target } : { item: target, change: from };
}

function Passage({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <small>{label}</small>
      <p>{children}</p>
    </div>
  );
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
/** The part of a long memory around one position, so what matters is never cut off. */
function around(text: string, at: number) {
  const whole = flat(text);
  const max = 320;
  if (at < max - 100) return preview(whole, max);
  return `…${preview(whole.slice(whole.lastIndexOf(" ", at - 90) + 1), max - 1)}`;
}
const find = (text: string, term = "") => flat(text).toLowerCase().indexOf(term.toLowerCase());
/** Where two wordings part. */
function differs(a: string, b: string) {
  const [x, y] = [flat(a), flat(b)];
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
}

/** The item beside the change that raised it. */
function Compare({ edge, go }: { edge: Link; go: Navigate }) {
  const { item, change } = ends(edge);
  const open = useOpenTarget(go);
  const own = useMemory(item.type === "memory" ? item.id : null);
  const now = useMemory(change.type === "memory" ? change.id : null);
  const past = useMemoryHistory(edge.previous?.id ?? (change.type === "memory" ? change.id : null));
  // A text match names the version it came from. A link's change is the latest changed answer.
  const evolved = past.data
    ?.filter((v) => v.change === "evolution")
    .reduce((newest, v) => Math.max(newest, v.version), 0);
  const wanted = edge.previous?.version ?? edge.since ?? (evolved ? evolved - 1 : undefined);
  const latest = now.data?.memory;
  // A replaced or archived memory has no current text to compare with.
  const gone = latest?.archived
    ? "Archived since"
    : now.data?.links.some((l) => l.kind === "supersedes" && l.direction === "in")
      ? "Replaced since"
      : undefined;
  const before = gone ? undefined : past.data?.find((v) => v.version === wanted);
  const term = edge.matches?.[0];
  const text = (query: typeof own, at: (body: string) => number) =>
    query.data
      ? around(query.data.memory.body, at(query.data.memory.body))
      : query.error
        ? "Couldn’t load this memory."
        : "Loading…";
  return (
    <div className={s.compare}>
      <Passage label="This says">
        {item.type === "memory"
          ? text(own, (body) => find(body, term))
          : `Open the ${item.type} to read it.`}
      </Passage>
      {before && (
        <Passage label="Before the change">
          {around(
            before.body,
            term ? find(before.body, term) : latest ? differs(before.body, latest.body) : 0,
          )}
        </Passage>
      )}
      <Passage label={gone ?? "Now"}>
        {change.type === "memory"
          ? text(now, (body) => (before ? differs(body, before.body) : 0))
          : change.type === "file"
            ? change.path
            : `Open the ${change.type} to see what changed.`}
      </Passage>
      <div className={s.actions}>
        <button type="button" className={controls.button} onClick={() => open(item)}>
          Open {item.type}
        </button>
        {change.type !== "file" && (
          <button type="button" className={controls.button} onClick={() => open(change)}>
            Open what changed
          </button>
        )}
      </div>
    </div>
  );
}

/** **Check** and **Still true**, with the comparison under them. */
export function Answer({
  edge,
  go,
  busy,
  confirm,
}: {
  edge: Link;
  go: Navigate;
  busy: boolean;
  confirm?: () => void;
}) {
  const [open, toggle] = useState(false);
  const id = useId();
  const { item } = ends(edge);
  const title = item.title || item.type;
  return (
    <>
      <div className={s.actions}>
        <button
          type="button"
          className={controls.button}
          aria-label={`Check ${title}`}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => toggle(!open)}
        >
          Check
        </button>
        {confirm && (
          <button
            type="button"
            className={controls.button}
            aria-label={`${title} is still true`}
            aria-disabled={busy || undefined}
            onClick={() => !busy && confirm()}
          >
            Still true
          </button>
        )}
      </div>
      {open && (
        <div id={id} className={s.beside}>
          <Compare edge={edge} go={go} />
        </div>
      )}
    </>
  );
}

/** Saves "Still true". The row goes away with its button, so `done` moves focus to what stays. */
export function useStillTrue(data: KnowledgeView, done: () => void) {
  const client = useQueryClient();
  const answer = useHostMutation("confirmImpact");
  const confirming = ({ source, target, relation, previous, confirm }: Link) => {
    if (!confirm || data.archived) return undefined;
    return () =>
      answer.mutate(
        {
          project: data.projectId ?? undefined,
          source: { id: source.id, version: source.version },
          target: { id: target.id, type: target.type },
          relation,
          confirm,
          previous: previous && { id: previous.id, version: previous.version },
        },
        {
          onSuccess: done,
          // A refused answer means the item changed, so what is on screen is old either way.
          onSettled: () => void client.invalidateQueries({ queryKey: ["knowledge"] }),
        },
      );
  };
  return { confirming, busy: answer.isPending, error: answer.error };
}

export function Outdated({
  data,
  go,
  all,
}: {
  data: KnowledgeView;
  go: Navigate;
  all: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [answered, note] = useState(false);
  const { confirming, busy, error } = useStillTrue(data, () => {
    note(true);
    heading.current?.focus();
  });
  const { items, total } = data.impacts;
  if (!total && !answered && !error) return null;
  return (
    <section>
      <h3 ref={heading} tabIndex={-1}>
        Possibly out of date
      </h3>
      <p role="status">{answered && !total ? "Nothing left to check here." : ""}</p>
      {error && <p role="alert">{errorSentence(error)}</p>}
      <ul className={s.checks}>
        {items.slice(0, shown).map((edge) => {
          const { item, change } = ends(edge);
          return (
            <li
              key={JSON.stringify([
                edge.source.id,
                edge.source.version,
                edge.target.id,
                edge.relation,
                edge.previous,
              ])}
              className={s.check}
            >
              <div>
                <p>{item.title || item.type}</p>
                <small>
                  {edge.review}. Raised by “{change.title}”.
                </small>
              </div>
              <Answer edge={edge} go={go} busy={busy} confirm={confirming(edge)} />
            </li>
          );
        })}
      </ul>
      {total > shown && (
        <button type="button" className={controls.button} onClick={all}>
          See all {total}
        </button>
      )}
    </section>
  );
}
