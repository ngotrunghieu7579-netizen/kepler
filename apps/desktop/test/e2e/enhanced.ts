import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page } from "@playwright/test";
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
    const db = new DatabaseSync(join(env.KEPLER_DATA_DIR as string, "kepler.db"));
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

/** Opens a memory in the reading panel through Ctrl+K. */
export async function openMemory(page: Page, title: string) {
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill(title);
  const hit = palette.getByRole("option", { name: new RegExp(title) });
  await expect(hit).toBeVisible();
  await hit.click();
  const panel = page.locator("aside");
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();
  return panel;
}
