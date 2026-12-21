import type { MemoryListRow, SessionRowView } from "@kepler/backend/protocol";
import { useMemo, useState } from "react";
import { ChevronIcon } from "../../components/icons";
import { agentName, DISPLAY_CLIENTS, sameAgent } from "../../data/agents";
import { useAppState } from "../../state/app-state";
import type { Agent } from "../project-stats";
import { memoriesNoun } from "../projects-model";
import { formatLength, groupByDay, STATUS_LABEL, sessionStatus } from "../timeline";
import { AgentMark } from "./AgentMark";
import { Chip } from "./MemoriesTab";
import styles from "./tabs.module.css";

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/**
 * The project's sessions as a timeline by day. A session opens in place to the opening of its
 * summary and the memories it saved; Open session goes to its full page in the Sessions sheet.
 */
export function SessionsTab({
  sessions,
  memories,
}: {
  sessions: SessionRowView[];
  memories: MemoryListRow[];
}) {
  const [, dispatch] = useAppState();
  const [agent, setAgent] = useState<SessionRowView["client"] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const now = useMemo(() => new Date(), []);

  const savedIn = useMemo(() => {
    const by = new Map<string, MemoryListRow[]>();
    for (const m of memories) {
      if (!m.sessionId) continue;
      by.set(m.sessionId, [...(by.get(m.sessionId) ?? []), m]);
    }
    return by;
  }, [memories]);

  const clients = useMemo(
    () => DISPLAY_CLIENTS.filter((c) => sessions.some((s) => sameAgent(s.client, c))),
    [sessions],
  );
  const days = useMemo(
    () =>
      groupByDay(
        agent === null ? sessions : sessions.filter((s) => sameAgent(s.client, agent)),
        now,
      ),
    [sessions, agent, now],
  );
  const waiting = sessions.filter((s) => sessionStatus(s) !== "summarized").length;

  return (
    <div className={styles.sessions}>
      <div className={styles.sessionsHead}>
        <p className={styles.help}>
          {sessions.length === 0
            ? "No sessions in this project yet."
            : `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}${waiting > 0 ? `, ${waiting} waiting for a summary` : ""}`}
        </p>
        {clients.length > 1 && (
          <fieldset className={styles.chips}>
            <legend className={styles.srOnly}>Agent</legend>
            <Chip label="Everyone" on={agent === null} onPick={() => setAgent(null)} />
            {clients.map((c) => (
              <Chip key={c} label={agentName(c)} on={agent === c} onPick={() => setAgent(c)} />
            ))}
          </fieldset>
        )}
      </div>

      {days.map((day) => (
        <section key={day.day} className={styles.day} aria-label={day.label}>
          <h3 className={styles.dayLabel}>{day.label}</h3>
          <ol className={styles.timeline}>
            {day.sessions.map((s) => {
              const isOpen = open === s.id;
              const status = sessionStatus(s);
              const saved = savedIn.get(s.id) ?? [];
              const length = formatLength(s.startedAt, s.endedAt);
              const start = time.format(new Date(s.startedAt));
              const meta = [
                s.endedAt === null
                  ? `${start}, still open`
                  : length
                    ? `${start}, ${length}`
                    : start,
                saved.length > 0 ? `${saved.length} ${memoriesNoun(saved.length)}` : null,
              ]
                .filter(Boolean)
                .join(", ");
              const panelId = `session-${s.id}`;
              return (
                <li key={s.id} className={styles.stop}>
                  <span className={styles.rail} aria-hidden="true">
                    <AgentMark agent={s.client as Agent} size={16} />
                  </span>
                  <div className={styles.card} data-open={isOpen ? "" : undefined}>
                    <button
                      type="button"
                      className={styles.cardHead}
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpen(isOpen ? null : s.id)}
                    >
                      <span className={styles.cardWords}>
                        <span className={styles.cardTitle}>{s.title || "Untitled session"}</span>
                        <span className={styles.cardMeta}>{meta}</span>
                      </span>
                      <span className={styles.state}>
                        <span
                          className={styles.dot}
                          data-done={status === "summarized" ? "" : undefined}
                          aria-hidden="true"
                        />
                        {s.endedAt === null ? "Still open" : STATUS_LABEL[status]}
                        <span className={styles.turn} aria-hidden="true">
                          <ChevronIcon />
                        </span>
                      </span>
                    </button>
                    <div id={panelId} className={styles.reveal} data-open={isOpen ? "" : undefined}>
                      <div className={styles.revealInner}>
                        <div className={styles.cardBody} inert={!isOpen}>
                          <p className={styles.gist}>
                            {s.gist ??
                              (status === "summarized"
                                ? "The summary has no text yet."
                                : "No summary yet. Memento writes it in the background.")}
                          </p>
                          {saved.length > 0 && (
                            <div className={styles.savedBlock}>
                              <span className={styles.help}>Memories saved in this session</span>
                              <ul className={styles.saved}>
                                {saved.slice(0, 6).map((m) => (
                                  <li key={m.id}>
                                    <button
                                      type="button"
                                      className={styles.savedRow}
                                      onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                                    >
                                      {m.title}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          <div>
                            <button
                              type="button"
                              className={styles.quiet}
                              onClick={() =>
                                dispatch({ type: "openSheet", sheet: "sessions", target: s.id })
                              }
                            >
                              Open session
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
