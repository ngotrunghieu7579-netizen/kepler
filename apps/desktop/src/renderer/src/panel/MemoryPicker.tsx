import type { SearchHit } from "@kepler/backend/protocol";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { SearchIcon } from "../components/icons";
import { SearchInput } from "../components/SearchInput";
import { useSearch } from "../data/queries";
import styles from "./MemoryPicker.module.css";

interface Props {
  /** The search box's name, e.g. "Find a memory to link". */
  label: string;
  /** The memory the panel shows: never offered. */
  excludeId: string;
  onPick(hit: SearchHit): void;
  onCancel(): void;
  /** Controls shown before the box, such as the link kind. */
  children?: ReactNode;
  busy?: boolean;
}

/**
 * Finds another memory with the app's search (keywords and meaning) for Add link and Merge
 * with…. Esc in it closes only the picker.
 */
export function MemoryPicker({ label, excludeId, onPick, onCancel, children, busy }: Props) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const search = useSearch(query);
  const typed = query.trim() !== "";
  const hits = typed
    ? (search.data ?? []).filter((hit) => hit.type === "memory" && hit.id !== excludeId)
    : [];

  useEffect(() => input.current?.focus(), []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onCancel();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc inside the picker closes it, not the panel
    <div className={styles.picker} onKeyDown={onKeyDown}>
      {children}
      <div className={styles.field}>
        <SearchIcon />
        <SearchInput
          layout="group"
          ref={input}
          className={styles.input}
          type="search"
          aria-label={label}
          aria-describedby={`${id}-status`}
          placeholder={label}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onValue={setQuery}
        />
      </div>
      {hits.length > 0 && (
        // While the answer for what is typed loads, the last answer stays, dimmed (UI-12).
        <ul
          className={styles.results}
          aria-busy={search.stale || undefined}
          data-stale={search.stale ? "" : undefined}
        >
          {hits.map((hit) => (
            <li key={hit.id}>
              <button
                type="button"
                className={styles.hit}
                disabled={busy}
                onClick={() => onPick(hit)}
              >
                <span className={styles.hitTitle}>{hit.title}</span>
                {hit.project && <span className={styles.hitDetail}>{hit.project.name}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className={styles.status} id={`${id}-status`} aria-live="polite">
        {typed && search.data !== undefined && !search.stale && hits.length === 0
          ? `Nothing matches “${query.trim()}”.`
          : ""}
      </p>
      <div className={controls.row}>
        <button type="button" className={controls.button} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
