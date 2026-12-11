import { CLAUDE_PATH, OPENAI_PATH } from "../../components/brand/marks";
import { AGENT_NAME, type Agent } from "../project-stats";
import styles from "./tabs.module.css";

/** The colour token each agent is drawn in on this page (space spec §10.2, agents). */
export const AGENT_COLOR: Record<Agent, string> = {
  "claude-code": "var(--agent-claude-code)",
  "claude-desktop": "var(--agent-claude-desktop)",
  codex: "var(--agent-codex)",
  you: "var(--agent-you)",
};

/**
 * An agent's mark: the Claude spark for both Claude clients, the OpenAI mark for Codex, a person
 * for You. Decorative by default, since the agent's name is always written beside it.
 */
export function AgentMark({
  agent,
  size = 16,
  tile = false,
}: {
  agent: Agent;
  size?: number;
  /** In a small square tile, as in the agents table and the sessions rail. */
  tile?: boolean;
}) {
  // The marks keep their own colours: both Claude clients draw the Claude mark in Claude's orange
  // (Desktop's peach is for the chart only, to tell the two apart), and Codex's mark is white, so
  // the grey of its chart colour isn't lost on the dark.
  const color =
    agent === "codex"
      ? "var(--text)"
      : agent === "claude-desktop"
        ? AGENT_COLOR["claude-code"]
        : AGENT_COLOR[agent];
  const glyph =
    agent === "you" ? (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="8.5" r="4" />
        <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
      </svg>
    ) : (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d={agent === "codex" ? OPENAI_PATH : CLAUDE_PATH} />
      </svg>
    );
  return (
    <span
      className={tile ? styles.markTile : styles.mark}
      style={{ color }}
      title={tile ? undefined : AGENT_NAME[agent]}
    >
      {glyph}
    </span>
  );
}
