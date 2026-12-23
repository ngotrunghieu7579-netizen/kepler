import type { LinkView, MemoryDetail, MemoryTrace } from "@kepler/backend/protocol";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import controls from "../components/controls.module.css";
import { ClearIcon, PlusIcon } from "../components/icons";
import { useForgetFile, useLinkMemories, useUnlinkMemories } from "../data/mutations";
import { useMemoryTrace } from "../data/queries";
import { useAppState } from "../state/app-state";
import styles from "./Connections.module.css";
import { linkLabel, quoted } from "./labels";
import { MemoryPicker } from "./MemoryPicker";
import { ReferencePreview } from "./ReferencePreview";

/** One thing a memory cites, with its state when the memory recorded it and now. */
export type TraceReference = NonNullable<MemoryTrace["references"]>[number];
type ReferenceType = TraceReference["type"];

const KINDS: { value: LinkView["kind"]; label: string }[] = [
  { value: "related", label: "Related" },
  { value: "supersedes", label: "Replaces" },
  { value: "derived_from", label: "Derived from" },
  { value: "depends_on", label: "Depends on" },
  { value: "supports", label: "Supported by" },
];

/** The groups after Memories, in this order: one per type of reference the memory has. */
const GROUPS: [ReferenceType, string][] = [
  ["document", "Documents"],
  ["session", "Sessions"],
  ["skill", "Skills"],
  ["handoff", "Handoffs"],
  ["pr", "Pull requests"],
  ["commit", "Commits"],
  ["file", "Files"],
  ["url", "Web links"],
];

/** Where a link goes while its trace is not there yet (an attachment is a file until it says). */
const BY_TARGET: Record<Exclude<LinkView["type"], "memory">, ReferenceType> = {
  document: "document",
  session: "session",
  skill: "skill",
  handoff: "handoff",
  attachment: "file",
};

/** A link, and what the trace says about it: only what this memory cites has a state. */
interface Row {
  link: LinkView;
  ref: TraceReference | undefined;
}

const rowKey = (l: LinkView) => `${l.direction}-${l.kind}-${l.id}`;

/** Only https opens: the window's open handler (main) hands those, and nothing else, to the browser. */
function webAddress(url: string): string | null {
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** "example.com/auth-notes": the host and path, as the question names the address. */
function hostAndPath(href: string): string {
  const url = new URL(href);
  return url.host + (url.pathname === "/" ? "" : url.pathname);
}

/**
 * A web link opens in the browser only once the user says so. The address was written by an
 * agent, and its query or fragment can say more than its name: the question shows all of it, and
 * starts on Cancel. Open hands it to the window's open handler (main), which opens https only.
 */
function WebLink({ href, title }: { href: string; title: string }) {
  const [asking, ask] = useState(false);
  const stop = (event: { preventDefault(): void }) => {
    event.preventDefault();
    ask(true);
  };
  // A middle click would open a new window past the question; a right click only opens the menu.
  const middle = (event: { button: number; preventDefault(): void }) => {
    if (event.button === 1) stop(event);
  };
  return (
    <>
      <a
        className={styles.web}
        href={href}
        target="_blank"
        rel="noreferrer"
        title={href}
        onClick={stop}
        onAuxClick={middle}
      >
        {title}
      </a>
      {asking && (
        <ConfirmDialog
          title={`Open ${hostAndPath(href)} in your browser?`}
          confirmLabel="Open"
          onCancel={() => ask(false)}
          onConfirm={() => {
            ask(false);
            window.open(href, "_blank", "noreferrer");
          }}
        >
          <pre className={styles.address}>{href}</pre>
        </ConfirmDialog>
      )}
    </>
  );
}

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
 * The state when recorded, then beside it the state now. Changed and missing wear the hollow ring
 * (stuck or out of date; a dependency only when it evolved); a state Kepler can't check is quieter; the same state is plain.
 */
function ReferenceState({ reference }: { reference: TraceReference }) {
  const { recorded, now: told } = reference;
  // A PR checked neither when it was recorded nor since: "PR #36, state not yet checked" already
  // says all there is, so "Not checked yet" beside it would only say it twice. A PR recorded with a
  // state ("…, when recorded") keeps its unknown now.
  const repeats =
    reference.type === "pr" && told?.state === "unavailable" && !recorded.endsWith("when recorded");
  const now = repeats ? null : told;
  // A dependency rings only when the back end flags it as evolved (dependencyChanged), the same
  // meaning the space gives its ring; a newer revision alone shows in words. Other kinds ring on
  // changed or missing.
  const ringed =
    reference.kind === "depends_on"
      ? reference.dependencyChanged === true
      : now?.state === "changed" || now?.state === "missing";
  return (
    <p className={styles.state}>
      <span className={styles.recorded}>{recorded}</span>
      {now && (
        <span className={styles.now} data-state={now.state}>
          {ringed && <span className={styles.ring} aria-hidden="true" />}
          {now.text}
        </span>
      )}
    </p>
  );
}

/** One group of connections: a caption and a list named after it. */
function Group({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className={styles.group}>
      <h4 className={styles.groupHeading} id={id}>
        {name}
      </h4>
      <ul className={styles.list} aria-labelledby={id}>
        {children}
      </ul>
    </div>
  );
}

/**
 * Everything the memory is connected to. Memories first, with the links' own controls: open one,
 * remove one, add one; hovering or focusing a linked memory lights it in the space. Then one group
 * per type of reference (documents, sessions, skills, handoffs, pull requests, commits, files, web
 * links), each with its state when recorded and now. A web link is never fetched; it opens in the
 * browser. A stored picture shows inline; every other file is a card.
 */
export function Connections({ detail }: { detail: MemoryDetail }) {
  const [app, dispatch] = useAppState();
  const { memory, links } = detail;
  const trace = useMemoryTrace(memory.id);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<LinkView["kind"]>("related");
  const [error, setError] = useState<string | null>(null);
  const link = useLinkMemories();
  const unlink = useUnlinkMemories();
  const forget = useForgetFile();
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

  const remove = async (l: LinkView, title: string) => {
    setError(null);
    unlight();
    const ends =
      l.direction === "out" ? { from: memory.id, to: l.id } : { from: l.id, to: memory.id };
    // The host removes every kind between these ends: the undo puts each one back.
    const kinds = links
      .filter((other) => other.direction === l.direction && other.id === l.id)
      .map((other) => other.kind);
    try {
      await unlink.mutateAsync({ ...ends, kinds, title });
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

  // What this memory cites, from the trace; a link out finds its own by target and kind. A link in
  // is another memory's citation, so it has no state here.
  const references = trace.data?.references ?? [];
  const files = trace.data?.files ?? [];
  const rows: Row[] = links.map((l) => ({
    link: l,
    ref:
      l.direction === "out"
        ? references.find((r) => r.id === l.id && r.kind === l.kind)
        : undefined,
  }));
  const memoryRows = rows.filter((r) => r.link.type === "memory");
  const typeOf = (r: Row): ReferenceType =>
    r.ref?.type ?? BY_TARGET[r.link.type as Exclude<LinkView["type"], "memory">];
  const groups = GROUPS.map(([type, name]) => ({
    name,
    rows: rows.filter((r) => r.link.type !== "memory" && typeOf(r) === type),
  })).filter((g) => g.rows.length > 0);

  const removeButton = (l: LinkView, title: string) => (
    <button
      type="button"
      className={`${controls.icon} ${styles.remove}`}
      aria-label={`Remove link to ${quoted(title)}`}
      disabled={unlink.isPending}
      onClick={() => void remove(l, title)}
    >
      <ClearIcon />
    </button>
  );

  /** What names a reference in its row: a button that opens it, a web link, a preview or its title. */
  const name = ({ link: l, ref }: Row, title: string) => {
    if (l.type === "session")
      return (
        <button type="button" className={styles.title} onClick={() => open(l)}>
          {title}
        </button>
      );
    if (ref?.type === "file")
      return (
        <div className={styles.preview}>
          <ReferencePreview memoryId={memory.id} attachmentId={l.id} filename={title} />
        </div>
      );
    if (ref?.type === "url") {
      const href = webAddress(ref.recorded);
      return href ? (
        <WebLink href={href} title={title} />
      ) : (
        <span className={styles.title} title={ref.recorded}>
          {title}
        </span>
      );
    }
    return <span className={styles.title}>{title}</span>;
  };

  return (
    <section className={styles.connections} aria-labelledby={`${kindId}-heading`}>
      <div className={styles.head}>
        <h3 className={styles.heading} id={`${kindId}-heading`}>
          Connections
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
      {links.length === 0 && files.length === 0 && !adding && (
        <p className={styles.empty}>No connections yet.</p>
      )}
      {trace.isError && links.length > 0 && (
        // Without the trace, references show by name only, and a PR, commit or web link sits
        // under Files: say why.
        <p className={styles.empty}>Couldn't check these references.</p>
      )}
      {memoryRows.length > 0 && (
        <Group name="Memories">
          {memoryRows.map(({ link: l, ref }) => (
            <li
              key={rowKey(l)}
              className={styles.row}
              onMouseEnter={() => light(l.id)}
              onMouseLeave={unlight}
              onFocus={() => light(l.id)}
              onBlur={unlight}
            >
              <span className={styles.kind}>{linkLabel(l)}</span>
              <button type="button" className={styles.title} onClick={() => open(l)}>
                {l.title}
              </button>
              {removeButton(l, l.title)}
              {ref && <ReferenceState reference={ref} />}
            </li>
          ))}
        </Group>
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
      {groups.map((g) => (
        <Group key={g.name} name={g.name}>
          {g.rows.map((row) => {
            const title = row.ref?.title || row.link.title;
            return (
              <li key={rowKey(row.link)} className={styles.row}>
                <span className={styles.kind}>{linkLabel(row.link)}</span>
                {name(row, title)}
                {removeButton(row.link, title)}
                {/* A web link's recorded state is its address, which the link already holds. */}
                {row.ref && row.ref.type !== "url" && <ReferenceState reference={row.ref} />}
              </li>
            );
          })}
        </Group>
      ))}
      {files.length > 0 && (
        <Group name="Relies on these files">
          {files.map((f) => (
            <li key={f.path} className={styles.row}>
              <span className={styles.kind}>Depends on</span>
              <span className={styles.title} title={f.path}>
                {f.title}
              </span>
              <button
                type="button"
                className={`${controls.icon} ${styles.remove}`}
                aria-label={`Stop watching ${quoted(f.title)}`}
                disabled={forget.isPending}
                onClick={() => {
                  setError(null);
                  forget.mutate(
                    { from: memory.id, path: f.path },
                    { onError: (err) => setError(`Couldn't remove the file. ${err.message}`) },
                  );
                }}
              >
                <ClearIcon />
              </button>
              <p className={styles.state}>
                <span className={styles.now} data-state={f.state}>
                  {f.changed && <span className={styles.ring} aria-hidden="true" />}
                  {f.text}
                </span>
              </p>
            </li>
          ))}
        </Group>
      )}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
