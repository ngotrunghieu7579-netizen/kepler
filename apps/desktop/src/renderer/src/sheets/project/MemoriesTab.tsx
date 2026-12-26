import type { Memory, MemoryListRow, SessionRowView } from "@kepler/backend/protocol";
import { useId, useMemo, useState } from "react";
import { ClearIcon, PinIcon, SearchIcon } from "../../components/icons";
import { contextMenu } from "../../components/native";
import { SearchInput } from "../../components/SearchInput";
import { useMemoryMenu } from "../../data/memory-menu";
import { FAILED, KIND } from "../../panel/labels";
import { useAppState } from "../../state/app-state";
import {
  AGENT_NAME,
  AGENTS,
  type Agent,
  agentOf,
  clientsById,
  type DaySpan,
  inSpan,
  kindCounts,
  spanLabel,
} from "../project-stats";
import { sinceLabel } from "../projects-model";
import { AgentMark } from "./AgentMark";
import { KINDS_PLURAL } from "./OverviewTab";
import styles from "./tabs.module.css";

/** Rows drawn at once; a project bigger than this is searched or narrowed first. */
const SHOWN_MAX = 300;

/**
 * The project's memories: a strip of kinds that is both the filter and the project's make-up,
 * a search, who saved it, then the rows, pinned first. A row opens the memory in the reading panel.
 */
export function MemoriesTab({
  memories,
  sessions,
  kind,
  onKind,
  span = null,
  onSpan,
}: {
  memories: MemoryListRow[];
  sessions: SessionRowView[];
  kind: Memory["kind"] | null;
  onKind(kind: Memory["kind"] | null): void;
  /** The day or week picked on the Overview chart, or null for any time. */
  span?: DaySpan | null;
  onSpan?(span: DaySpan | null): void;
}) {
  const [{ selectedMemoryId }, dispatch] = useAppState();
  const memoryMenu = useMemoryMenu();
  const [query, setQuery] = useState("");
  const [agent, setAgent] = useState<Agent | null>(null);
  const searchId = useId();
  const clientOf = useMemo(() => clientsById(sessions), [sessions]);
  const kinds = useMemo(() => kindCounts(memories), [memories]);
  const present = useMemo(
    () => AGENTS.filter((a) => memories.some((m) => agentOf(m, clientOf) === a)),
    [memories, clientOf],
  );

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return memories
      .filter(
        (m) =>
          (kind === null || m.kind === kind) &&
          (span === null || inSpan(m.createdAt, span)) &&
          (agent === null || agentOf(m, clientOf) === agent) &&
          (words === "" || `${m.title} ${m.snippet}`.toLowerCase().includes(words)),
      )
      .sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
      );
  }, [memories, kind, span, agent, query, clientOf]);

  const filtered = kind !== null || span !== null || agent !== null || query.trim() !== "";

  return (
    <div className={styles.memories}>
      <fieldset className={styles.strip}>
        <legend className={styles.srOnly}>Kind</legend>
        <StripButton
          label="All"
          count={memories.length}
          share={1}
          on={kind === null}
          onPick={() => onKind(null)}
        />
        {kinds.map((k) => (
          <StripButton
            key={k.kind}
            label={KINDS_PLURAL[k.kind]}
            count={k.count}
            share={memories.length ? k.count / memories.length : 0}
            on={kind === k.kind}
            onPick={() => onKind(k.kind)}
          />
        ))}
      </fieldset>

      <div className={styles.filters}>
        <div className={styles.search}>
          <span className={styles.searchIcon} aria-hidden="true">
            <SearchIcon />
          </span>
          <label htmlFor={searchId} className={styles.srOnly}>
            Search this project's memories
          </label>
          <SearchInput
            layout="group"
            id={searchId}
            type="search"
            className={styles.searchField}
            placeholder="Search this project's memories"
            value={query}
            onValue={setQuery}
            onKeyDown={(event) => {
              // Esc clears the words first; with none, Esc is the window's again.
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </div>
        {span !== null && (
          // The chart's day or week: named, and cleared in one click.
          <button
            type="button"
            className={styles.spanChip}
            aria-label={`Added ${spanLabel(span)}. Clear`}
            onClick={() => onSpan?.(null)}
          >
            Added {spanLabel(span)}
            <span className={styles.spanClear} aria-hidden="true">
              <ClearIcon />
            </span>
          </button>
        )}
        <fieldset className={styles.chips}>
          <legend className={styles.srOnly}>Saved by</legend>
          <Chip label="Everyone" on={agent === null} onPick={() => setAgent(null)} />
          {present.map((a) => (
            <Chip key={a} label={AGENT_NAME[a]} on={agent === a} onPick={() => setAgent(a)} />
          ))}
        </fieldset>
      </div>

      <p className={styles.help} aria-live="polite">
        {filtered
          ? `${shown.length} of ${memories.length} ${shown.length === 1 ? "matches" : "match"}`
          : `${memories.length} memories`}
      </p>

      {shown.length === 0 ? (
        <p className={styles.emptyList}>
          {memories.length === 0
            ? "No memories in this project yet. Claude saves them here as you work."
            : span !== null
              ? `Nothing added ${spanLabel(span)} matches. Clear the date or the search.`
              : "No memories match. Clear the search or pick another kind."}
        </p>
      ) : (
        <ul className={styles.rows}>
          {shown.slice(0, SHOWN_MAX).map((m) => {
            const who = agentOf(m, clientOf);
            return (
              <li key={m.id}>
                <button
                  type="button"
                  className={styles.memRow}
                  aria-current={selectedMemoryId === m.id ? "true" : undefined}
                  onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                  {...contextMenu(() => memoryMenu(m))}
                >
                  <AgentMark agent={who} size={15} />
                  <span className={styles.memWords}>
                    <span className={styles.memTitle}>
                      {m.pinned && (
                        <span className={styles.pin} role="img" aria-label="Pinned">
                          <PinIcon />
                        </span>
                      )}
                      <span className={styles.ellipsis}>{m.title}</span>
                    </span>
                    {m.snippet && <span className={styles.memSnippet}>{m.snippet}</span>}
                  </span>
                  <span className={styles.memMeta}>
                    {m.failedWhy && <span className={styles.tag}>{FAILED}</span>}
                    <span className={styles.tag}>{KIND[m.kind]}</span>
                    <span>{sinceLabel(m.updatedAt)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > SHOWN_MAX && (
        <p className={styles.help}>
          Showing the newest {SHOWN_MAX} of {shown.length}.
        </p>
      )}
    </div>
  );
}

function StripButton({
  label,
  count,
  share,
  on,
  onPick,
}: {
  label: string;
  count: number;
  /** The kind's share of the project's memories, 0 to 1: drawn as a bar along the foot. */
  share: number;
  on: boolean;
  onPick(): void;
}) {
  return (
    <button type="button" aria-pressed={on} className={styles.stripButton} onClick={onPick}>
      <span className={styles.stripLabel}>{label}</span>
      <span className={styles.stripCount}>{count}</span>
      <span className={styles.stripShare} aria-hidden="true">
        <span style={{ width: `${Math.round(share * 100)}%` }} />
      </span>
    </button>
  );
}

export function Chip({ label, on, onPick }: { label: string; on: boolean; onPick(): void }) {
  return (
    <button type="button" aria-pressed={on} className={styles.chip} onClick={onPick}>
      {label}
    </button>
  );
}
