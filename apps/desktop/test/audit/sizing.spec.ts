// Matrix C of the beta QA brief, for the screens that sit beside the reading panel: at each window
// size, the List (panel closed, panel open, a bulk selection), a session, a project, documents,
// the panel and its History. Nothing may reach outside the window (`overflow`), the List's memory
// list stays at least 300 px wide, the reading panel leaves 320 px of the window, and the undo
// toast never covers the panel. Run after `pnpm build`:
//   pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts test/audit/sizing.spec.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { makeSandbox, seed } from "../e2e/seed";
import { seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, overflow, type Running, SIZES } from "./harness";

const PLAN =
  "# Launch plan\n\nSteps and a table.\n\n| Milestone | State |\n|---|---|\n| Back end | Done |\n";

// A click that can't land fails the step in seconds, not at the test's 10-minute limit.
test.use({ actionTimeout: 8_000 });

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

/** Visible list columns of the List and Sessions sheets (not the Places nav): the scrolling column. */
async function listWidths(page: Page): Promise<{ label: string; width: number; height: number }[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="listbox"]')]
      .filter((el) => el.getAttribute("aria-label") !== "Places")
      .filter((el) => el.getAttribute("aria-label") !== "Projects")
      .map((el) => {
        // The memory list's listbox sits inside its scrolling pane (the column the reader sees,
        // with the header and tools); every other list is its own column.
        const parent = el.parentElement;
        const column =
          parent && /(auto|scroll)/.test(getComputedStyle(parent).overflowY) ? parent : el;
        return { label: el.getAttribute("aria-label") ?? "", rect: column.getBoundingClientRect() };
      })
      .filter((x) => x.rect.width > 0 && x.rect.height > 0)
      .map((x) => ({
        label: x.label,
        width: Math.round(x.rect.width),
        height: Math.round(x.rect.height),
      })),
  );
}

// One window per size: the walk takes minutes, and a hung step costs one size, not all five.
for (const size of SIZES) {
  test(`the List, a session, a project, documents, the panel and History fit ${size.name}`, async () => {
    const box = makeSandbox();
    try {
      await seed(KEPLER_JS, box.env);
      await seedEdges(box.env);
      const file = join(box.dataDir, "projects", "kepler", "Plans", "Launch.md");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, PLAN, "utf8");
    } catch (error) {
      box.remove();
      throw error;
    }
    run = await launch({ box });
    const r = run;
    const { page } = r;
    const dock = page.getByRole("navigation", { name: "Main" });
    await expect(dock).toBeVisible();
    await page.waitForTimeout(2_000);

    const problems: string[] = [];
    const check = async (
      size: string,
      step: string,
      opts: { list?: boolean; panel?: boolean } = {},
    ) => {
      await page.waitForTimeout(600);
      await r.shot(`sizing-${size}-${step.replace(/\W+/g, "-")}`);
      // The space's own labels and the planet list sit under the sheets and are the space's to
      // lay out (area 4): their rows are skipped here.
      const space = /button\._(label|row)_\w+ "/;
      for (const line of await overflow(page))
        if (!space.test(line)) problems.push(`${size} ${step}: ${line}`);
      if (opts.list) {
        const lists = await listWidths(page);
        if (lists.length === 0) problems.push(`${size} ${step}: no memory list to measure`);
        for (const l of lists)
          if (l.width < 300 || l.height < 120)
            problems.push(
              `${size} ${step}: list "${l.label}" is ${l.width}x${l.height}px, under 300x120`,
            );
      }
      const panel = await page.evaluate(() => {
        const el = document.querySelector("[data-reading-panel]:not([data-closing])");
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          vw: innerWidth,
        };
      });
      if (opts.panel) {
        if (!panel) problems.push(`${size} ${step}: the reading panel is not open`);
        else if (panel.right - panel.left > panel.vw - 320 + 1)
          problems.push(
            `${size} ${step}: the panel is ${Math.round(panel.right - panel.left)}px in ${panel.vw}px`,
          );
      }
    };
    const step = async (size: string, name: string, action: () => Promise<void>, opts = {}) => {
      try {
        await action();
        await check(size, name, opts);
      } catch (error) {
        problems.push(`${size} ${name}: COULD NOT DO THIS STEP: ${String(error).split("\n")[0]}`);
        await r.shot(`sizing-${size}-${name.replace(/\W+/g, "-")}-stuck`).catch(() => {});
      }
    };
    // Ctrl held with the keyboard, as a person does (a click's own `modifiers` is not what the list reads).
    const ctrlClick = async (row: Locator) => {
      await page.keyboard.down("Control");
      await row.click();
      await page.keyboard.up("Control");
    };
    const reset = async () => {
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(400);
    };

    {
      await r.resize(size.width, size.height);
      const s = size.name;
      await reset();

      await step(
        s,
        "List",
        async () => {
          await dock.getByRole("button", { name: /^List/ }).click();
          await expect(page.getByRole("heading", { level: 1, name: "Memories" })).toBeVisible();
          await page.getByText("All memories", { exact: true }).first().click();
        },
        { list: true },
      );

      await step(
        s,
        "List with the panel open",
        async () => {
          await page
            .getByRole("option")
            .filter({ hasText: "Markdown that tries things" })
            .first()
            .dblclick();
          await expect(page.locator("[data-reading-panel]")).toBeVisible();
        },
        { list: true, panel: true },
      );

      await step(
        s,
        "the panel's toast",
        async () => {
          // An undoable change: pinning. The toast must not cover the panel.
          await page
            .locator("[data-reading-panel]")
            .getByRole("checkbox", { name: /Pinned/ })
            .click();
          const toast = page.getByRole("status", { name: "Undo" });
          await expect(toast).toBeVisible();
          const clash = await page.evaluate(() => {
            const t = document
              .querySelector('[role="status"][aria-label="Undo"]')
              ?.getBoundingClientRect();
            const p = document.querySelector("[data-reading-panel]")?.getBoundingClientRect();
            if (!t || !p) return "no toast or panel";
            const hit =
              t.left < p.right && t.right > p.left && t.top < p.bottom && t.bottom > p.top;
            return hit ? `toast ${JSON.stringify(t)} covers panel ${JSON.stringify(p)}` : "";
          });
          if (clash) throw new Error(clash);
        },
        { panel: true },
      );

      await step(
        s,
        "History",
        async () => {
          await page
            .locator("[data-reading-panel]")
            .getByRole("button", { name: "History" })
            .click();
          await page.waitForTimeout(500);
        },
        { panel: true },
      );

      await step(
        s,
        "List with a bulk selection and the panel",
        async () => {
          // History stays open: the narrowest the panel gets.
          const rows = page.locator('[role="listbox"]:not([aria-label="Places"]) [role="option"]');
          await ctrlClick(rows.nth(1));
          await ctrlClick(rows.nth(2));
          await expect(page.getByRole("region", { name: "Bulk actions" })).toBeVisible();
        },
        { list: true },
      );

      await reset();
      await step(
        s,
        "List with a bulk selection",
        async () => {
          await dock.getByRole("button", { name: /^List/ }).click();
          await page.getByText("All memories", { exact: true }).first().click();
          const rows = page.locator('[role="listbox"]:not([aria-label="Places"]) [role="option"]');
          await ctrlClick(rows.nth(0));
          await ctrlClick(rows.nth(1));
          await expect(page.getByRole("region", { name: "Bulk actions" })).toBeVisible();
        },
        { list: true },
      );

      await reset();
      await step(
        s,
        "Sessions",
        async () => {
          await dock.getByRole("button", { name: /^Sessions/ }).click();
          await expect(page.getByRole("heading", { level: 1, name: "Sessions" })).toBeVisible();
        },
        { list: true },
      );
      await step(s, "a session", async () => {
        await page.getByRole("option").filter({ hasText: "Settings sheet layout" }).first().click();
        await page.keyboard.press("Enter");
      });

      await reset();
      await step(s, "Projects", async () => {
        await dock.getByRole("button", { name: /^Projects/ }).click();
        await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
      });
      await step(s, "a project", async () => {
        await page
          .getByRole("list", { name: "Projects" })
          .getByRole("button", { name: "Kepler", exact: true })
          .click();
        await expect(page.getByRole("heading", { name: "Documents", level: 3 })).toBeVisible();
      });
      await step(s, "documents", async () => {
        await page.getByRole("button", { name: "Launch plan" }).click();
        await expect(page.getByRole("article", { name: "Plans/Launch.md" })).toBeVisible();
      });
      await step(
        s,
        "documents with the panel",
        async () => {
          await page.keyboard.press("Control+K");
          await page
            .getByRole("dialog", { name: "Search everything" })
            .getByRole("combobox")
            .fill("Allergic");
          await page.waitForTimeout(900);
          await page.keyboard.press("Enter");
          await expect(page.locator("[data-reading-panel]")).toBeVisible();
        },
        { panel: true },
      );
      await reset();
    }

    writeFileSync(join(r.box.root, "sizing-problems.txt"), problems.join("\n"));
    expect(problems.join("\n")).toBe("");
  });
}
