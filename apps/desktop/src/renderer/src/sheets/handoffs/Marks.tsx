import type { HandoffResults, HandoffSummary } from "@kepler/backend/protocol";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, Icon } from "../../components/icons";
import { AgentMark, Monogram } from "../project/AgentMark";
import { AGENT_NAME, AGENTS } from "../project-stats";
import { date, labels, request } from "./api";
import s from "./Browser.module.css";

export function Author({ name: agentName }: { name?: string }) {
  const name = agentName?.trim() || "Unknown agent";
  const value = name.toLowerCase();
  // An MCP client names itself however it likes ("codex-mcp-client" through T3 Code), so after an
  // exact match, fall back to the name's first word: "codex-mcp-client" is Codex.
  const first = value.split(/[^a-z0-9]+/)[0];
  const firstWord = (a: (typeof AGENTS)[number]) => AGENT_NAME[a].toLowerCase().split(" ")[0];
  const agent =
    AGENTS.find(
      (a) => a === value || AGENT_NAME[a].toLowerCase() === value || firstWord(a) === value,
    ) ?? AGENTS.find((a) => a !== "you" && firstWord(a) === first);
  return (
    <span className={s.author} title={name}>
      {agent ? <AgentMark agent={agent} size={15} /> : <Monogram name={name} size={16} />}
      <span>{agent ? AGENT_NAME[agent] : name}</span>
    </span>
  );
}
export const Clip = () => (
  <Icon>
    <path d="m20 11-9.1 9.1a5.5 5.5 0 0 1-7.8-7.8L12.2 3.2a4 4 0 0 1 5.7 5.7l-9 9a2.4 2.4 0 0 1-3.4-3.4L14 6" />
  </Icon>
);
export const Arrow = () => (
  <Icon size={14}>
    <path d="M5 19 19 5M6 5h13v13" />
  </Icon>
);
export const Branch = () => (
  <Icon>
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="6" r="3" />
    <path d="M6 3v12m3 3q9 0 9-9" />
  </Icon>
);
export const OpenTask = () => (
  <Icon size={17}>
    <circle cx="12" cy="12" r="9" />
  </Icon>
);
export const Check = () => (
  <Icon size={17}>
    <circle cx="12" cy="12" r="9.4" fill="currentColor" />
    <path d="m7.5 12 3 3 6-6" stroke="var(--on-primary)" strokeWidth="2.3" />
  </Icon>
);
export const Target = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1" />
  </Icon>
);
export const Next = () => (
  <Icon>
    <path d="M3 5v8q0 2 2 2h15m-6-6 6 6-6 6" />
  </Icon>
);

const marks = {
  open: <OpenTask />,
  in_progress: (
    <Icon size={17}>
      <circle cx="12" cy="12" r="9" />
      <path fill="currentColor" stroke="none" d="M12 6a6 6 0 0 1 0 12Z" />
    </Icon>
  ),
  completed: <Check />,
  draft: (
    <Icon size={17}>
      <circle cx="12" cy="12" r="9" strokeDasharray="3 4.06" />
    </Icon>
  ),
  archived: <ArchiveIcon />,
};
export function Status({
  value,
  compact = false,
  label,
}: {
  value: HandoffSummary["status"];
  compact?: boolean;
  label?: string;
}) {
  return (
    <span className={s.status} data-state={value} title={compact ? labels[value] : undefined}>
      {marks[value]}
      {!compact && (label ?? labels[value])}
    </span>
  );
}
export function Ring({ done, total }: { done: number; total: number }) {
  return (
    <svg
      className={s.ring}
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      strokeWidth="3"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7" stroke="var(--edge-3)" />
      <circle
        cx="10"
        cy="10"
        r="7"
        stroke="var(--text)"
        pathLength="1"
        strokeDasharray="1"
        strokeDashoffset={1 - done / total}
        transform="rotate(-90 10 10)"
      />
    </svg>
  );
}
type Pull = HandoffResults["get"]["pulls"][number];
const states = {
  open: "Open",
  closed: "Closed",
  merged: "Merged",
  draft: "Draft",
  limited: "Rate limited",
  off: "Checks off",
  unknown: "Status unavailable",
  pending: "Checking…",
  link: "Pull request",
};
function GitSign({ state }: { state: keyof typeof states }) {
  return (
    <Icon size={16}>
      <circle cx="5" cy="5" r="2.6" />
      <circle cx="5" cy="19" r="2.6" />
      <circle cx="19" cy="19" r="2.6" />
      <path d="M5 8v8" />
      {state === "merged" ? (
        <path d="M5 8c0 7 10 3 13 8" />
      ) : state === "closed" ? (
        <path d="m15 3 6 6m0-6-6 6m-3 3v4" />
      ) : (
        <path
          strokeDasharray={state === "draft" ? "2 3" : undefined}
          d="M19 16V8q0-3-3-3h-5m3-3-3 3 3 3"
        />
      )}
    </Icon>
  );
}
// The list and reader share one request. Drop the result on leaving the sheet
// so the next visit rechecks public status without polling in the background.
export function PullLink({
  pull,
  variant = "compact",
  live = true,
}: {
  pull: Pull;
  variant?: "compact" | "header" | "detail";
  live?: boolean;
}) {
  const { repo, number, href } = pull;
  const q = useQuery({
    queryKey: ["handoff-pull", repo.toLowerCase(), number],
    queryFn: () => request("pullStatus", { repo, number }),
    enabled: live,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const state = !live ? "link" : (q.data?.state ?? (q.isPending ? "pending" : "unknown"));
  const title = q.data && "title" in q.data ? q.data.title : "";
  const staleAt = live && q.data && "title" in q.data ? q.data.staleAt : undefined;
  const label = `${repo} #${number} — ${states[state]}${staleAt ? ` (last checked ${date(new Date(staleAt).toISOString())})` : ""}`;
  return (
    <a
      className={s.pull}
      data-state={state}
      data-variant={variant}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
      title={label + (title ? ` — ${title}` : "")}
      aria-label={`GitHub ${label}`}
    >
      <GitSign state={state} />
      {variant === "detail" ? (
        <>
          <span className={s.pullTitle}>
            {title && <strong>{title}</strong>}
            <span>
              {repo} #{number}
            </span>
          </span>
          <span>
            {states[state]}
            {staleAt ? " (cached)" : ""}
          </span>
          <Arrow />
        </>
      ) : (
        <>
          #{number}
          {variant === "header" && (
            <>
              <span>
                {states[state]}
                {staleAt ? " (cached)" : ""}
              </span>
              <Arrow />
            </>
          )}
        </>
      )}
    </a>
  );
}
