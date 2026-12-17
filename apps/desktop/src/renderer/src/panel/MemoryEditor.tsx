import type { Memory, UpdateMemoryInput } from "@kepler/backend/protocol";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { isChangedElsewhere, useSaveMemory, useUpdateMemory } from "../data/mutations";
import { keys, useMemoryHistory, useProjects } from "../data/queries";
import { useAppState } from "../state/app-state";
import { diffWords } from "./diff";
import { clearDraft, type Draft, loadDraft, saveDraft } from "./drafts";
import { DiffText } from "./History";
import { BY, CHOOSABLE_KINDS, KIND, quoted } from "./labels";
import styles from "./MemoryEditor.module.css";

type MemoryKind = Memory["kind"];
type ChangeKind = NonNullable<Draft["change"]>;

/** What an edit did: improved the wording of the same answer, or changed the answer itself. */
const CHANGE_KINDS: { value: ChangeKind; label: string }[] = [
  { value: "revision", label: "Better wording" },
  { value: "evolution", label: "The answer changed" },
];

type Props =
  /** Editing a memory in place. */
  | { memory: Memory; defaultProject?: undefined }
  /** Writing a new one; it lands in the focused planet's project, or About me. */
  | { memory?: undefined; defaultProject: string | null };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function startDraft(props: Props): Draft {
  if (props.memory) {
    const m = props.memory;
    return { title: m.title, body: m.body, baseUpdatedAt: m.updatedAt };
  }
  return { title: "", body: "", kind: "note", project: props.defaultProject, pinned: false };
}

/**
 * The memory's title and text as fields, in place, with Save and Cancel. Every keystroke is kept
 * in `drafts`, so the text outlives the panel and a back-end restart. Saving an edit sends the
 * `updatedAt` seen when editing began: if anyone changed the memory since, nothing is
 * overwritten and the panel says who, keeps the draft and lets the user compare, save over it
 * or discard the draft.
 */
export function MemoryEditor(props: Props) {
  const { memory } = props;
  const id = memory?.id ?? "new";
  const [, dispatch] = useAppState();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => loadDraft(id) ?? startDraft(props));
  const [error, setError] = useState<string | null>(null);
  /** The memory as the host said it was when a save was refused. */
  const [refused, setRefused] = useState<Memory | null>(null);
  const [comparing, setComparing] = useState(false);
  const [duplicate, setDuplicate] = useState<Memory | null>(null);
  const update = useUpdateMemory();
  const save = useSaveMemory();
  const busy = update.isPending || save.isPending;
  const fieldId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const isNew = !memory;

  // A new memory starts at its title; an edit at its text, caret at the end. Once, on opening:
  // a live refresh of the memory must not pull the caret away.
  useEffect(() => {
    if (isNew) {
      titleRef.current?.focus();
      return;
    }
    const body = bodyRef.current;
    body?.focus();
    body?.setSelectionRange(body.value.length, body.value.length);
  }, [isNew]);

  const blank = draft.title.trim() === "" && draft.body.trim() === "";
  // Typed text that isn't saved asks before it is thrown away: a new memory with any text, an
  // edit whose title or text differs from the memory (UI-26, UI-46).
  const changed = memory
    ? draft.title.trim() !== memory.title || draft.body.trim() !== memory.body
    : !blank;
  useEffect(() => {
    dispatch({ type: "setDraftDirty", dirty: changed });
  }, [changed, dispatch]);

  // Leaving an edit that changed nothing leaves no draft behind: a stale one would later open the
  // editor on an old version and call it a conflict. A changed one stays until it is discarded.
  const changedNow = useRef(changed);
  changedNow.current = changed;
  const memoryId = memory?.id;
  useEffect(
    () => () => {
      if (memoryId && !changedNow.current) clearDraft(memoryId);
    },
    [memoryId],
  );

  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setError(null);
    setDuplicate(null);
    if (isNew && next.title.trim() === "" && next.body.trim() === "") clearDraft(id);
    else saveDraft(id, next);
  };

  // Someone else's version that this draft has not seen: from a refused save, or pushed live.
  const candidates = [refused, memory].filter(
    (m): m is Memory => m != null && m.updatedAt !== draft.baseUpdatedAt,
  );
  const theirs = candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;

  const done = () => {
    clearDraft(id);
    dispatch({ type: "stopEditing" });
  };

  const saveEdit = async (m: Memory, base: string | undefined) => {
    const params: UpdateMemoryInput = { id: m.id };
    const title = draft.title.trim();
    const body = draft.body.trim();
    if (title !== m.title) params.title = title;
    if (body !== m.body) params.body = body;
    const reason = draft.reason?.trim();
    if (reason) params.reason = reason;
    // The kind the user chose; an evolution can't be saved without its reason (the Save button).
    params.change = draft.change ?? "revision";
    params.expected_updated_at = base;
    if (params.title === undefined && params.body === undefined) {
      // An evolution is a new answer: with the text unchanged there is none, and the reason the
      // user wrote would be dropped without a word.
      if (params.change === "evolution") {
        setError("The text is the same. Change it to the new answer, or choose Better wording.");
        return;
      }
      return done();
    }
    try {
      await update.mutateAsync(params);
      done();
    } catch (err) {
      if (isChangedElsewhere(err)) {
        setRefused(err.details.current);
        // Who changed it comes from the history; fetch it now rather than trust the cache.
        void queryClient.invalidateQueries({ queryKey: keys.memoryHistory(m.id) });
        void queryClient.invalidateQueries({ queryKey: keys.memory(m.id) });
      } else {
        setError(`Couldn't save. ${message(err)}`);
      }
    }
  };

  const saveNew = async (force: boolean) => {
    try {
      const result = await save.mutateAsync({
        title: draft.title.trim(),
        body: draft.body.trim(),
        kind: draft.kind ?? "note",
        project: draft.project ?? undefined,
        pinned: draft.pinned ?? false,
        ...(force ? { force: true } : {}),
      });
      if (result.status === "duplicate") {
        setDuplicate(result.existing);
        return;
      }
      opened(result.memory.id);
    } catch (err) {
      setError(`Couldn't save. ${message(err)}`);
    }
  };

  /** Leaves the new memory for a saved one. The draft is clean first, so nothing asks to discard it. */
  const opened = (memoryId: string) => {
    clearDraft("new");
    dispatch({ type: "setDraftDirty", dirty: false });
    dispatch({ type: "selectMemory", id: memoryId });
  };

  const updateExisting = async (existing: Memory) => {
    try {
      await update.mutateAsync({
        id: existing.id,
        title: draft.title.trim(),
        body: draft.body.trim(),
        expected_updated_at: existing.updatedAt,
      });
      opened(existing.id);
    } catch (err) {
      setError(
        isChangedElsewhere(err)
          ? `${quoted(existing.title)} changed meanwhile. Open it to see what it says now.`
          : `Couldn't update it. ${message(err)}`,
      );
    }
  };

  const onSave = () => {
    if (memory) void saveEdit(memory, draft.baseUpdatedAt);
    else void saveNew(false);
  };

  const saveOver = () => {
    if (!memory || !theirs) return;
    change({ baseUpdatedAt: theirs.updatedAt });
    setRefused(null);
    setComparing(false);
    void saveEdit(theirs, theirs.updatedAt);
  };

  const cancel = () => {
    if (memory)
      dispatch({ type: "cancelEdit" }); // asks first if the text changed
    else dispatch({ type: "selectMemory", id: null }); // asks first if there is text
  };

  const empty = draft.title.trim() === "" || draft.body.trim() === "";
  // "The answer changed" says what changed: Save waits for it.
  const evolution = !isNew && draft.change === "evolution";
  const unexplained = evolution && !draft.reason?.trim();
  const why = evolution ? "What changed (needed)" : "Why (optional)";

  return (
    <div className={styles.editor}>
      {theirs && memory && (
        <Conflict
          memoryId={memory.id}
          theirs={theirs}
          draft={draft}
          comparing={comparing}
          onCompare={() => setComparing((c) => !c)}
          onSaveOver={saveOver}
          onDiscard={done}
          busy={busy}
          unexplained={unexplained}
        />
      )}
      <label className={controls.hidden} htmlFor={`${fieldId}-title`}>
        Title
      </label>
      <input
        ref={titleRef}
        id={`${fieldId}-title`}
        className={styles.title}
        type="text"
        placeholder="Title"
        value={draft.title}
        maxLength={200}
        onChange={(e) => change({ title: e.target.value })}
      />
      <label className={controls.hidden} htmlFor={`${fieldId}-body`}>
        Text
      </label>
      <textarea
        ref={bodyRef}
        id={`${fieldId}-body`}
        className={styles.body}
        placeholder={isNew ? "What should Claude remember?" : undefined}
        value={draft.body}
        maxLength={20_000}
        onChange={(e) => change({ body: e.target.value })}
      />
      {isNew ? (
        <NewFields draft={draft} onChange={change} />
      ) : (
        <div className={styles.why}>
          <div className={styles.changeKind} role="radiogroup" aria-label="Kind of change">
            {CHANGE_KINDS.map((k) => (
              <label key={k.value} className={styles.changeOption}>
                <input
                  type="radio"
                  name={`${fieldId}-change`}
                  value={k.value}
                  checked={(draft.change ?? "revision") === k.value}
                  onChange={() => change({ change: k.value })}
                />
                {k.label}
              </label>
            ))}
          </div>
          <label className={styles.reason}>
            <span className={controls.hidden}>{why}</span>
            <input
              className={controls.field}
              type="text"
              placeholder={why}
              value={draft.reason ?? ""}
              maxLength={500}
              aria-required={evolution || undefined}
              onChange={(e) => change({ reason: e.target.value })}
            />
          </label>
        </div>
      )}
      {duplicate && (
        <div className={styles.notice} role="alert">
          <p>
            {quoted(duplicate.title)} already says much the same. Update it with this text, or keep
            both.
          </p>
          <div className={controls.row}>
            <button
              type="button"
              className={controls.secondary}
              disabled={busy}
              onClick={() => void updateExisting(duplicate)}
            >
              Update it instead
            </button>
            <button
              type="button"
              className={controls.button}
              disabled={busy}
              onClick={() => void saveNew(true)}
            >
              Save as new
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" className={controls.button} onClick={cancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className={controls.primary}
          onClick={onSave}
          disabled={busy || empty || unexplained || duplicate !== null || theirs !== null}
        >
          Save
        </button>
      </div>
    </div>
  );
}

/** Kind, project and pin for a memory that isn't saved yet. */
function NewFields({ draft, onChange }: { draft: Draft; onChange(patch: Partial<Draft>): void }) {
  const projects = useProjects();
  return (
    <div className={styles.fields}>
      <label className={styles.fieldLabel}>
        Kind
        <select
          className={controls.select}
          value={draft.kind ?? "note"}
          onChange={(e) => onChange({ kind: e.target.value as MemoryKind })}
        >
          {CHOOSABLE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND[kind]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.fieldLabel}>
        Project
        <select
          className={controls.select}
          value={draft.project ?? ""}
          onChange={(e) => onChange({ project: e.target.value || null })}
        >
          <option value="">About me</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.fieldLabel}>
        <input
          type="checkbox"
          checked={draft.pinned ?? false}
          onChange={(e) => onChange({ pinned: e.target.checked })}
        />
        Pinned
      </label>
    </div>
  );
}

interface ConflictProps {
  memoryId: string;
  theirs: Memory;
  draft: Draft;
  comparing: boolean;
  onCompare(): void;
  onSaveOver(): void;
  onDiscard(): void;
  busy: boolean;
  /** "The answer changed" with no reason yet: saving over waits for it, as Save does. */
  unexplained: boolean;
}

/** Someone saved this memory while it was being edited. The draft stays until the user chooses. */
function Conflict({
  memoryId,
  theirs,
  draft,
  comparing,
  onCompare,
  onSaveOver,
  onDiscard,
  busy,
  unexplained,
}: ConflictProps) {
  const history = useMemoryHistory(memoryId);
  // The newest version says who made it. "You" here is another window or the command line.
  const newest = history.data?.reduce((a, b) => (b.version > a.version ? b : a));
  const by = newest && newest.createdAt >= theirs.updatedAt ? newest.changedBy : undefined;
  const headline =
    by && by !== "user"
      ? `Changed by ${BY[by]} while you were editing`
      : "Changed elsewhere while you were editing";
  const title = draft.title.trim();
  const body = draft.body.trim();

  return (
    <div className={styles.conflict} role="alert">
      <p className={styles.conflictTitle}>{headline}</p>
      <p className={styles.conflictHint}>
        Your draft is kept. Compare, then save over it or discard your draft.
      </p>
      <div className={controls.row}>
        <button
          type="button"
          className={controls.button}
          aria-expanded={comparing}
          onClick={onCompare}
        >
          Compare
        </button>
        <button
          type="button"
          className={controls.secondary}
          onClick={onSaveOver}
          disabled={busy || unexplained}
        >
          Save over it
        </button>
        <button type="button" className={controls.button} onClick={onDiscard} disabled={busy}>
          Discard draft
        </button>
      </div>
      {comparing && (
        <div className={styles.compare}>
          <p className={styles.compareKey}>Their text, struck through where your draft differs</p>
          {theirs.title !== title && (
            <DiffText className={styles.compareTitle} ops={diffWords(theirs.title, title)} />
          )}
          <DiffText className={styles.compareBody} ops={diffWords(theirs.body, body)} />
        </div>
      )}
    </div>
  );
}
