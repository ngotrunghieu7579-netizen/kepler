// Matrix C of the beta QA brief: every main screen at each window size. On each screen nothing may
// reach outside the window (`overflow`), no pane may scroll sideways, no control may lie under
// another one, and a list or reader beside another pane keeps a width it can be read at.
// Run after `pnpm build`:
//   pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts test/audit/sizing.spec.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { choose, closeSettings, MAC, panelPage } from "../e2e/native-ui";
import { call, connect, makeSandbox, seed } from "../e2e/seed";
import { seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, overflow, type Running, SIZES } from "./harness";

const PLAN =
  "# Launch plan\n\nSteps and a table.\n\n| Milestone | State |\n|---|---|\n| Back end | Done |\n";
const SKILLS = ["release-check", "review", "a-very-long-skill-name-that-keeps-going-and-going"];
/** A list or a reader narrower or shorter than this can't be used. */
const MIN = { width: 250, height: 120 };

let run: Running;

// One library and one window for every size. A size that fails starts both again.
test.beforeAll(async () => {
  test.setTimeout(180_000);
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    await seedEdges(box.env);
    const agent = await connect(KEPLER_JS, box.env, "claude-code");
    try {
      await call(agent, "handoff_create", {
        project: "Kepler",
        title: "Finish the importer",
        objective: "Accept files from the old version",
        tasks: [{ text: "Read the old format" }, { text: "Write the converter" }],
      });
    } finally {
      await agent.close();
    }
    const plan = join(box.dataDir, "projects", "kepler", "Plans", "Launch.md");
    mkdirSync(dirname(plan), { recursive: true });
    writeFileSync(plan, PLAN);
    for (const name of SKILLS) {
      const folder = join(box.root, "codex-home", "skills", name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${name} checks the build for every platform we ship\n---\nText.\n`,
      );
    }
    execFileSync(process.execPath, [KEPLER_JS, "skills", "sync"], { env: box.env });
    run = await launch({ box, reducedMotion: true });
  } catch (error) {
    box.remove();
    throw error;
  }
  // A click that can't land fails its step in seconds.
  run.page.setDefaultTimeout(5_000);
  await expect(run.page.getByRole("navigation", { name: "Main" })).toBeVisible();
});

test.afterAll(async () => {
  await run?.close();
  run?.box.remove();
});

/** Panes that scroll sideways, controls under other controls, and lists or readers too small to use. */
async function layout(page: Page): Promise<string[]> {
  return page.evaluate((min) => {
    const out: string[] = [];
    const name = (el: Element) => {
      const cls = typeof el.className === "string" ? el.className.split(" ")[0] : "";
      const label = el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || "";
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""} "${label}"`;
    };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        el.checkVisibility({ visibilityProperty: true }) &&
        // The home screen stays mounted, switched off, under every page.
        !el.closest("[inert], [aria-hidden=true]")
      );
    };
    // What a dialog or the reading panel covers is out of reach on purpose.
    const panel = document.querySelector("[data-reading-panel]:not([data-closing])");
    if (panel && panel.getBoundingClientRect().width > innerWidth - 320 + 1)
      out.push("the reading panel leaves less than 320px of the window");
    const dialogs = [...document.querySelectorAll('[role="dialog"], dialog[open]')].filter(shown);
    const root: ParentNode = dialogs.at(-1) ?? panel ?? document;

    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      // Code and tables scroll inside their own box.
      if (el.closest("pre, table, input, textarea") || el.querySelector(":scope > table")) continue;
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowX) || !shown(el)) continue;
      if (el.scrollWidth > el.clientWidth + 1)
        out.push(`scrolls sideways: ${name(el)} ${el.scrollWidth} > ${el.clientWidth}`);
    }

    const controls = "button, a, input, textarea, select, [role=option], [role=treeitem]";
    for (const el of root.querySelectorAll<HTMLElement>(controls)) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const over = at?.closest(controls);
      if (!over || over === el || over.contains(el) || el.contains(over)) continue;
      // Rows scroll under a header or footer that stays put, and under the bulk actions.
      let sticky = !!over.closest('[aria-label="Bulk actions"]');
      for (let p: Element | null = over; p; p = p.parentElement)
        if (/(sticky|fixed)/.test(getComputedStyle(p).position)) sticky = true;
      // A control scrolled out of its pane is clipped, not covered.
      let clipped = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflowY === "visible") continue;
        const box = p.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        if (mid < box.top || mid > box.bottom) clipped = true;
      }
      if (!sticky && !clipped) out.push(`${name(over)} covers ${name(el)}`);
    }

    // A dialog's list is as tall as what it found.
    if (dialogs.length) return out;
    for (const el of root.querySelectorAll<HTMLElement>(
      '[role="listbox"], [role="tree"], article[aria-label]',
    )) {
      if (!shown(el)) continue;
      const parent = el.parentElement;
      const pane = parent && /(auto|scroll)/.test(getComputedStyle(parent).overflowY) ? parent : el;
      const r = pane.getBoundingClientRect();
      if (/^(Places|Projects|Views)$/.test(el.getAttribute("aria-label") ?? "")) continue;
      if (r.width < min.width || r.height < min.height)
        out.push(
          `too small: ${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}, under ${min.width}x${min.height}`,
        );
    }
    return out;
  }, MIN);
}

for (const size of SIZES) {
  test(`every main screen fits ${size.name}`, async () => {
    const { page } = run;
    const nav = page.getByRole("navigation", { name: "Main" });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const place = (name: RegExp) => nav.getByRole("button", { name }).first().click();
    const tab = (name: string) =>
      page.getByRole("tablist", { name: "Project" }).getByRole("tab", { name }).click();
    const problems: string[] = [];

    const screen = async (name: string, open: () => Promise<unknown>) => {
      const shot = `sizing-${size.name}-${name.replace(/\W+/g, "-")}`;
      try {
        await open();
        await page.waitForTimeout(500);
        await run.shot(shot);
        for (const line of [...(await overflow(page)), ...(await layout(page))])
          problems.push(`${name}: ${line}`);
      } catch (error) {
        problems.push(`${name}: COULD NOT DO THIS STEP: ${String(error).split("\n")[0]}`);
        await run.shot(`${shot}-stuck`).catch(() => {});
      }
    };
    const visible = (what: Locator) => expect(what).toBeVisible({ timeout: 5_000 });

    await run.resize(size.width, size.height);

    await screen("All projects", () => place(/^All projects/));

    await screen("Sessions", async () => {
      await place(/^Sessions/);
      await visible(page.getByRole("tree", { name: "Sessions" }));
    });
    await screen("A session", async () => {
      await page.getByRole("tree", { name: "Sessions" }).press("Enter");
      await visible(button("All sessions"));
    });

    await screen("Skills", async () => {
      await place(/^Skills/);
      await visible(page.getByRole("option", { name: /^review/ }));
    });
    await screen("A skill", async () => {
      await page.getByRole("option", { name: /^a-very-long/ }).click();
      await visible(page.getByRole("article", { name: "Skill" }));
    });

    await screen("Handoffs", async () => {
      await place(/^Handoffs/);
      await visible(page.getByText("Finish the importer").first());
    });
    await screen("A handoff", async () => {
      await page.getByText("Finish the importer").first().click();
      const expand = button("Expand");
      if (await expand.isVisible()) await expand.click();
      await visible(page.getByRole("heading", { name: "Finish the importer" }));
    });

    await screen("Project overview", async () => {
      await place(/^Kepler/);
      await tab("Overview");
    });
    await screen("Knowledge", async () => {
      await tab("Knowledge");
      // The tab opens where the size before left it.
      const back = button("Back to All knowledge");
      if (await back.isVisible()) await back.click();
      await visible(page.getByRole("heading", { name: "All knowledge" }));
    });
    await screen("All memories", async () => {
      await page.getByRole("tabpanel").getByRole("button", { name: "More", exact: true }).click();
      await choose(run.app, page, "All memories");
      await visible(page.getByText("Backups use the SQLite backup API").first());
    });
    await screen("Selected memories", async () => {
      const rows = page.getByRole("tabpanel").getByRole("option");
      const row = (title: string) => rows.filter({ hasText: title }).first();
      // Ctrl held with the keyboard, as a person does; Command on a Mac, where Ctrl-click is a right-click.
      await page.keyboard.down("ControlOrMeta");
      await row("Reduced motion is respected").click();
      await row("Delete forever is app-only").click();
      await page.keyboard.up("ControlOrMeta");
      await visible(page.getByRole("region", { name: "Bulk actions" }));
    });
    await page.keyboard.press("Escape");
    for (const name of ["Sessions", "Handoffs", "Code", "Skills"])
      await screen(`Project ${name}`, () => tab(name));
    await screen("Documents", async () => {
      await tab("Docs");
      await visible(page.getByRole("navigation", { name: "Documents of this project" }));
    });
    await screen("A document", async () => {
      const file = page.getByRole("button", { name: /^Launch/ }).first();
      if (!(await file.isVisible())) await button("Plans").first().click();
      await file.click();
      await visible(page.getByRole("heading", { name: "Launch plan" }));
    });

    await screen("New memory", async () => {
      await page.keyboard.press("Control+N");
      await visible(page.getByPlaceholder("What should Claude remember?"));
    });
    await screen("Search", async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+K");
      const search = await panelPage(run.app, page, "memento-search");
      await search
        .getByRole("dialog", { name: "Search everything" })
        .getByRole("combobox")
        .fill("Allergic");
      await page.waitForTimeout(700);
    });
    await screen("A memory from search", async () => {
      await (await panelPage(run.app, page, "memento-search")).keyboard.press("Enter");
      await visible(page.locator("[data-reading-panel]"));
    });
    const panel = page.locator("[data-reading-panel]");
    await screen("The undo message", async () => {
      await panel.getByRole("checkbox", { name: /Pinned/ }).click();
      const toast = page.getByRole("status", { name: "Undo" });
      await visible(toast);
      const [t, p] = [await toast.boundingBox(), await panel.boundingBox()];
      if (!t || !p) throw new Error("no message or panel to measure");
      if (
        t.x < p.x + p.width &&
        t.x + t.width > p.x &&
        t.y < p.y + p.height &&
        t.y + t.height > p.y
      )
        problems.push("The undo message covers the reading panel");
    });
    await screen("A memory's history", async () => {
      await panel.getByRole("button", { name: "History" }).click();
      await page.waitForTimeout(500);
    });
    await screen("Settings", async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+,");
      const window = await panelPage(run.app, page, "memento-settings");
      await visible(window.getByRole("dialog", { name: "Settings" }));
      if (MAC) await closeSettings(window);
    });
    // The next size starts from a clean window.
    for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");

    expect(problems.join("\n")).toBe("");
  });
}
