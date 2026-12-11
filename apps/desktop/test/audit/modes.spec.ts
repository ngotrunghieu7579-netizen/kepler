// Matrices C and G: the app without WebGL, with reduced motion, and at Windows' display scales, on
// the ordinary seed. Find-only: screenshots and each screen's overflow list go to <shots>/modes.txt;
// a test fails only on errors in the console, the main process or the host.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeSandbox, seed } from "../e2e/seed";
import { KEPLER_JS, type LaunchOptions, launch, overflow, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

const CASES: { name: string; options: LaunchOptions }[] = [
  { name: "no-webgl", options: { webgl: false } },
  { name: "reduced-motion", options: { reducedMotion: true } },
  { name: "scale-100-820", options: { scale: 1, size: { width: 820, height: 560 } } },
  { name: "scale-150-820", options: { scale: 1.5, size: { width: 820, height: 560 } } },
  { name: "scale-200-820", options: { scale: 2, size: { width: 820, height: 560 } } },
  { name: "scale-200-1180", options: { scale: 2, size: { width: 1180, height: 760 } } },
];

for (const c of CASES) {
  test(`modes: ${c.name}`, async () => {
    const box = makeSandbox();
    try {
      await seed(KEPLER_JS, box.env);
    } catch (error) {
      box.remove();
      throw error;
    }
    run = await launch({ box, ...c.options });
    const r = run;
    const { page } = r;
    const dock = page.getByRole("navigation", { name: "Main" });
    await expect(dock).toBeVisible();
    await page.waitForTimeout(2_500);
    const webgl = await page.evaluate(
      () => document.createElement("canvas").getContext("webgl2") !== null,
    );
    const log: string[] = [`##### ${c.name} (WebGL ${webgl ? "works" : "is off"})`];
    const seen = new Set<string>();
    const note = async (name: string) => {
      await page.waitForTimeout(600);
      await r.shot(`modes-${c.name}-${name}`);
      const view = await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`);
      const out = (await overflow(page)).filter((line) => !seen.has(line));
      for (const line of out) seen.add(line);
      const heading = await page
        .getByRole("heading", { level: 1 })
        .first()
        .innerText({ timeout: 1_000 })
        .catch(() => "(no h1)");
      log.push(
        `=== ${name} (viewport ${view}, h1 "${heading}")\n${out.join("\n") || "(nothing outside the window)"}`,
      );
    };
    await note("1-start");
    for (const label of ["List", "Sessions", "Projects", "Settings"]) {
      await dock.getByRole("button", { name: new RegExp(`^${label}`) }).click();
      await note(`2-${label.toLowerCase()}`);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+K");
    await page.getByRole("dialog", { name: "Search everything" }).getByRole("combobox").fill("cà");
    await note("3-palette");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await note("4-after-esc");
    log.push(`errors:\n${r.errors.join("\n") || "(none)"}`);
    appendFileSync(join(SHOTS, "modes.txt"), `${log.join("\n\n")}\n\n`);
    expect(r.errors).toEqual([]);
  });
}
