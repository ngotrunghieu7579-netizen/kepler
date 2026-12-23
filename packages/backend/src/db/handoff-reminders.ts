// What Memento already reminded a session about, in <data>/handoff-reminders/<sessionId>.json, so a
// reminder is never repeated for the same work. Hot path (the Stop hook): node built-ins only.
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../docs/files.js";

export interface HandoffReminders {
  /** When the session was asked whether its work belongs to one of the project's open handoffs. */
  offeredAt?: string;
  /** Per handoff: the last end-of-turn reminder, and how many in a row the agent did not act on. */
  handoffs: Record<string, { at: string; unanswered: number }>;
  /** Per handoff: the last reminder in the middle of a turn. */
  progress: Record<string, string>;
}

const DIR = "handoff-reminders";
const KEEP_MS = 30 * 24 * 3_600_000;

/** `sessionId` must have passed isValidSessionId: it becomes a file name. */
const fileOf = (dataDir: string, sessionId: string) => join(dataDir, DIR, `${sessionId}.json`);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function readReminders(dataDir: string, sessionId: string): HandoffReminders {
  const empty: HandoffReminders = { handoffs: {}, progress: {} };
  try {
    const raw: unknown = JSON.parse(readFileSync(fileOf(dataDir, sessionId), "utf8"));
    if (!isObject(raw)) return empty;
    return {
      ...(typeof raw.offeredAt === "string" ? { offeredAt: raw.offeredAt } : {}),
      handoffs: isObject(raw.handoffs) ? (raw.handoffs as HandoffReminders["handoffs"]) : {},
      progress: isObject(raw.progress) ? (raw.progress as HandoffReminders["progress"]) : {},
    };
  } catch {
    return empty;
  }
}

/** Throws when it can't be written: the caller then stays silent rather than risk repeating itself. */
export function writeReminders(
  dataDir: string,
  sessionId: string,
  reminders: HandoffReminders,
  now: Date,
): void {
  writeFileAtomic(fileOf(dataDir, sessionId), JSON.stringify(reminders));
  const dir = join(dataDir, DIR);
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    try {
      if (now.getTime() - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true });
    } catch {
      // Gone already.
    }
  }
}
