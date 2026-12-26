import type { Memory, SearchHit } from "@kepler/backend/protocol";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import controls from "../components/controls.module.css";
import { ArchiveIcon, MergeIcon, MoreIcon, RestoreIcon, TrashIcon } from "../components/icons";
import { nativeMenus, openNativeMenuUnder } from "../components/native";
import {
  useArchiveMemory,
  useDeleteMemoryForever,
  useMergeMemories,
  useRestoreMemory,
} from "../data/mutations";
import { platformWords } from "../data/platform";
import { useMemory } from "../data/queries";
import { useLinger } from "../shell/useLinger";
import { useAppState } from "../state/app-state";
import { quoted } from "./labels";
import { MemoryPicker } from "./MemoryPicker";
import styles from "./MoreMenu.module.css";

/** How long the menu takes to leave (a little under --dur-fast, MoreMenu.module.css). */
const LEAVE_MS = 100;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Item {
  icon: typeof ArchiveIcon;
  destructive?: boolean;
  label: string;
  run(): void;
}

/**
 * The ⋯ menu: Merge with… (active memories), Archive or Restore, and Delete forever (archived
 * memories only, app only, after a confirm that names the memory). Arrow keys move, Esc closes
 * only the menu.
 */
export function MoreMenu({ memory, onMerge }: { memory: Memory; onMerge(): void }) {
  const [, dispatch] = useAppState();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const archive = useArchiveMemory();
  const restore = useRestoreMemory();
  const remove = useDeleteMemoryForever();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  // A closed menu stays (inert) while it fades out; opened again meanwhile, it turns back.
  const present = useLinger(open ? true : null, LEAVE_MS);

  const run = (action: () => Promise<unknown>, failed: string) => {
    setError(null);
    action().catch((err) => setError(`${failed} ${message(err)}`));
  };

  const items: Item[] = memory.archived
    ? [
        {
          icon: RestoreIcon,
          label: "Restore",
          run: () => run(() => restore.mutateAsync({ id: memory.id }), "Couldn't restore it."),
        },
        {
          icon: TrashIcon,
          destructive: true,
          label: "Delete forever",
          run: () => setConfirming(true),
        },
      ]
    : [
        { icon: MergeIcon, label: "Merge with…", run: onMerge },
        {
          icon: ArchiveIcon,
          label: "Archive",
          run: () => run(() => archive.mutateAsync({ id: memory.id }), "Couldn't archive it."),
        },
      ];

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  // The first item takes focus; a click anywhere else closes the menu.
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = entries.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => entries[(i + entries.length) % entries.length]?.focus();
    switch (event.key) {
      case "Escape":
        event.stopPropagation();
        close(true);
        break;
      case "ArrowDown":
        focus(at + 1);
        break;
      case "ArrowUp":
        focus(at - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(entries.length - 1);
        break;
      case "Tab":
        close(false);
        return;
      default:
        return;
    }
    event.preventDefault();
  };

  const deleteForever = async () => {
    try {
      await remove.mutateAsync({ id: memory.id });
      setConfirming(false);
      dispatch({ type: "selectMemory", id: null });
    } catch {
      // The dialog shows the error and stays open.
    }
  };

  return (
    <div className={styles.wrap}>
      <button
        ref={button}
        type="button"
        className={controls.icon}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        onClick={(e) => {
          if (nativeMenus())
            void openNativeMenuUnder(
              e.currentTarget,
              items.map(({ label, run }) => ({ label, run })),
            );
          else setOpen((o) => !o);
        }}
      >
        <MoreIcon />
      </button>
      {present && (
        <div
          ref={menu}
          id={`${id}-menu`}
          className={styles.menu}
          role="menu"
          aria-label="More actions"
          tabIndex={-1}
          data-leaving={open ? undefined : ""}
          inert={!open}
          onKeyDown={onKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={styles.item}
              data-danger={item.destructive}
              onClick={() => {
                close(true);
                item.run();
              }}
            >
              <item.icon />
              {item.label}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className={`${controls.error} ${styles.error}`} role="alert">
          {error}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Delete ${quoted(memory.title)} forever?`}
          destructive
          confirmLabel="Delete forever"
          busy={remove.isPending}
          error={remove.error ? `Couldn't delete it. ${remove.error.message}` : null}
          onCancel={() => {
            remove.reset();
            setConfirming(false);
          }}
          onConfirm={() => void deleteForever()}
        >
          <p>
            It and all its versions are removed from {platformWords().machine}. This can't be
            undone.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * Merge with…: pick the duplicate, then choose or edit the text the kept memory ends with. The
 * other memory is archived with a `supersedes` link from this one; both histories stay.
 */
export function MergeFlow({ memory, onDone }: { memory: Memory; onDone(): void }) {
  const [other, setOther] = useState<SearchHit | null>(null);
  const [text, setText] = useState(memory.body);
  /** The version of this memory the combined text started from. */
  const [seed, setSeed] = useState({ updatedAt: memory.updatedAt, body: memory.body });
  const [error, setError] = useState<string | null>(null);
  const merge = useMergeMemories();
  const otherMemory = useMemory(other?.id ?? null);
  const textId = useId();

  if (!other) {
    return (
      <section className={styles.merge} aria-label="Merge with another memory">
        <p className={styles.mergeIntro}>
          Pick the memory that says the same as {quoted(memory.title)}. It is archived and this one
          keeps going.
        </p>
        <MemoryPicker
          label="Find a memory to merge into this one"
          excludeId={memory.id}
          onPick={setOther}
          onCancel={onDone}
        />
      </section>
    );
  }

  const theirText = otherMemory.data?.memory.body;
  const submit = async () => {
    setError(null);
    // Someone changed this memory during the merge: never write the old text over theirs.
    if (memory.updatedAt !== seed.updatedAt) {
      const untouched = text === seed.body;
      setSeed({ updatedAt: memory.updatedAt, body: memory.body });
      if (untouched) setText(memory.body);
      setError(
        untouched
          ? `${quoted(memory.title)} changed while you were merging. The text below is what it says now; check it, then merge.`
          : `${quoted(memory.title)} changed while you were merging. Your combined text is kept; merge again to use it.`,
      );
      return;
    }
    const body = text.trim();
    try {
      await merge.mutateAsync({
        keep: memory.id,
        other: other.id,
        ...(body !== memory.body ? { body } : {}),
      });
      onDone();
    } catch (err) {
      setError(`Couldn't merge them. ${message(err)}`);
    }
  };

  return (
    <section className={styles.merge} aria-label="Merge with another memory">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc here goes back to the memory, not out of the panel */}
      <div
        className={styles.mergeStep}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onDone();
        }}
      >
        <p className={styles.mergeIntro}>
          {quoted(other.title)} is archived and marked as replaced by this memory. Both histories
          stay.
        </p>
        <div className={controls.row}>
          <button
            type="button"
            className={controls.button}
            aria-pressed={text === memory.body}
            onClick={() => setText(memory.body)}
          >
            Use this memory’s text
          </button>
          <button
            type="button"
            className={`${controls.button} ${styles.namesMemory}`}
            title={`Use ${quoted(other.title)}’s text`}
            aria-pressed={theirText !== undefined && text === theirText}
            disabled={theirText === undefined}
            onClick={() => theirText !== undefined && setText(theirText)}
          >
            {`Use ${quoted(other.title)}’s text`}
          </button>
        </div>
        <label className={controls.hidden} htmlFor={textId}>
          Combined text
        </label>
        <textarea
          id={textId}
          className={styles.combined}
          value={text}
          maxLength={20_000}
          onChange={(e) => setText(e.target.value)}
        />
        {error && (
          <p className={controls.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.mergeActions}>
          <button type="button" className={controls.button} onClick={onDone}>
            Cancel
          </button>
          <button
            type="button"
            className={controls.primary}
            disabled={merge.isPending || text.trim() === ""}
            onClick={() => void submit()}
          >
            Merge
          </button>
        </div>
      </div>
    </section>
  );
}
