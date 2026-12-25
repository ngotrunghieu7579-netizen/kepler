import type { MemoryListRow } from "@kepler/backend/protocol";
import controls from "../components/controls.module.css";
import {
  ArchiveIcon,
  ClearIcon,
  MergeIcon,
  PinIcon,
  RestoreIcon,
  TrashIcon,
} from "../components/icons";
import { useMenuPresence } from "../shell/useMenuPresence";
import styles from "./MemoryBrowser.module.css";

/** The Move to project value for memories in no project. */
export const ABOUT_ME = "about-me";

interface Props {
  /** The selected memories that are in view. Nothing renders when there are none. */
  chosen: readonly MemoryListRow[];
  /** The Archived view offers Restore and Delete forever instead of the rest. */
  archived: boolean;
  busy: boolean;
  /** Where Move to project can send them. */
  projects: readonly { id: string; name: string }[];
  /** value is ABOUT_ME or a project id. */
  onMove(value: string): void;
  onPin(pinned: boolean): void;
  onArchive(): void;
  onMerge(): void;
  onRestore(): void;
  onDelete(): void;
  onClear(): void;
}

/** What can be done to the ticked memories (the memory browser). Merge appears for exactly two. */
export function BulkBar(props: Props) {
  const { archived, busy } = props;
  // On Mac the bar fades out with what it last said.
  const chosen = useMenuPresence(props.chosen.length ? props.chosen : null);
  const leaving = props.chosen.length === 0;
  if (!chosen) return null;
  const allPinned = chosen.every((row) => row.pinned);

  return (
    <section
      className={styles.bulk}
      data-glass="bar"
      data-leaving={leaving || undefined}
      inert={leaving || undefined}
      aria-label="Bulk actions"
    >
      <p className={styles.bulkCount}>{`${chosen.length.toLocaleString()} selected`}</p>
      <button
        type="button"
        className={`${controls.button} ${styles.bulkClear}`}
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={props.onClear}
      >
        <ClearIcon />
      </button>
      {!archived && (
        <>
          <select
            className={controls.select}
            aria-label="Move to project"
            value=""
            disabled={busy}
            onChange={(event) => props.onMove(event.target.value)}
          >
            <option value="" disabled>
              Move to project
            </option>
            <option value={ABOUT_ME}>About me</option>
            {props.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={controls.button}
            disabled={busy}
            onClick={() => props.onPin(!allPinned)}
          >
            <PinIcon />
            {allPinned ? "Unpin" : "Pin"}
          </button>
          <button
            type="button"
            className={controls.button}
            disabled={busy}
            onClick={props.onArchive}
          >
            <ArchiveIcon />
            Archive
          </button>
          {chosen.length === 2 && (
            <button
              type="button"
              className={controls.button}
              disabled={busy}
              onClick={props.onMerge}
            >
              <MergeIcon />
              Merge
            </button>
          )}
        </>
      )}
      {archived && (
        <>
          <button
            type="button"
            className={controls.button}
            disabled={busy}
            onClick={props.onRestore}
          >
            <RestoreIcon />
            Restore
          </button>
          <button
            type="button"
            className={controls.button}
            disabled={busy}
            onClick={props.onDelete}
          >
            <TrashIcon />
            Delete forever
          </button>
        </>
      )}
    </section>
  );
}
