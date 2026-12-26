import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import { panelPage } from "./native-ui";
import { call, connect } from "./seed";

export const BASE = "Auth uses sessions";
export const DEPENDENT = "Logout clears the cookie";

/** Through the real kepler mcp: an evolved memory, and one that depends on it with every kind of reference. */
export async function seedEnhanced(keplerJs: string, env: Record<string, string>, root: string) {
  // No test reaches GitHub: the panel's PR refresh sees the policy "off".
  writeFileSync(
    join(env.KEPLER_DATA_DIR as string, "handoff-access.json"),
    JSON.stringify({ github: false, hours: 24, connections: [], restricted: false }),
  );
  const png = join(root, "bug.png");
  // A 1x1 transparent PNG.
  writeFileSync(
    png,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const code = await connect(keplerJs, env, "claude-code");
  try {
    const base = (
      (await call(code, "memory_save", { title: BASE, body: "Cookie sessions, 30 days" })) as {
        memory: { id: string };
      }
    ).memory.id;
    await call(code, "memory_update", { id: base, body: "Cookie sessions, 14 days" });
    const dependent = (
      (await call(code, "memory_save", {
        title: DEPENDENT,
        body: "Logout deletes the session cookie",
        references: [
          { type: "memory", target: base, kind: "depends_on" },
          { type: "url", target: "https://example.com/auth-notes" },
          { type: "pr", target: "acme/app#36" },
          { type: "commit", target: "abc1234" },
        ],
      })) as { memory: { id: string } }
    ).memory.id;
    // The image as a managed attachment. An unbound test connection has no grant for local
    // files, so the bytes are placed the way the back end stores them, then linked through MCP.
    const attachment = randomUUID();
    mkdirSync(join(env.KEPLER_DATA_DIR as string, "attachments"), { recursive: true });
    copyFileSync(png, join(env.KEPLER_DATA_DIR as string, "attachments", attachment));
    const db = new DatabaseSync(join(env.KEPLER_DATA_DIR as string, "kepler.db"), {
      timeout: 5_000,
    });
    try {
      db.prepare(
        "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'managed', 'bug.png', 'image/png', ?, null, ?, ?)",
      ).run(attachment, statSync(png).size, new Date().toISOString(), attachment);
    } finally {
      db.close();
    }
    await call(code, "memory_link", { from: dependent, to: attachment, kind: "supports" });
    await call(code, "memory_update", {
      id: base,
      body: "Signed tokens",
      change: "evolution",
      reason: "Moved to tokens",
    });
    return { base, dependent };
  } finally {
    await code.close();
  }
}

export const SKILL_SESSION = "e2e-skill-session";

/**
 * A Claude Code session that used two skills, and a memory Claude Desktop saved naming it:
 * the session row through the real session-start hook, its skills as the capture records them
 * (probe-skill pinned to version 1, other-skill with no version matching), then "Release
 * checklist" through `kepler mcp` as claude-ai with that session_id (explicit attribution).
 */
export async function seedSessionWithSkill(
  keplerJs: string,
  env: Record<string, string>,
  dataDir: string,
) {
  execFileSync(process.execPath, [keplerJs, "hook", "session-start", "--data-dir", dataDir], {
    env,
    input: JSON.stringify({ session_id: SKILL_SESSION, cwd: dirname(dataDir), source: "startup" }),
  });
  const db = new DatabaseSync(join(dataDir, "kepler.db"), { timeout: 5_000 });
  try {
    const insert = db.prepare(
      `insert into session_skill (session_id, tool_use_id, name, skill_id, skill_version, content_hash, invoked_at)
       values (?, ?, ?, null, ?, null, ?)`,
    );
    insert.run(SKILL_SESSION, "toolu_e2e_1", "probe-skill", 1, "2026-12-16T10:00:00.000Z");
    insert.run(SKILL_SESSION, "toolu_e2e_2", "other-skill", null, "2026-12-16T10:05:00.000Z");
  } finally {
    db.close();
  }
  const desktop = await connect(keplerJs, env, "claude-ai");
  try {
    const saved = (await call(desktop, "memory_save", {
      title: "Release checklist",
      body: "Tag, build, publish the notes",
      session_id: SKILL_SESSION,
    })) as { memory: { id: string } };
    return { memory: saved.memory.id, session: SKILL_SESSION };
  } finally {
    await desktop.close();
  }
}

/** Opens a memory in the reading panel through Ctrl+K. */
export async function openMemory(app: ElectronApplication, page: Page, title: string) {
  // Ctrl+K is heard only once the shell has drawn.
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  // A Mac makes Search's window as it starts, before its own is on screen; a key in that instant is lost.
  const search = await panelPage(app, page, "memento-search");
  await page.keyboard.press("Control+K");
  const palette = search.getByRole("dialog", {
    name: "Search everything",
  });
  await palette.getByRole("combobox").fill(title);
  const hit = palette.getByRole("option", { name: new RegExp(title) });
  await expect(hit).toBeVisible();
  await hit.click();
  const panel = page.locator("aside");
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();
  return panel;
}
