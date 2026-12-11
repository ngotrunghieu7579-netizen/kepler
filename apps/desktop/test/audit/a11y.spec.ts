// Area 6: the keyboard walk and the forced-colours pass, in the built app on a sandbox.
// Run: pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts a11y.spec.ts
// KEPLER_AUDIT_SHOTS=<dir> keeps the screenshots (normal and forced colours).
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

/** What has the keyboard focus and whether it shows the app's ring (a 2px outline, on it, on an
 *  ancestor that contains the focus, or on the selected row inside it). */
async function focusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const ring = (node: Element) => {
      const s = getComputedStyle(node);
      return (
        s.outlineStyle !== "none" &&
        Number.parseFloat(s.outlineWidth) >= 2 &&
        !/rgba\(\d+, \d+, \d+, 0\)/.test(s.outlineColor)
      );
    };
    const chain: Element[] = [el];
    for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++)
      if (p.matches(":focus-within")) chain.push(p);
    const inside = el.querySelector('[aria-selected="true"]');
    const ok = chain.some(ring) || (inside ? ring(inside) : false);
    const name =
      el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || el.className;
    return {
      ok,
      role: el.getAttribute("role") ?? el.tagName.toLowerCase(),
      name,
      outline: `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`,
      key: `${el.tagName}|${el.getAttribute("role")}|${name}`,
    };
  });
}

/** Tab through a surface; every stop must show a ring. Returns the stops for the log. */
async function walk(page: Page, label: string, max = 30): Promise<string[]> {
  const stops: string[] = [];
  const bad: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const info = await focusInfo(page);
    if (!info) continue;
    if (seen.has(info.key)) break; // the loop closed
    seen.add(info.key);
    stops.push(`${info.role} "${info.name}" ${info.outline}`);
    if (!info.ok) bad.push(`${info.role} "${info.name}" ${info.outline}`);
  }
  expect(bad, `${label}: stops with no 2px ring`).toEqual([]);
  expect(stops.length, `${label}: the walk reached something`).toBeGreaterThan(0);
  return stops;
}

test("keyboard walk: the dock, each sheet and the palette show a 2px ring on every stop", async () => {
  const r = await start();
  const { page } = r;
  await page
    .locator("body")
    .click({ position: { x: 5, y: 5 } })
    .catch(() => {});
  await walk(page, "home", 25);
  await r.shot("a11y-keyboard-home");

  const dock = page.getByRole("navigation", { name: "Main" });
  for (const label of ["List", "Sessions", "Projects", "Settings"]) {
    await dock.getByRole("button", { name: new RegExp(`^${label}`) }).click();
    await page.waitForTimeout(700);
    await walk(page, label, 30);
    await r.shot(`a11y-keyboard-${label.toLowerCase()}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  }

  // The palette: its one stop is the box. It shows the ring, and keeps it while Tab narrows.
  await page.keyboard.press("Control+K");
  const dialog = page.getByRole("dialog", { name: "Search everything" });
  const box = dialog.getByRole("combobox");
  await expect(box).toBeFocused();
  const info = await focusInfo(page);
  expect(info?.ok, `palette box: ${info?.outline}`).toBe(true);
  await page.keyboard.press("Tab");
  expect((await focusInfo(page))?.ok).toBe(true);
  await r.shot("a11y-keyboard-palette");
});

test("keyboard walk: the memory pane, search field and menus", async () => {
  const r = await start();
  const { page } = r;
  const dock = page.getByRole("navigation", { name: "Main" });
  await dock.getByRole("button", { name: /^List/ }).click();
  await page.waitForTimeout(800);
  const search = page.getByRole("searchbox", { name: "Search memories" });
  await search.focus();
  const outline = await search.evaluate((el) => {
    const wrap = el.closest("label") as HTMLElement;
    const s = getComputedStyle(wrap);
    return `${s.outlineStyle} ${s.outlineWidth}`;
  });
  expect(outline).toBe("solid 2px");
  // The arrow keys move the focus between the panes (as the keyboard does); each shows a ring.
  await page.getByRole("listbox", { name: "Places" }).focus();
  await page.keyboard.press("ArrowRight");
  let info = await focusInfo(page);
  expect(info?.ok, `memory list: ${info?.outline}`).toBe(true);
  await page.keyboard.press("ArrowLeft");
  info = await focusInfo(page);
  expect(info?.name, "the places listbox has the focus").toBe("Places");
  expect(info?.ok, `places: ${info?.outline}`).toBe(true);
  await r.shot("a11y-keyboard-list-panes");
});

test("forced colours: the dock, a sheet, the palette and Settings keep their edges and states", async () => {
  const r = await start();
  const { page } = r;
  await page.emulateMedia({ forcedColors: "active" });
  const dock = page.getByRole("navigation", { name: "Main" });
  const outlineOf = (loc: ReturnType<Page["locator"]>) =>
    loc.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: Number.parseFloat(s.outlineWidth) };
    });

  await r.shot("a11y-forced-home");
  expect((await outlineOf(dock)).style).toBe("solid");

  await dock.getByRole("button", { name: /^List/ }).click();
  await page.waitForTimeout(800);
  await r.shot("a11y-forced-list");
  const current = dock.locator('[aria-current="page"]').first();
  expect(await outlineOf(current)).toEqual({ style: "solid", width: 2 });
  // Selected and focused at once: a double line, so the selection shows through the focus ring.
  await page.keyboard.press("Shift");
  await current.focus();
  expect((await outlineOf(current)).style).toBe("double");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  const row = page.locator('[role="option"][aria-selected="true"]').first();
  await expect(row).toBeVisible();
  expect(await outlineOf(row)).toEqual({ style: "solid", width: 2 });

  await dock.getByRole("button", { name: /^Settings/ }).click();
  await page.waitForTimeout(800);
  await r.shot("a11y-forced-settings");
  const entry = page.locator('[aria-current="page"]').last();
  expect((await outlineOf(entry)).style).toBe("solid");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await expect(palette).toBeVisible();
  await page.waitForTimeout(500);
  await r.shot("a11y-forced-palette");
  expect((await outlineOf(palette)).style).toBe("solid");
  // The palette box still shows its focus ring in forced colours.
  const field = palette.getByRole("combobox").locator("..");
  expect(await outlineOf(field)).toEqual({ style: "solid", width: 2 });
});

test("one h1 in every state: space, planet view, planet view with the panel, palette, a sheet, a sheet over a planet", async () => {
  const r = await start();
  const { page } = r;
  const dock = page.getByRole("navigation", { name: "Main" });
  const log: string[] = [];
  const oneH1 = async (state: string) => {
    await page.waitForTimeout(700);
    const h1 = page.getByRole("heading", { level: 1 });
    const names = await h1.allInnerTexts();
    log.push(`${state}: ${JSON.stringify(names)}`);
    expect(names.length, `${state}: h1s ${JSON.stringify(names)}`).toBe(1);
  };

  await oneH1("space");
  await page.locator('nav[aria-label="Space"] button[aria-label="Hanoi trip"]').click();
  const list = page.getByRole("complementary", { name: "Hanoi trip" });
  await expect(list).toBeVisible();
  await oneH1("planet view");

  await list.getByRole("button").first().click();
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await oneH1("planet view with the reading panel");

  await page.keyboard.press("Control+K");
  await expect(page.getByRole("dialog", { name: "Search everything" })).toBeVisible();
  await oneH1("palette over the panel");
  await page.keyboard.press("Escape");

  await dock.getByRole("button", { name: /^List/ }).click();
  await oneH1("sheet over a planet and the panel");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);

  // The panel on its own: a memory opened from the palette.
  await page.keyboard.press("Control+K");
  await page
    .getByRole("dialog", { name: "Search everything" })
    .getByRole("combobox")
    .fill("peanuts");
  await page.waitForTimeout(800);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await oneH1("the reading panel from a search");

  await dock.getByRole("button", { name: /^Settings/ }).click();
  await oneH1("Settings");
  expect(log.length).toBeGreaterThan(5);
});

for (const webgl of [true, false]) {
  test(`one h1 while first-run setup shows (its title, on each step), and focus on the search after it${webgl ? "" : ", without WebGL"}`, async () => {
    run = await launch({ firstRun: true, webgl, size: { width: 1180, height: 760 } });
    const { page } = run;
    const blocked: string[] = [];
    page.on("console", (m) => {
      if (/aria-hidden/i.test(m.text())) blocked.push(`${m.type()}: ${m.text()}`);
    });
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { level: 1, name: "Connect to Claude" })).toBeVisible({
      timeout: 20_000,
    });
    const log: string[] = [];
    const oneH1 = async (state: string) => {
      await page.waitForTimeout(500);
      const names = await page.getByRole("heading", { level: 1 }).allInnerTexts();
      log.push(`${state}: ${JSON.stringify(names)}`);
      expect(names, `${state}: h1s`).toEqual([state]);
      // Focus is on that heading, never <body>.
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("H1");
      await run?.shot(`a11y-first-run-${webgl ? "" : "flat-"}${log.length}`);
    };
    await oneH1("Connect to Claude");
    // Import shows only with Claude Code on this PC, so it may be left out.
    let prev = "Connect to Claude";
    while (prev !== "You're set up") {
      await dialog
        .getByRole("button", { name: /^(Skip|Next|Not now)$/ })
        .last()
        .click();
      const h1 = dialog.getByRole("heading", { level: 1 });
      await expect(h1).not.toHaveText(prev);
      prev = (await h1.textContent()) ?? "";
      await oneH1(prev);
    }
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Search everything/ })).toBeFocused();
    const after = await page.getByRole("heading", { level: 1 }).allInnerTexts();
    expect(after, "after setup: one h1").toEqual(
      webgl ? ["Kepler, your memory space"] : ["Memories"],
    );
    if (!webgl)
      await expect(page.getByRole("option", { name: /All memories/ }).first()).toHaveAttribute(
        "aria-selected",
        "true",
      );
    expect(run.errors, "console, main and host errors").toEqual([]);
    expect(blocked, "no aria-hidden warning").toEqual([]);
    console.log(log.join("\n"));
  });
}
