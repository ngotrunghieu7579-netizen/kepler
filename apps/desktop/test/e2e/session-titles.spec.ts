import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { choose } from "./native-ui";
import { makeSandbox, seed } from "./seed";

const appDir = resolve(__dirname, "../..");
const id = "01b00000-0000-7000-8000-000000000057";
const title = "Fix scrolling in the project sidebar when navigating long lists with the…";

test("upgrade recovers a clipboard title across session views and restarts", async () => {
  const box = makeSandbox();
  try {
    const backend = resolve(appDir, "../../packages/backend/dist/kepler.js");
    await seed(backend, box.env);
    const text = `# Files mentioned by the user:\n\n## codex-clipboard-00000000-0000-4000-8000-000000000001.png: /tmp/image.png\nImage attachment: true\n\n## My request:\n${title.slice(0, -1)} keyboard`;
    const relative = join("transcripts", `${id}.jsonl`);
    mkdirSync(join(box.dataDir, "transcripts"), { recursive: true });
    writeFileSync(
      join(box.dataDir, relative),
      [
        { type: "session_meta", payload: { id } },
        { type: "response_item", payload: { type: "message", role: "user", content: text } },
      ]
        .map((item) => `${JSON.stringify(item)}\n`)
        .join(""),
    );
    const db = new DatabaseSync(join(box.dataDir, "kepler.db"), { allowExtension: true });
    try {
      // SQLite validates the vector triggers when rebuilding the old session table.
      createRequire(backend)("sqlite-vec").load(db);
      db.exec(
        "drop view session_display; alter table session drop column title_origin; pragma user_version=31",
      );
      const insert =
        db.prepare(`insert into session (id,client,project_id,title,started_at,created_at,updated_at,transcript_path)
    select ?,'codex',id,?,?,?,?,? from project where name='Kepler'`);
      const stamp = new Date().toISOString();
      for (const [key, path] of [
        [id, relative],
        ["missing", null],
      ] as const)
        insert.run(key, text.replace(/\s+/g, " ").slice(0, 80), stamp, stamp, stamp, path);
    } finally {
      db.close();
    }
    for (const restart of [false, true]) {
      const app = await _electron.launch({
        executablePath: createRequire(__filename)("electron") as string,
        args: [appDir],
        env: box.env,
      });
      try {
        const page = await app.firstWindow();
        const nav = page.getByRole("navigation", { name: "Main" });
        await expect(page.getByText(title, { exact: true }).first()).toBeVisible({
          timeout: 45000,
        });
        await expect(page.getByText("Codex in Kepler", { exact: true }).first()).toBeVisible();
        await expect(page.getByText(/# Files mentioned/)).toHaveCount(0);
        if (restart) continue;
        await nav.getByRole("button", { name: /^Kepler/ }).click();
        await page
          .getByRole("tablist", { name: "Project" })
          .getByRole("tab", { name: "Sessions" })
          .click();
        await expect(
          page.getByRole("tabpanel").getByText(title, { exact: true }).first(),
        ).toBeVisible();
        await nav.getByRole("button", { name: /^Sessions\b/ }).click();
        const row = page
          .getByRole("tree", { name: "Sessions" })
          .locator("[data-session]")
          .filter({ hasText: title });
        await expect(row).toContainText(title);
        await row.click();
        await expect(page.getByRole("heading", { name: title })).toBeVisible();
        // Capture what the app would copy without touching the user's system clipboard.
        await page.evaluate(() => {
          navigator.clipboard.writeText = async (value) => {
            document.body.dataset.copied = value;
          };
        });
        await row.click({ button: "right" });
        await choose(app, page, "Copy title");
        await expect(page.locator("body")).toHaveAttribute("data-copied", title);
      } finally {
        await app.close();
      }
    }
  } finally {
    box.remove();
  }
});
