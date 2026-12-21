import { type KeyboardEvent, useId, useState } from "react";
import controls from "../../components/controls.module.css";
import { ClearIcon, PlusIcon } from "../../components/icons";
import {
  agentPrompt,
  blueprintProblem,
  countTopics,
  type DraftTopic,
  developerStarter,
  draftTopic,
  editTopic,
  MAX_DEPTH,
  MAX_NAME,
  parseProposal,
} from "./blueprint";
import styles from "./StartingTopics.module.css";

export type StartMode = "blank" | "developer" | "agent";

/** Everything the New project dialog keeps about its starting topics. Each mode keeps its own tree. */
export interface StartState {
  mode: StartMode;
  trees: Record<StartMode, DraftTopic[]>;
  repository: string;
  paste: string;
}

export function initialStart(): StartState {
  return {
    mode: "blank",
    trees: { blank: [], developer: developerStarter(), agent: [] },
    repository: "",
    paste: "",
  };
}

/** The topics Create would make now. */
export const chosenTopics = (s: StartState): DraftTopic[] => s.trees[s.mode];

/** What stops Create, in plain words, or null. */
export function startProblem(s: StartState): string | null {
  if (s.mode === "agent" && !s.trees.agent.length && s.paste.trim())
    return "Check the pasted proposal first, or clear it.";
  return blueprintProblem(chosenTopics(s));
}

const MODES: readonly { id: StartMode; label: string; help: string }[] = [
  { id: "blank", label: "Blank", help: "No topics yet. Add your own if you like." },
  {
    id: "developer",
    label: "Developer starter",
    help: "Suggestions for a software project. Rename, remove or add anything.",
  },
  {
    id: "agent",
    label: "From your agent",
    help: "Your agent proposes topics for this project. Memento sends nothing itself.",
  },
];

export function StartingTopics({
  state,
  onChange,
  project,
  disabled,
}: {
  state: StartState;
  onChange(next: StartState): void;
  project: { name: string; description: string };
  disabled: boolean;
}) {
  const topics = chosenTopics(state);
  const setTopics = (next: DraftTopic[]) =>
    onChange({ ...state, trees: { ...state.trees, [state.mode]: next } });
  const mode = MODES.find((m) => m.id === state.mode) ?? MODES[0];
  const count = countTopics(topics);

  return (
    <fieldset className={styles.topics} disabled={disabled}>
      <legend className={styles.legend}>Starting topics</legend>
      <div className={styles.modes}>
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={controls.button}
            aria-pressed={state.mode === m.id}
            onClick={() => onChange({ ...state, mode: m.id })}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className={styles.help}>{mode?.help}</p>

      {state.mode === "agent" && (
        <AgentProposal state={state} onChange={onChange} project={project} />
      )}

      {(state.mode !== "agent" || topics.length > 0) && (
        <TopicTree topics={topics} onChange={setTopics} />
      )}
      {count > 0 && (
        <p className={styles.help} aria-live="polite">
          {`${count} ${count === 1 ? "topic" : "topics"}. Nothing is created until you choose Create project.`}
        </p>
      )}
    </fieldset>
  );
}

// ---- From your agent ----

function AgentProposal({
  state,
  onChange,
  project,
}: {
  state: StartState;
  onChange(next: StartState): void;
  project: { name: string; description: string };
}) {
  const ids = useId();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const prompt = agentPrompt({ ...project, repository: state.repository });
  const checked = state.trees.agent.length > 0;

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  const check = () => {
    const parsed = parseProposal(state.paste);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(null);
    onChange({ ...state, trees: { ...state.trees, agent: parsed.topics } });
  };

  return (
    <div className={styles.agent}>
      <ol className={styles.steps}>
        <li>
          <label className={styles.label} htmlFor={`${ids}-repo`}>
            Repository folder <span className={styles.optional}>Optional</span>
          </label>
          <input
            id={`${ids}-repo`}
            className={styles.field}
            placeholder="C:\path\to\repository"
            autoComplete="off"
            spellCheck={false}
            value={state.repository}
            onChange={(e) => onChange({ ...state, repository: e.target.value })}
            onKeyDown={stopEnter}
          />
        </li>
        <li className={styles.row}>
          <button type="button" className={controls.button} onClick={() => void copyPrompt()}>
            Copy prompt for your agent
          </button>
          <span className={styles.help} role="status">
            {copy === "copied" ? "Copied. Paste it into Claude Code, Codex or Claude Desktop." : ""}
          </span>
        </li>
        {copy === "failed" && (
          <li>
            <p className={styles.help} role="alert">
              Couldn’t access the clipboard. Copy the prompt below manually.
            </p>
            <textarea
              className={styles.field}
              aria-label="Prompt for your agent"
              readOnly
              rows={4}
              value={prompt}
              onFocus={(e) => e.currentTarget.select()}
            />
          </li>
        )}
        <li>
          <label className={styles.label} htmlFor={`${ids}-paste`}>
            Agent’s reply
          </label>
          <textarea
            id={`${ids}-paste`}
            className={styles.field}
            rows={3}
            placeholder="Paste the reply with the proposed topics"
            value={state.paste}
            onChange={(e) => {
              setError(null);
              onChange({ ...state, paste: e.target.value });
            }}
          />
          <div className={styles.row}>
            <button
              type="button"
              className={controls.button}
              disabled={!state.paste.trim()}
              onClick={check}
            >
              {checked ? "Check again" : "Check proposal"}
            </button>
            {checked && (
              <button
                type="button"
                className={controls.button}
                onClick={() =>
                  onChange({ ...state, paste: "", trees: { ...state.trees, agent: [] } })
                }
              >
                Clear
              </button>
            )}
          </div>
          {error && (
            <p className={controls.error} role="alert">
              {error}
            </p>
          )}
        </li>
      </ol>
    </div>
  );
}

// ---- The tree ----

/** Enter in a topic field must not submit the dialog and create the project. */
function stopEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") event.preventDefault();
}

function TopicTree({
  topics,
  onChange,
}: {
  topics: DraftTopic[];
  onChange(next: DraftTopic[]): void;
}) {
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const add = (parent: string | null) => {
    const fresh = draftTopic();
    setFocusKey(fresh.key);
    onChange(
      parent === null
        ? [...topics, fresh]
        : editTopic(topics, parent, (t) => ({ ...t, children: [...t.children, fresh] })),
    );
  };
  const problem = blueprintProblem(topics);
  return (
    <div className={styles.tree}>
      {topics.length > 0 && (
        <ul className={styles.list} aria-label="Starting topics">
          {topics.map((t) => (
            <TopicRow
              key={t.key}
              topic={t}
              depth={1}
              focusKey={focusKey}
              onEdit={(key, fn) => onChange(editTopic(topics, key, fn))}
              onAdd={add}
            />
          ))}
        </ul>
      )}
      <button type="button" className={styles.add} onClick={() => add(null)}>
        <PlusIcon />
        Add topic
      </button>
      {problem && topics.length > 0 && (
        <p className={controls.error} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function TopicRow({
  topic,
  depth,
  focusKey,
  onEdit,
  onAdd,
}: {
  topic: DraftTopic;
  depth: number;
  focusKey: string | null;
  onEdit(key: string, fn: (t: DraftTopic) => DraftTopic | null): void;
  onAdd(parent: string): void;
}) {
  const label = topic.name.trim() || "unnamed topic";
  return (
    <li className={styles.item}>
      <div className={styles.topicRow}>
        <input
          className={styles.topicField}
          aria-label={depth === 1 ? "Topic name" : `Subtopic name, level ${depth}`}
          placeholder={depth === 1 ? "Topic" : "Subtopic"}
          maxLength={MAX_NAME + 20}
          autoComplete="off"
          // Only a topic just added takes the focus, so typing can start at once.
          // biome-ignore lint/a11y/noAutofocus: focus follows the person's own Add.
          autoFocus={topic.key === focusKey}
          value={topic.name}
          onChange={(e) => {
            const name = e.target.value;
            onEdit(topic.key, (t) => ({ ...t, name }));
          }}
          onKeyDown={stopEnter}
        />
        {depth < MAX_DEPTH && (
          <button
            type="button"
            className={controls.icon}
            aria-label={`Add subtopic under ${label}`}
            title="Add subtopic"
            onClick={() => onAdd(topic.key)}
          >
            <PlusIcon />
          </button>
        )}
        <button
          type="button"
          className={controls.icon}
          aria-label={`Remove ${label}`}
          title={topic.children.length ? "Remove with its subtopics" : "Remove"}
          onClick={() => onEdit(topic.key, () => null)}
        >
          <ClearIcon />
        </button>
      </div>
      {topic.children.length > 0 && (
        <ul className={styles.list}>
          {topic.children.map((c) => (
            <TopicRow
              key={c.key}
              topic={c}
              depth={depth + 1}
              focusKey={focusKey}
              onEdit={onEdit}
              onAdd={onAdd}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
