// The window itself must never scroll: the top bar, the sheets and the dock are laid out to the
// window, so a scrolled document pushes them out of reach. Anything that reaches past the window
// (a long legend, a hover card at the edge) could do it through focus, which scrolls its target
// into view even where `overflow: hidden` hides the scrollbar.
import { expect, test } from "@playwright/test";
import { makeSandbox, seed } from "../e2e/seed";
import { seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, type Running } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

test("focusing something past the window's edge never scrolls the window", async () => {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    await seedEdges(box.env);
  } catch (error) {
    box.remove();
    throw error;
  }
  run = await launch({ box, size: { width: 820, height: 560 } });
  const { page } = run;
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.waitForTimeout(2_500);

  const scrolled = () =>
    page.evaluate(() => {
      const root = document.getElementById("root");
      return {
        window: Math.round(window.scrollY),
        html: Math.round(document.documentElement.scrollTop),
        body: Math.round(document.body.scrollTop),
        root: Math.round(root?.scrollTop ?? 0),
      };
    });
  const still = { window: 0, html: 0, body: 0, root: 0 };
  expect(await scrolled()).toEqual(still);

  // The furthest-down control in the document, wherever it is, takes focus as Tab would give it.
  const focused = await page.evaluate(() => {
    let lowest: HTMLElement | undefined;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const el of document.querySelectorAll<HTMLElement>("button, a, input, [tabindex]")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom > bottom) {
        bottom = r.bottom;
        lowest = el;
      }
    }
    lowest?.focus();
    return `${lowest?.textContent?.trim().slice(0, 40)} (bottom at ${Math.round(bottom)} of ${window.innerHeight})`;
  });
  await page.waitForTimeout(300);
  expect(await scrolled(), `after focusing: ${focused}`).toEqual(still);

  // And scrolling by hand (a wheel over the void, a scrollIntoView from any code) has nowhere to go.
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(100);
  expect(await scrolled()).toEqual(still);
});
