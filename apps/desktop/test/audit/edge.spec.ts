// Matrices C and G: the app on edge data (30 projects; long, unbroken, Vietnamese, CJK,
// right-to-left and emoji names and titles; a body at the 20,000-character limit; an archived memory), walked
// at the default and the minimum window size. Find-only: each screen's overflow list and the errors
// go to <shots>/edge.txt with a screenshot per screen; the test fails only on errors.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeSandbox, seed } from "../e2e/seed";
import { CJK_PROJECT, seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, overflow, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

test("edge data at the default and the minimum size", async () => {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    await seedEdges(box.env);
  } catch (error) {
    box.remove();
    throw error;
  }
  run = await launch({ box });
  const r = run;
  const { page } = r;
  const log: string[] = [];
  const seen = new Set<string>();
  const dock = page.getByRole("navigation", { name: "Main" });
  // The List sheet: a title can also be a row of the space's lists under it, so look in the sheet.
  const listSheet = page.getByRole("main", { name: "Memories" });

  const note = async (name: string) => {
    await page.waitForTimeout(700);
    await r.shot(`edge-${name}`);
    // A control reported once (the legend's rows are on every screen) is not repeated.
    const out = (await overflow(page)).filter((line) => !seen.has(line));
    for (const line of out) seen.add(line);
    log.push(`=== ${name}\n${out.length ? out.join("\n") : "(nothing outside the window)"}`);
  };
  const step = async (name: string, action: () => Promise<void>) => {
    try {
      await action();
      await note(name);
    } catch (error) {
      log.push(`=== ${name}\nCOULD NOT DO THIS STEP: ${String(error).split("\n")[0]}`);
      await r.shot(`edge-${name}-stuck`).catch(() => {});
    }
  };

  for (const size of [
    { name: "1180", width: 1180, height: 760 },
    { name: "820", width: 820, height: 560 },
  ]) {
    await r.resize(size.width, size.height);
    const s = (name: string) => `${size.name}-${name}`;
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(2_500);
    await note(s("01-space"));
    await step(s("02-list"), async () => {
      await dock.getByRole("button", { name: /^List/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Memories" })).toBeVisible();
    });
    await step(s("03-unbroken-title-open"), async () => {
      await page.getByText("Supercalifragilistic").first().click();
    });
    await step(s("04-all-memories"), async () => {
      await page.getByText("All memories", { exact: true }).first().click();
    });
    await step(s("05-long-body"), async () => {
      await listSheet.getByText("A very long body").first().click();
    });
    await step(s("06-markdown"), async () => {
      await listSheet.getByText("Markdown that tries things").first().click();
    });
    await step(s("07-rtl"), async () => {
      await listSheet.getByText("مرحبا بالعالم").first().click();
    });
    await step(s("08-sessions"), async () => {
      await page.keyboard.press("Escape");
      await dock.getByRole("button", { name: /^Sessions/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Sessions" })).toBeVisible();
    });
    await step(s("09-projects"), async () => {
      await dock.getByRole("button", { name: /^Projects/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    });
    await step(s("10-project-page-cjk"), async () => {
      await page.getByText(CJK_PROJECT).last().click();
    });
    await step(s("11-palette-cjk"), async () => {
      await page.keyboard.press("Control+K");
      await page
        .getByRole("dialog", { name: "Search everything" })
        .getByRole("combobox")
        .fill("寿司");
      await page.waitForTimeout(900);
    });
    await step(s("12-palette-long"), async () => {
      await page
        .getByRole("dialog", { name: "Search everything" })
        .getByRole("combobox")
        .fill("Supercalifragilistic");
      await page.waitForTimeout(900);
    });
    await step(s("13-settings"), async () => {
      await page.keyboard.press("Escape");
      await dock.getByRole("button", { name: /^Settings/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    });
    await page.keyboard.press("Escape");
  }
  log.push(`errors:\n${r.errors.join("\n") || "(none)"}`);
  writeFileSync(join(SHOTS, "edge.txt"), `${log.join("\n\n")}\n`);
  expect(r.errors).toEqual([]);
});
