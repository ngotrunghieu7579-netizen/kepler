import type { MemoryListRow } from "@kepler/backend/protocol";
import { useId, useLayoutEffect, useRef, useState } from "react";
import controls from "../../../components/controls.module.css";
import { errorSentence, RpcError } from "../../../rpc";
import { leaveBehind } from "../../../shell/leaveBehind";
import { type KnowledgeView, type Offer, outline, type Section, type TopicEdit } from "./api";
import s from "./Knowledge.module.css";

const actions = {
  new: "New section",
  rename: "Rename section",
  reparent: "Move section",
  merge: "Merge sections",
  remove: "Remove section",
  move: "File memories",
  add_secondary: "Also list in section",
  remove_secondary: "Remove secondary listing",
};
export type Edit = { action: keyof typeof actions; node?: Section; offer?: Offer };

export function Organize({
  edit,
  data,
  rows,
  close,
  apply,
  refresh,
}: {
  edit: Edit;
  data: KnowledgeView;
  rows: MemoryListRow[];
  close: () => void;
  apply: (input: TopicEdit) => Promise<void>;
  refresh: () => Promise<KnowledgeView>;
}) {
  const { action } = edit;
  // Keep the draft and the reviewed version together. A background refetch must
  // never silently authorize a write against a newer set of memberships.
  const [snapshot, replace] = useState(data);
  const [offer, updateOffer] = useState(edit.offer);
  const [rejected, reject] = useState(false);
  const [notice, notify] = useState("");
  const node = edit.node && snapshot.sections.find((t) => t.id === edit.node?.id);
  const stale = rejected || snapshot.structure !== data.structure;
  const [name, rename] = useState(offer?.name ?? (action === "rename" ? (node?.name ?? "") : ""));
  const [target, pick] = useState(
    action === "new"
      ? (offer?.parentId ?? node?.id ?? "")
      : action === "reparent"
        ? (node?.parentId ?? "")
        : action === "merge"
          ? ""
          : (node?.id ?? ""),
  );
  const [picked, select] = useState(
    () =>
      new Set(
        offer && offer.count <= 20
          ? offer.sources.filter((m) => !m.alsoSuggested.length).map((m) => m.id)
          : [],
      ),
  );
  const [start, turn] = useState(0);
  const perPage = 50;
  const [query, search] = useState("");
  const [pending, busy] = useState(false);
  const [error, warn] = useState("");
  const title = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.showModal) el.showModal();
    else el.setAttribute("open", "");
    return () => {
      leaveBehind(el);
      el.close?.();
    };
  }, []);
  const naming = action === "new" || action === "rename";
  const parent = action === "new" || action === "reparent";
  const filing = action === "move" || action === "add_secondary" || action === "remove_secondary";
  const choosing = filing || !!offer;
  const available = outline(snapshot.sections).filter(({ node: t, path }) => {
    if (!node || !(action === "merge" || action === "reparent")) return true;
    return node.id !== t.id && !path.some((p) => p.id === node.id);
  });
  const memberships = new Map(snapshot.membership?.map((m) => [m.id, m]));
  const names = new Map(snapshot.sections.map((t) => [t.id, t.name]));
  const offered = new Map(offer?.sources.map((m) => [m.id, m]));
  const missingTarget =
    !!target &&
    (parent || filing || action === "merge") &&
    !available.some((t) => t.node.id === target);
  const reload = async () => {
    if (pending) return;
    busy(true);
    warn("");
    try {
      const latest = await refresh();
      const current = latest.sections.find((t) => t.id === node?.id);
      const nextOffer =
        offer &&
        latest.suggestions.find((s) => s.name === offer.name && s.parentId === offer.parentId);
      if (latest.archived || (node && !current) || (offer && !nextOffer)) {
        reject(true);
        warn("This section or suggestion is no longer available. Cancel and choose another.");
        return;
      }
      const versions = new Map(nextOffer?.sources.map((m) => [m.id, m.version]));
      const after = new Map(latest.membership?.map((m) => [m.id, m]));
      const kept = new Set(
        [...picked].filter((id) => {
          if (offer) return versions.has(id) && versions.get(id) === offered.get(id)?.version;
          const before = memberships.get(id),
            now = after.get(id);
          return (
            before &&
            now &&
            before.home === now.home &&
            before.also.join() === now.also.join() &&
            now.status !== "archived"
          );
        }),
      );
      if (action === "rename" && name === node?.name && current) rename(current.name);
      if (action === "reparent" && target === (node?.parentId ?? "") && current)
        pick(current.parentId ?? "");
      select(kept);
      updateOffer(nextOffer);
      replace(latest);
      turn(0);
      reject(false);
      notify(
        kept.size === picked.size
          ? "Sections refreshed. Review your choices before saving."
          : "Sections refreshed. Changed or unavailable memories were deselected.",
      );
    } catch (e) {
      warn(errorSentence(e));
    } finally {
      busy(false);
    }
  };
  const matches = rows.filter((m) => {
    if (m.kind === "session_summary" || m.archived) return false;
    if (offer ? !offered.has(m.id) : !filing) return false;
    if (action === "remove_secondary" && !memberships.get(m.id)?.also.includes(target))
      return false;
    if (action === "add_secondary" && !m.topic) return false;
    return `${m.title} ${m.snippet} ${m.topic ?? ""}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });
  const visible = matches.slice(start, start + perPage);
  const submit = async () => {
    if (pending || stale || missingTarget) return;
    busy(true);
    warn("");
    const input: TopicEdit = { action, expectedStructure: snapshot.structure };
    if (naming) input.name = name;
    if (parent) input.parentId = target || null;
    if (node && !filing && action !== "new") input.id = node.id;
    if (filing || action === "merge") input.destination = target || null;
    if (choosing) input.ids = [...picked];
    if (offer) {
      input.id = offer.parentId;
      input.expectedVersions = offer.sources
        .filter((m) => picked.has(m.id))
        .map(({ id, version }) => ({ id, version }));
    }
    try {
      await apply(input);
    } catch (e) {
      if (e instanceof RpcError && e.code === "changed_elsewhere") reject(true);
      else warn(errorSentence(e));
      busy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-labelledby={title}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id={title}>{offer ? "Review suggested section" : actions[action]}</h2>
        {node && action !== "new" && !filing && (
          <p>
            {node.name} · {node.count} active records including subsections
          </p>
        )}
        {naming && (
          <label>
            Section name
            <input
              className={controls.field}
              required
              maxLength={80}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
        )}
        {(parent || filing || action === "merge") && (
          <label>
            {parent ? "Parent section" : action === "merge" ? "Merge into" : "Section"}
            <select
              className={controls.field}
              value={target}
              onChange={(e) => {
                pick(e.target.value);
                turn(0);
                if (action === "remove_secondary") select(new Set());
              }}
              required={!parent && action !== "move"}
            >
              {missingTarget && (
                <option value={target} disabled>
                  Choose another section
                </option>
              )}
              <option value="">
                {parent ? "Top level" : action === "move" ? "Unfiled" : "Choose a section"}
              </option>
              {available.map(({ node: t, path }) => (
                <option key={t.id} value={t.id}>
                  {[...path, t].map((t) => t.name).join(" / ")}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === "merge" && (
          <p>
            Move its memories and subsections into the destination. Its old name will remain an
            alias.
          </p>
        )}
        {action === "remove" && (
          <p>
            Move its memories and subsections up one level. At the top level, memories become
            unfiled and lose secondary listings. Original memories and their versions are kept.
          </p>
        )}
        {action === "move" && !target && <p>Unfiling also removes secondary listings.</p>}
        {choosing && (
          <>
            {offer && (
              <p>
                Review all {offer.count} matches.{" "}
                {offer.overlap > 0 && <>{offer.overlap} also match other suggestions. </>}Only
                selected memories will move.
              </p>
            )}
            <input
              type="search"
              aria-label="Find memories"
              className={controls.field}
              value={query}
              placeholder="Find memories to organize"
              onChange={(e) => {
                search(e.target.value);
                turn(0);
              }}
            />
            <div className={s.paging}>
              <button
                type="button"
                className={s.link}
                disabled={!visible.length}
                onClick={() => {
                  const next = new Set(picked);
                  const clear = visible.every((m) => picked.has(m.id));
                  for (const m of visible) {
                    if (clear) next.delete(m.id);
                    else next.add(m.id);
                  }
                  select(next);
                }}
              >
                {visible.length > 0 && visible.every((m) => picked.has(m.id))
                  ? "Clear page"
                  : "Select page"}
              </button>
              {(start > 0 || matches.length > perPage) && (
                <>
                  <button
                    type="button"
                    className={s.link}
                    disabled={!start}
                    onClick={() => turn(Math.max(0, start - perPage))}
                  >
                    Previous
                  </button>
                  <small>
                    {start + 1}–{Math.min(start + perPage, matches.length)} of {matches.length}
                  </small>
                  <button
                    type="button"
                    className={s.link}
                    disabled={start + perPage >= matches.length}
                    onClick={() => turn(start + perPage)}
                  >
                    Next
                  </button>
                </>
              )}
            </div>
            <div key={start} className={s.choices}>
              {visible.map((m) => {
                const member = memberships.get(m.id);
                return (
                  <label key={m.id}>
                    <input
                      type="checkbox"
                      checked={picked.has(m.id)}
                      onChange={() => {
                        const next = new Set(picked);
                        if (!next.delete(m.id)) next.add(m.id);
                        select(next);
                      }}
                    />
                    <span>
                      {m.title}
                      <small>
                        {m.topic ?? "Unfiled"}
                        {member?.also.map((id) => ` · ${names.get(id)}`)}
                      </small>
                      {offer && <small>{m.snippet}</small>}
                      {!!offered.get(m.id)?.alsoSuggested.length && (
                        <small>
                          Also suggested for {offered.get(m.id)?.alsoSuggested.join(", ")}
                        </small>
                      )}
                    </span>
                  </label>
                );
              })}
              {!matches.length && <p>No eligible memories in this view.</p>}
            </div>
            {picked.size > 0 && !!data.linkSuggestions.total && (
              <small>
                Review potential links in Connections after filing. Filing alone never adds a link.
              </small>
            )}
          </>
        )}
        {stale ? (
          <div role="alert">
            <p>Sections or memories changed while you were editing.</p>
            <button
              type="button"
              className={controls.button}
              disabled={pending}
              onClick={() => void reload()}
            >
              Refresh changes
            </button>
          </div>
        ) : (
          notice && <p role="status">{notice}</p>
        )}
        {error && (
          <p role="alert" className={controls.error}>
            {error}
          </p>
        )}
        <footer>
          {choosing && <small>{picked.size} selected</small>}
          <button className={controls.button} type="button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button
            className={controls.primary}
            type="submit"
            disabled={
              pending ||
              stale ||
              missingTarget ||
              (choosing && !picked.size) ||
              (naming && !name.trim())
            }
          >
            {pending
              ? "Saving…"
              : offer
                ? "Create and file"
                : action === "remove"
                  ? "Remove section"
                  : action === "merge"
                    ? "Merge sections"
                    : "Save"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
