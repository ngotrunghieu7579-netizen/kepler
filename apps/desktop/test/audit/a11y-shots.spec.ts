// Area 6: before and after screenshots for each ruling (no assertions; the run is the evidence).
// Run on two builds and compare: KEPLER_AUDIT_SHOTS=<dir> pnpm --filter @kepler/desktop exec playwright
//   test -c playwright.audit.config.ts a11y-shots.spec.ts
import { expect, type Page, test } from "@playwright/test";
import { makeSandbox, seed } from "../e2e/seed";
import { KEPLER_JS, launch, type Running } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

async function start(): Promise<Running> {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
  } catch (error) {
    box.remove();
    throw error;
  }
  run = await launch({ box, scale: 1, size: { width: 1180, height: 760 } });
  await expect(run.page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await run.page.waitForTimeout(2_000);
  return run;
}

const attempt = async (what: () => Promise<unknown>) => {
  try {
    await what();
  } catch {
    // an optional shot
  }
};

/** Tab until the keyboard focus is inside `scope`, at most `max` presses. */
async function tabInto(page: Page, scope: string, max = 20) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((s) => !!document.activeElement?.closest(s), scope)) return;
  }
}

for (const forced of [false, true]) {
  const tag = forced ? "forced" : "normal";
  test(`shots: ${tag}`, async () => {
    const r = await start();
    const { page } = r;
    if (forced) await page.emulateMedia({ forcedColors: "active" });
    const dock = page.getByRole("navigation", { name: "Main" });

    // H-20, H-6: the dock with the keyboard on it.
    await page.keyboard.press("Tab");
    await tabInto(page, 'nav[aria-label="Main"]');
    await r.shot(`${tag}-01-dock-focus`);

    // H-1, H-4, H-11, H-21: the Memories sheet, the search field focused, then the read pane.
    await dock.getByRole("button", { name: /^List/ }).click();
    await page.waitForTimeout(800);
    await r.shot(`${tag}-02-memories`);
    await page.keyboard.press("/");
    await page.waitForTimeout(200);
    await r.shot(`${tag}-03-memories-search-focus`);
    await attempt(async () => {
      await page.getByRole("listbox", { name: "Places" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(250);
      await r.shot(`${tag}-04-memories-read-pane-focus`);
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    // H-2: the palette's box.
    await page.keyboard.press("Control+K");
    await page.waitForTimeout(500);
    await r.shot(`${tag}-05-palette`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    // H-8, H-9, H-10: Settings (the index, a checked segmented option, an empty group).
    await dock.getByRole("button", { name: /^Settings/ }).click();
    await page.waitForTimeout(800);
    await r.shot(`${tag}-06-settings-graphics`);
    await attempt(async () => {
      await page.getByRole("button", { name: /Ignored folders/ }).click();
      await page.waitForTimeout(500);
      await r.shot(`${tag}-07-settings-ignored-empty`);
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    // H-10: the new-project tile; H-7: the documents tree with the open document.
    await dock.getByRole("button", { name: /^Projects/ }).click();
    await page.waitForTimeout(800);
    await r.shot(`${tag}-08-projects`);
    await attempt(async () => {
      await page
        .getByRole("button", { name: /Kepler/ })
        .first()
        .click();
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: /Open documents/ }).click();
      await page.waitForTimeout(900);
      await page.locator("[data-selected]").first().waitFor({ timeout: 3_000 });
      await r.shot(`${tag}-09-documents-tree`);
    });

    // H-15: the planet view's list (motion tokens), with a row hovered.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await dock.getByRole("button", { name: /^Space/ }).click();
    await page.waitForTimeout(600);
    await attempt(async () => {
      await page
        .getByRole("button", { name: /^Kepler/ })
        .first()
        .click();
      await page.waitForTimeout(2_500);
      await r.shot(`${tag}-10-planet-view`);
    });
  });
}
