import type { ConnectClient } from "@kepler/backend/protocol";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ArchiveIcon, ClearIcon, SearchIcon } from "../../components/icons";
import { SelectionGlide } from "../../components/SelectionGlide";
import { agentName, sameAgent } from "../../data/agents";
import { useMenuPresence } from "../../shell/useMenuPresence";
import styles from "../SessionsSheet.module.css";
import { AgentGlyph } from "./AgentGlyph";
import { EscStep } from "./EscStep";

const count = (n: number) => n.toLocaleString();

/**
 * The bar over the list: a chip per agent with sessions (its mark and how many match the other
 * filters), "+N" for connected agents with none yet, the session search, and Archived. The chips
 * are one radio group: one Tab stop, the arrows move the choice.
 */
export function Toolbar({
  projectTools,
  agents,
  counts,
  total,
  idle,
  client,
  onClient,
  query,
  onQuery,
  found,
  archived,
  onArchived,
  searchRef,
}: {
  projectTools?: ReactNode;
  /** The agents with a chip, in order. */
  agents: ConnectClient[];
  /** How many sessions each agent has under the other filters (project, search). */
  counts: Partial<Record<ConnectClient, number>>;
  /** All of them under the other filters. */
  total: number;
  /** Connected agents with no sessions yet. */
  idle: ConnectClient[];
  client: ConnectClient | "";
  onClient(c: ConnectClient | ""): void;
  query: string;
  onQuery(q: string): void;
  /** How many sessions the search finds under every filter. */
  found: number;
  archived: boolean;
  onArchived(a: boolean): void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const options: (ConnectClient | "")[] = ["", ...agents];
  const chips = useRef<(HTMLButtonElement | null)[]>([]);

  const onChipKey = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const to = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: options.length - 1,
    }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = (to + options.length) % options.length;
    onClient(options[next] ?? "");
    chips.current[next]?.focus();
  };

  return (
    <div className={styles.bar}>
      <div className={styles.agentRow}>
        <div className={styles.agents} role="radiogroup" aria-label="Agent">
          {options.map((value, i) => {
            const on = value === "" ? client === "" : sameAgent(client, value);
            const n = value === "" ? total : (counts[value] ?? 0);
            return (
              // biome-ignore lint/a11y/useSemanticElements: chips that pick one, drawn as buttons with roving focus
              <button
                key={value || "all"}
                ref={(el) => {
                  chips.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                className={styles.chip}
                onClick={() => onClient(value)}
                onKeyDown={(e) => onChipKey(e, i)}
              >
                {value !== "" && <AgentGlyph client={value} />}
                {value === "" ? "All" : agentName(value)}
                <span className={styles.num}>{count(n)}</span>
              </button>
            );
          })}
          <SelectionGlide />
        </div>
        {idle.length > 0 && <IdleAgents idle={idle} />}
      </div>
      {projectTools}
      <Search query={query} onQuery={onQuery} found={found} inputRef={searchRef} />
      <button
        type="button"
        className={styles.quiet}
        aria-pressed={archived}
        onClick={() => onArchived(!archived)}
      >
        <ArchiveIcon /> Archived
      </button>
    </div>
  );
}

/** "+N": the connected agents with no sessions yet, in a small panel that opens below it. */
function IdleAgents({ idle }: { idle: ConnectClient[] }) {
  const [open, setOpen] = useState(false);
  const present = useMenuPresence(open ? true : null);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // A click elsewhere, the window resizing or anything scrolling closes it: it never floats away
  // from the chip it belongs to.
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      const t = event.target as Node | null;
      if (t && (button.current?.contains(t) || panel.current?.contains(t))) return;
      setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [open]);

  return (
    <div className={styles.idle}>
      {open && <EscStep onEsc={() => setOpen(false)} />}
      <button
        ref={button}
        type="button"
        className={styles.moreChip}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${idle.length} more ${idle.length === 1 ? "agent" : "agents"}, no sessions yet`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          // Esc closes the panel first; the sheet stays.
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      >
        +{idle.length}
      </button>
      <div
        ref={panel}
        id={panelId}
        className={styles.idlePanel}
        data-glass="menu"
        hidden={!present}
        inert={(!!present && !open) || undefined}
        data-leaving={(!!present && !open) || undefined}
      >
        <p className={styles.idleNote}>Connected, no sessions yet</p>
        <ul className={styles.idleList}>
          {idle.map((c) => (
            <li key={c}>
              <AgentGlyph client={c} />
              <span>{agentName(c)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The session search: what it finds, a clear button, and "/" to come here from anywhere in the sheet. */
function Search({
  query,
  onQuery,
  found,
  inputRef,
}: {
  query: string;
  onQuery(q: string): void;
  found: number;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const searching = query.trim() !== "";
  return (
    <label className={styles.search} data-empty={query === "" || undefined}>
      <SearchIcon />
      <input
        ref={inputRef}
        type="search"
        placeholder="Search sessions"
        aria-label="Search sessions"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          // Esc clears the field first; with it empty, Esc is the window's again (closes the sheet).
          if (e.key === "Escape" && query !== "") {
            e.stopPropagation();
            onQuery("");
          }
        }}
      />
      <span className={styles.found} aria-live="polite">
        {searching ? (found > 0 ? `${count(found)} found` : "None") : ""}
      </span>
      {query !== "" && (
        <button
          type="button"
          className={styles.clear}
          aria-label="Clear the search"
          onClick={(e) => {
            e.preventDefault();
            onQuery("");
            inputRef.current?.focus();
          }}
        >
          <ClearIcon />
        </button>
      )}
      <span className={styles.key} aria-hidden="true">
        /
      </span>
    </label>
  );
}
