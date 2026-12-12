import type { LinkView, MemoryDetail } from "@kepler/backend/protocol";
import { useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon, PlusIcon } from "../components/icons";
import { useLinkMemories, useUnlinkMemories } from "../data/mutations";
import { useAppState } from "../state/app-state";
import styles from "./Links.module.css";
import { quoted } from "./labels";
import { MemoryPicker } from "./MemoryPicker";

/** A link named from this memory's side. */
function linkLabel(link: LinkView): string {
  switch (link.kind) {
    case "related":
      return "Related";
    case "supersedes":
      return link.direction === "out" ? "Replaces" : "Replaced by";
    case "derived_from":
      return link.direction === "out" ? "Derived from" : "Source of";
    case "conflicts_with":
      return "Conflicts with";
  }
}

const KINDS: { value: LinkView["kind"]; label: string }[] = [
  { value: "related", label: "Related" },
  { value: "supersedes", label: "Replaces" },
  { value: "derived_from", label: "Derived from" },
];

/** "Replaced by" (this one is out of date) or "Replaces" notices, for `supersedes` links. */
export function SupersedesNotice({ links }: { links: LinkView[] }) {
  const [, dispatch] = useAppState();
  const replacedBy = links.filter((l) => l.kind === "supersedes" && l.direction === "in");
  if (replacedBy.length === 0) return null;
  return (
    <div className={styles.notice}>
      Replaced by{" "}
      {replacedBy.map((l, i) => (
        <span key={l.id}>
          {i > 0 && ", "}
          <button
            type="button"
            className={styles.inlineLink}
            onClick={() => dispatch({ type: "selectMemory", id: l.id })}
          >
            {quoted(l.title)}
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * The memory's links: open one, remove one, add one. Hovering or focusing a linked memory
 * lights it in the space (milestone 4 draws it); leaving it clears the lighting.
 */
export function Links({ detail }: { detail: MemoryDetail }) {
  const [app, dispatch] = useAppState();
  const { memory, links } = detail;
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<LinkView["kind"]>("related");
  const [error, setError] = useState<string | null>(null);
  const link = useLinkMemories();
  const unlink = useUnlinkMemories();
  const kindId = useId();
  /** A linked memory is lit by this list: leaving it, or the panel closing, clears the lighting. */
  const lit = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);

  // "Link to…" in the moon menu opens this memory with the picker already open, also when it
  // was open already.
  const pickerAsked = app.linkPickerFor === memory.id;
  useEffect(() => {
    if (!pickerAsked) return;
    setAdding(true);
    dispatch({ type: "linkPickerShown" });
  }, [pickerAsked, dispatch]);

  const light = (id: string) => {
    lit.current = true;
    dispatch({ type: "lightSearch", ids: [id] });
  };
  const unlight = () => {
    if (!lit.current) return;
    lit.current = false;
    dispatch({ type: "lightSearch", ids: [] });
  };
  useEffect(
    () => () => {
      if (lit.current) dispatch({ type: "lightSearch", ids: [] });
    },
    [dispatch],
  );

  const open = (l: LinkView) => {
    unlight();
    if (l.type === "memory") dispatch({ type: "selectMemory", id: l.id });
    else if (l.type === "session") dispatch({ type: "openSheet", sheet: "sessions", target: l.id });
  };

  const remove = async (l: LinkView) => {
    setError(null);
    unlight();
    const ends =
      l.direction === "out" ? { from: memory.id, to: l.id } : { from: l.id, to: memory.id };
    // The host removes every kind between these ends: the undo puts each one back.
    const kinds = links
      .filter((other) => other.direction === l.direction && other.id === l.id)
      .map((other) => other.kind);
    try {
      await unlink.mutateAsync({ ...ends, kinds, title: l.title });
    } catch (err) {
      setError(`Couldn't remove the link. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Add link is only there again after the picker has gone: it takes the focus back then (UI-41).
  const refocus = useRef(false);
  const closePicker = () => {
    refocus.current = true;
    setAdding(false);
  };
  useEffect(() => {
    if (adding || !refocus.current) return;
    refocus.current = false;
    addButton.current?.focus();
  }, [adding]);

  return (
    <section className={styles.links} aria-labelledby={`${kindId}-heading`}>
      <div className={styles.head}>
        <h3 className={styles.heading} id={`${kindId}-heading`}>
          Links
        </h3>
        {!adding && (
          <button
            ref={addButton}
            type="button"
            className={controls.button}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
            Add link
          </button>
        )}
      </div>
      {links.length === 0 && !adding && <p className={styles.empty}>No links yet.</p>}
      {links.length > 0 && (
        <ul className={styles.list}>
          {links.map((l) => (
            <li
              key={`${l.direction}-${l.kind}-${l.id}`}
              className={styles.link}
              onMouseEnter={l.type === "memory" ? () => light(l.id) : undefined}
              onMouseLeave={l.type === "memory" ? unlight : undefined}
              onFocus={l.type === "memory" ? () => light(l.id) : undefined}
              onBlur={l.type === "memory" ? unlight : undefined}
            >
              <span className={styles.kind}>{linkLabel(l)}</span>
              {l.type === "document" ? (
                <span className={styles.title}>{l.title}</span>
              ) : (
                <button type="button" className={styles.title} onClick={() => open(l)}>
                  {l.title}
                </button>
              )}
              <button
                type="button"
                className={controls.icon}
                aria-label={`Remove link to ${quoted(l.title)}`}
                disabled={unlink.isPending}
                onClick={() => void remove(l)}
              >
                <ClearIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <MemoryPicker
          label="Find a memory to link"
          excludeId={memory.id}
          busy={link.isPending}
          onCancel={closePicker}
          onPick={async (hit) => {
            setError(null);
            try {
              // What is already between them stays when the new link is undone.
              const existing = links
                .filter((l) => l.direction === "out" && l.id === hit.id)
                .map((l) => l.kind);
              await link.mutateAsync({
                from: memory.id,
                to: hit.id,
                kind,
                existing,
                title: hit.title,
              });
              closePicker();
            } catch (err) {
              setError(`Couldn't link it. ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
        >
          <label className={styles.kindPicker}>
            <span>Link kind</span>
            <select
              className={controls.select}
              aria-label="Link kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as LinkView["kind"])}
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
        </MemoryPicker>
      )}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
