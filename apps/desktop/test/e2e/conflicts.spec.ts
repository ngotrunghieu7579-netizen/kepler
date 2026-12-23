import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { makeSandbox, seed } from "./seed";

/**
 * Upkeep is the user's agreement in config.json; the database only mirrors it, at start. No model
 * can be reached: KEPLER_CLAUDE_BIN points at nothing.
 */
function agreeToUpkeep(dataDir: string) {
  const config = join(dataDir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...JSON.parse(readFileSync(config, "utf8")),
      ai: { provider: "claude-code", upkeep: "claude-code" },
    }),
  );
}

test("a delayed review persists in Kepler until the user records a reason", async () => {
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  try {
    await seed(join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js"), box.env);
    agreeToUpkeep(box.dataDir);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [appDir],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      const db = new DatabaseSync(join(box.dataDir, "kepler.db"), { timeout: 5_000 });
      db.exec("pragma busy_timeout = 10000");
      try {
        db.exec(`insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
 select 'sample',min(id),max(id),1,1,'checkout',0.98,0.92,1,'2026-12-15T12:00:00Z'
 from (select id from memory where project_id is null and kind='preference' order by title limit 2)`);
      } finally {
        db.close();
      }
      const alert = page.getByRole("button", { name: "1 to review" });
      await alert.click();
      const dialog = page.getByRole("dialog", { name: "Memories to review" });
      await expect(dialog.getByRole("heading", { name: "Do these disagree?" })).toBeVisible();
      await expect(dialog.getByRole("radio")).toHaveCount(2);
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "possible.png") });
      const keepBoth = dialog.getByRole("button", { name: "Keep both" });
      await expect(keepBoth).toHaveAttribute("aria-disabled", "true");
      await dialog.getByRole("textbox", { name: "Reason" }).fill("Check with the project owner");
      // Another report arrives while the user types: the pair on screen stays.
      const later = new DatabaseSync(join(box.dataDir, "kepler.db"), { timeout: 5_000 });
      later.exec("pragma busy_timeout = 10000");
      try {
        later.exec(`insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
         select 'later',min(id),max(id),1,1,'checkout',0.99,0.96,1,'2026-12-16T12:00:00Z'
         from (select id from memory where project_id is null and kind='preference' order by title desc limit 2)`);
        await expect(dialog.getByText("1 of 2", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveValue(
          "Check with the project owner",
        );
        later.exec("delete from conflict_review where id='later'");
      } finally {
        later.close();
      }
      await dialog.getByRole("button", { name: "More" }).click();
      await dialog.getByRole("button", { name: "Confirm as a conflict" }).click();
      await expect(dialog.getByRole("heading", { name: "Confirmed conflict" })).toBeVisible();
      await dialog.getByRole("textbox", { name: "Reason" }).fill("Different contexts");
      await dialog.getByRole("button", { name: "More" }).click();
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "conflicts.png") });
      await dialog.getByRole("button", { name: "Different contexts" }).click();
      await expect(dialog.getByText("Nothing to review.")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Review memories" })).toBeVisible();
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});

test("an AI suggestion across two projects names both, and Keep newer replaces the older", async () => {
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  try {
    await seed(join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js"), box.env);
    agreeToUpkeep(box.dataDir);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [appDir],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      const db = new DatabaseSync(join(box.dataDir, "kepler.db"), { timeout: 5_000 });
      db.exec("pragma busy_timeout = 10000");
      try {
        const meta = db.prepare("select value from meta where key='conflict_model'");
        await expect.poll(() => meta.get()?.value).toBe("ai");
        const id = (title: string) =>
          db.prepare("select id from memory where title=?").get(title)?.id as string;
        const older = id("Summaries run on the subscription");
        const newer = id("Ha Long Bay overnight");
        const [a, b] = [older, newer].sort() as [string, string];
        db.prepare(
          `insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,newer,point)
           values('cross',?,?,1,1,'ai',1,0.9,1,'2026-12-16T12:00:00Z','replaced',?,'The newer note replaces the older one.')`,
        ).run(a, b, newer);

        const alert = page.getByRole("button", { name: "Review memories" });
        await alert.click();
        const window = await app.browserWindow(page);
        // Windows can drop a resize while the machine is busy, so ask until the page has it. A
        // maximized or snapped window ignores a size, so it is restored first.
        await expect
          .poll(async () => {
            await window.evaluate((w) => {
              w.setFullScreen(false);
              w.unmaximize();
              w.setSize(820, 560);
            });
            return page.evaluate(() => globalThis.innerWidth);
          })
          .toBeLessThan(840);
        const dialog = page.getByRole("dialog", { name: "Memories to review" });
        await expect(dialog.getByText("From two projects · Suggested by AI")).toBeVisible();
        await expect(dialog.getByText("Project: Kepler", { exact: true })).toBeInViewport();
        await expect(dialog.getByText("Project: Hanoi trip", { exact: true })).toBeInViewport();
        await expect(
          dialog.getByText("The other one, in Kepler, is marked as replaced, not deleted."),
        ).toBeInViewport();
        if (process.env.KEPLER_SHOTS)
          await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "cross-project.png") });
        await dialog.getByRole("button", { name: "Keep newer" }).click();
        await expect(dialog.getByText("Nothing to review.")).toBeVisible();
        expect(db.prepare("select from_id,to_id from link where kind='supersedes'").all()).toEqual([
          { from_id: newer, to_id: older },
        ]);
        await page.keyboard.press("Escape");
        await expect(alert).toBeVisible();
      } finally {
        db.close();
      }
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
