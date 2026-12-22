// Home in the built app: the question it asks, archiving with Undo, and its layout at every size.
// KEPLER_SHOTS=<folder> also keeps screenshots.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, type Page, test } from "@playwright/test";
import { call, connect, makeSandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const SHOTS = process.env.KEPLER_SHOTS;
const DAY = 86_400_000;

test("Home answers a question, archives with Undo and fits every size", async () => {
  test.setTimeout(120_000);
  const box = makeSandbox();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  let db: DatabaseSync | undefined;
  try {
    await seed(KEPLER_JS, box.env);
    const client = await connect(KEPLER_JS, box.env, "codex");
    try {
      await call(client, "handoff_create", {
        project: "Hanoi trip",
        title: "Book the night train",
        objective: "Book two beds to Lào Cai.",
        tasks: [{ text: "Check cabin prices for March 8" }, { text: "Book the cabin" }],
      });
      await call(client, "handoff_create", {
        project: "Kepler",
        title: "Finish the installer signing",
        objective: "Ship a signed installer.",
        tasks: [
          { text: "Buy the certificate", done: true },
          { text: "Test the update from the first beta" },
          { text: "Sign the release build" },
        ],
      });
    } finally {
      await client.close();
    }
    db = new DatabaseSync(join(box.dataDir, "kepler.db"));
    db.exec("pragma busy_timeout = 10000");
    // A month of use, at fixed times of day: three notes today, the rest on the days before.
    const rows = db
      .prepare("select id from memory where kind!='session_summary' order by title")
      .all() as { id: string }[];
    const per = [3, 5, 0, 6, 2, 1, 4, 0, 3, 2, 5, 1, 0, 4, 2, 3, 1, 2, 0, 3, 1, 1, 1];
    const noon = new Date().setHours(0, 5, 0, 0);
    let day = 0;
    let used = 0;
    for (const [i, { id }] of rows.entries()) {
      while (used >= (per[day] ?? 9)) {
        day++;
        used = 0;
      }
      const at = new Date(noon - day * DAY + (day ? (8 + used * 2) * 3_600_000 : used * 1000));
      db.prepare("update memory set created_at=? where id=?").run(at.toISOString(), id);
      used++;
      if (i % 3 === 0) db.prepare("update memory set source='codex' where id=?").run(id);
    }
    const id = (title: string) =>
      db?.prepare("select id from memory where title=?").get(title)?.id as string;
    const summaries = id("Summaries run on the subscription");
    const [a, b] = [summaries, id("pnpm 12 and Node 24")].sort() as [string, string];
    db.prepare(
      `insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,point)
       values('ask',?,?,1,1,'checkout',1,0.9,1,'2026-12-16T12:00:00Z','How do summaries run?')`,
    ).run(a, b);
    const active = (memory: string) =>
      db?.prepare("select archived from memory where id=?").get(memory)?.archived === 0;

    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const window = await app.browserWindow(page);
      const size = (width: number, height: number) =>
        expect
          .poll(async () => {
            await window.evaluate(
              (w, [x, y]) => {
                w.setFullScreen(false);
                w.unmaximize();
                w.setSize(x as number, y as number);
              },
              [width, height],
            );
            return page.evaluate(() => globalThis.innerWidth);
          })
          .toBeLessThan(width + 20);
      const shot = async (name: string) => {
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
      };
      const home = page.getByRole("main", { name: "Home" });
      await size(1440, 1080);
      await expect(home.getByText(/^Memento learned three things today/)).toBeVisible();
      await expect(home.getByRole("img", { name: /^50 memories saved/ })).toBeVisible();
      await expect(home.getByText("Next: Test the update from the first beta")).toBeVisible();
      await expect(home.getByRole("heading", { name: "Where things stand" })).toBeVisible();
      await expect(home.getByRole("heading", { name: "How do summaries run?" })).toBeVisible();
      await shot("dark");

      // A note named in the opening lines works from the keyboard, with a ring to see.
      const named = home
        .getByText(/^Memento learned/)
        .getByRole("button")
        .first();
      await page.keyboard.press("Tab");
      await named.focus();
      expect(await named.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
      await shot("focus");
      await page.keyboard.press("Enter");
      await expect(home.getByText(/Saved by/)).toBeVisible();
      await home.getByRole("button", { expanded: true }).click();

      // The question: the other note is archived, and Undo brings it back.
      await home.getByRole("button", { name: /^Summaries run on the subscription/ }).click();
      await expect(home.getByRole("heading", { name: /^Agents will use/ })).toBeFocused();
      const other = a === summaries ? b : a;
      expect(active(other)).toBe(false);
      expect(active(summaries)).toBe(true);
      await shot("answered");
      await home.getByRole("button", { name: "Undo" }).click();
      await expect(home.getByRole("heading", { name: "How do summaries run?" })).toBeVisible();
      expect(active(other)).toBe(true);
      expect(db.prepare("select state from conflict_review where id='ask'").get()?.state).toBe(
        "possible",
      );

      // A note: open, correct, archive and undo, all in its row.
      const list = home.getByRole("region", { name: "Learned recently" });
      const pen = list.getByRole("button", { name: /^Correct / }).first();
      const title = ((await pen.getAttribute("aria-label")) ?? "").replace("Correct ", "");
      await list.getByRole("button", { name: title }).first().click();
      await expect(list.getByText(/Saved by/)).toBeVisible();
      await page.waitForTimeout(300);
      await shot("note-open");
      await list.getByRole("button", { name: "Correct", exact: true }).click();
      await list.getByRole("textbox").fill("Corrected on Home.");
      await list.getByRole("button", { name: "Save" }).click();
      await expect(list.getByText("Corrected on Home.")).toBeVisible();
      await list.getByRole("button", { name: "Archive" }).click();
      await expect(list.getByText("Archived")).toBeVisible();
      await expect(list.getByRole("button", { name: "Undo" })).toBeFocused();
      expect(active(id(title))).toBe(false);
      await list.getByRole("button", { name: "Undo" }).click();
      await expect(list.getByText("Archived")).toHaveCount(0);
      expect(active(id(title))).toBe(true);

      await page
        .getByRole("button", { name: "Dismiss" })
        .first()
        .click({ timeout: 2000 })
        .catch(() => {});

      // Nothing runs past the side at any width, zoom or theme.
      const fits = async (name: string) => {
        await page.mouse.move(5, 400);
        await page.waitForTimeout(250);
        const over = await home.evaluate((el) => {
          const side = el.getBoundingClientRect().right;
          return [...el.querySelectorAll("*")]
            .filter((x) => x.getBoundingClientRect().right > side + 1)
            .map((x) => x.outerHTML.slice(0, 80));
        });
        expect(over, name).toEqual([]);
        await shot(name);
      };
      await size(820, 560);
      await fits("small");
      const zoom = (factor: number) =>
        window.evaluate((w, f) => w.webContents.setZoomFactor(f), factor);
      await zoom(1.5);
      await fits("small-150");
      await size(1440, 1000);
      await fits("wide-150");
      await zoom(0.8);
      await fits("wide-80");
      await zoom(1);
      await size(1100, 900);
      await fits("medium");
      await size(1440, 1080);
      await light(page);
      await fits("light");
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  } finally {
    db?.close();
    box.remove();
  }
});

test("the Get started card never hides the end of Home", async () => {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    writeFileSync(
      join(box.dataDir, "config.json"),
      JSON.stringify({
        firstRunDone: true,
        onboarding: { setupFinishedAt: new Date().toISOString(), tourDone: true },
      }),
    );
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const card = page.getByRole("region", { name: "Get started" });
      await expect(card).toBeVisible();
      const last = page
        .getByRole("main", { name: "Home" })
        .getByRole("button", { name: /^Open / })
        .last();
      const clears = () =>
        expect
          .poll(async () => {
            await last.evaluate((el) => {
              let box = el.parentElement;
              while (box && getComputedStyle(box).overflowY !== "auto") box = box.parentElement;
              if (box) box.scrollTop = box.scrollHeight;
            });
            const [a, b] = [await last.boundingBox(), await card.boundingBox()];
            return !!a && !!b && a.y + a.height <= b.y;
          })
          .toBe(true);
      await clears();
      const window = await app.browserWindow(page);
      await expect
        .poll(async () => {
          await window.evaluate((w) => {
            w.unmaximize();
            w.setSize(820, 560);
          });
          return page.evaluate(() => globalThis.innerWidth);
        })
        .toBeLessThan(840);
      await clears();
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "get-started-small.png") });
      await card.getByRole("button", { expanded: true }).click();
      await clears();
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});

async function light(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByLabel("Interface theme").selectOption("light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
}
