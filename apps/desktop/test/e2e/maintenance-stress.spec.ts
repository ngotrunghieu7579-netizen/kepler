import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { panelPage } from "./native-ui";
import { makeSandbox, seed } from "./seed";

test("maintenance across zoom levels, keyboard batch limit, restart and late edits", async () => {
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  const launch = () =>
    _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [appDir],
      env: box.env,
    });
  const file = join(box.dataDir, "kepler.db");
  try {
    await seed(join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js"), box.env);
    const db = new DatabaseSync(file);
    try {
      const save =
        db.prepare(`insert into memory(id,title,body,kind,scope,source,created_at,updated_at)
 values(?,?,?,'fact','general','codex','2026','2026')`);
      for (let i = 0; i < 7; i++)
        save.run(
          `qa-${i}`,
          i === 6 ? `Current version · ${"longfilename".repeat(12)}` : `Previous ${i}`,
          `Version ${i} 🔧\nOld evidence ${"x".repeat(160)}`,
        );
      db.exec(`insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
 select id,1,title,body,kind,scope,0,0,'codex','2026' from memory where id like 'qa-%';
 insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,point,newer)
 select id,id,'qa-6',1,1,'ai',1,1,1,'2026','replaced','An update was recorded','qa-6' from memory where id like 'qa-%' and id!='qa-6';`);
    } finally {
      db.close();
    }
    let app = await launch();
    try {
      const settings = async () => {
        const main = await app.firstWindow();
        await main.getByRole("button", { name: "Settings", exact: true }).first().click();
        const page = await panelPage(app, main, "memento-settings");
        await page.getByRole("button", { name: "AI", exact: true }).click();
        await page.getByRole("button", { name: "Preview", exact: true }).click();
        return page;
      };
      const page = await settings();
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.getByRole("button", { name: "Back up and track" }).click();
      const disclose = page.getByText(/Review related updates together/);
      await disclose.focus();
      await page.keyboard.press("Enter");
      await page.getByText(/6 possible updates/).click();
      const boxes = page.getByRole("checkbox", { name: /Previous/ });
      await expect(boxes).toHaveCount(6);
      for (let i = 0; i < 5; i++) {
        await boxes.nth(i).focus();
        await page.keyboard.press("Space");
        await expect(boxes.nth(i)).toBeChecked();
      }
      await expect(boxes.nth(5)).toBeDisabled();
      await boxes.nth(0).uncheck();
      await expect(boxes.nth(5)).toBeEnabled();
      await boxes.nth(5).check();
      const replace = page.getByRole("button", { name: "Replace selected notes (5)" });
      const win = await app.browserWindow(page);
      for (const [width, height, zoom] of [
        [1260, 820, 1],
        [820, 560, 0.8],
        [820, 560, 1.5],
      ] as const) {
        await win.evaluate(
          (w, [width, height, zoom]) => {
            w.unmaximize();
            w.setSize(width, height);
            w.webContents.setZoomFactor(zoom);
          },
          [width, height, zoom] as [number, number, number],
        );
        await expect
          .poll(() => win.evaluate((w) => w.webContents.getZoomFactor()))
          .toBeCloseTo(zoom);
        await expect
          .poll(() => page.evaluate(() => window.innerWidth))
          .toBeLessThanOrEqual(Math.ceil(width / zoom) + 2);
        await replace.scrollIntoViewIfNeeded();
        await expect(replace).toBeInViewport({ ratio: 0.98 });
        await expect(page.getByRole("button", { name: "AI", exact: true })).toBeInViewport({
          ratio: 0.98,
        });
        const overflow = await replace.evaluate((btn) => {
          const offenders: string[] = [];
          for (let el: Element | null = btn; el; el = el.parentElement) {
            if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0)
              offenders.push(el.tagName);
          }
          return offenders;
        });
        if (process.env.KEPLER_SHOTS) {
          const png = await win.evaluate(async (w) =>
            (await w.webContents.capturePage()).toPNG().toString("base64"),
          );
          writeFileSync(
            join(process.env.KEPLER_SHOTS, `batch-${zoom}.png`),
            Buffer.from(png, "base64"),
          );
        }
        expect.soft(overflow, `wide content at ${zoom}`).toEqual([]);
      }
      await replace.click();
      await expect(page.getByText("5 of 6 tracked pairs addressed")).toBeVisible();
      expect(errors).toEqual([]);
      await app.close();
      app = await launch();
      const next = await settings();
      await expect(next.getByText("5 of 6 tracked pairs addressed")).toBeVisible();
      await next.getByRole("button", { name: /Activity · 5/ }).click();
      await next.getByRole("button", { name: "Undo", exact: true }).first().click();
      await expect(next.getByText("4 of 6 tracked pairs addressed")).toBeVisible();
      await next.getByText(/Review related updates together/).click();
      await next.getByText(/2 possible updates/).click();
      const choice = next.getByRole("checkbox", { name: /Previous/ }).first();
      await choice.check();
      const other = new DatabaseSync(file);
      try {
        other.exec("pragma busy_timeout=10000; update memory set pinned=1 where id='qa-6'");
        await next.getByRole("button", { name: "Replace selected notes (1)" }).click();
        await expect(next.getByText(/evidence or permissions changed/i)).toBeVisible();
        expect(
          other
            .prepare("select count(*) n from link where kind='supersedes' and from_id='qa-6'")
            .get()?.n,
        ).toBe(4);
      } finally {
        other.close();
      }
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
