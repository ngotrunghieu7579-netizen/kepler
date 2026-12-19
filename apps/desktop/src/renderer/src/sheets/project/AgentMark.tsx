import { AGENT_INFO, CONFIG_AGENTS, type ConfigAgent } from "../../data/agents";
import { AGENT_NAME, type Agent } from "../project-stats";
import styles from "./tabs.module.css";

/**
 * The grey step each agent's data is drawn in on this page (the chart and the agents table): agent
 * colours are never data colours (Agreed 2026-12-14). The Claude apps, Codex and You have a step
 * each; the other coding agents share the "Other agents" band, a step of their own.
 */
export const AGENT_COLOR: Record<Agent | "other", string> = {
  "claude-code": "var(--agent-claude-code)",
  "claude-desktop": "var(--agent-claude-desktop)",
  codex: "var(--agent-codex)",
  ...(Object.fromEntries(CONFIG_AGENTS.map((a) => [a, "var(--tertiary)"])) as Record<
    ConfigAgent,
    string
  >),
  you: "var(--agent-you)",
  other: "var(--tertiary)",
};

// Separate SVG image documents keep each multicolour logo's masks and gradients local,
// even when the same mark appears in multiple lists at once.
const googleMarks = {
  "gemini-cli": new URL("../../components/brand/color/gemini-color.svg", import.meta.url).href,
  antigravity: new URL("../../components/brand/color/antigravity-color.svg", import.meta.url).href,
};

export function AgentSymbol({ client, size }: { client: Exclude<Agent, "you">; size: number }) {
  const { mark, name, brand } = AGENT_INFO[client];
  if (client === "antigravity" || client === "gemini-cli") {
    return (
      <img
        src={googleMarks[client]}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        style={{ flex: "none", display: "block" }}
        draggable={false}
      />
    );
  }
  if (!mark) return <Monogram name={name} size={size} />;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      style={{ flex: "none", color: brand }}
    >
      <path d={mark} />
    </svg>
  );
}

/**
 * An agent's mark: its official mark (the Claude spark for both Claude clients), a person for You,
 * or a letter monogram for an agent without one. Decorative, since the agent's name is always
 * written beside it.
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
  // Logos keep their brand colour everywhere (Agreed 2026-12-17); You is the person glyph in the
  // text colour.
  const color = agent === "you" ? "var(--text)" : AGENT_INFO[agent].brand;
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
      <AgentSymbol client={agent} size={size} />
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

/** The first letter of an agent's name, for one with no mark Kepler may draw. */
export function Monogram({ name, size }: { name: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <text
        x="12"
        y="12"
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
        fontSize="15"
        fontWeight="600"
      >
        {name.slice(0, 1).toUpperCase()}
      </text>
    </svg>
  );
}
