// session_skill rows: which skills a session used, pinned to a stored version only by exact text.
import { bodyHash, parseSkillFile } from "../skills/frontmatter.js";
import type { SkillCall } from "../transcripts/skills.js";
import type { Db } from "./connection.js";

export interface PinnedSkill {
  skillId: string | null;
  version: number | null;
  contentHash: string | null;
}

export interface SessionSkill extends PinnedSkill {
  name: string;
  invokedAt: string | null;
}

/**
 * The installed skill a call names, and the lowest stored version whose body matches the loaded
 * text (line endings and outer whitespace evened out, as rename matching does). Never by date.
 */
export function pinSkill(db: Db, name: string, text: string | null): PinnedSkill {
  const colon = name.indexOf(":");
  const namespace = colon < 0 ? "" : name.slice(0, colon);
  const bare = colon < 0 ? name : name.slice(colon + 1);
  const skills = db
    .prepare("select id from skill where namespace = ? and name = ? and removed_at is null")
    .all(namespace, bare) as { id: string }[];
  if (skills.length !== 1) return { skillId: null, version: null, contentHash: null };
  const skillId = (skills[0] as { id: string }).id;
  if (text === null) return { skillId, version: null, contentHash: null };
  const wanted = bodyHash(text);
  const versions = db
    .prepare(
      "select version, body, content_hash from skill_version where skill_id = ? order by version",
    )
    .all(skillId) as { version: number; body: string; content_hash: string }[];
  for (const v of versions) {
    if (bodyHash(parseSkillFile(v.body).body) === wanted) {
      return { skillId, version: v.version, contentHash: v.content_hash };
    }
  }
  return { skillId, version: null, contentHash: null };
}

/**
 * Writes one row per call. Idempotent; a re-capture only fills in a pin still unknown, so a proven
 * pin survives the skill being changed or removed later.
 */
export function recordSessionSkills(db: Db, sessionId: string, calls: SkillCall[]): void {
  const insert = db.prepare(
    `insert into session_skill
       (session_id, tool_use_id, name, skill_id, skill_version, content_hash, invoked_at)
     values (?, ?, ?, ?, ?, ?, ?)
     on conflict (session_id, tool_use_id) do update set
       skill_id = excluded.skill_id, skill_version = excluded.skill_version,
       content_hash = excluded.content_hash
     where session_skill.skill_version is null and excluded.skill_version is not null`,
  );
  for (const call of calls) {
    const pin = pinSkill(db, call.name, call.text);
    insert.run(
      sessionId,
      call.toolUseId,
      call.name,
      pin.skillId,
      pin.version,
      pin.contentHash,
      call.at,
    );
  }
}

/** A session's skills in the order they were used. */
export function sessionSkills(db: Db, sessionId: string): SessionSkill[] {
  const rows = db
    .prepare(
      `select name, skill_id, skill_version, content_hash, invoked_at from session_skill
        where session_id = ? order by invoked_at is null, invoked_at, rowid`,
    )
    .all(sessionId) as {
    name: string;
    skill_id: string | null;
    skill_version: number | null;
    content_hash: string | null;
    invoked_at: string | null;
  }[];
  return rows.map((r) => ({
    name: r.name,
    skillId: r.skill_id,
    version: r.skill_version,
    contentHash: r.content_hash,
    invokedAt: r.invoked_at,
  }));
}
