// What only a Mac has in the built app: glass behind the window, and system menus on every kind of row.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { answer, choose, closeMenu, closeSettings, MAC, menuRows, panelPage } from "./native-ui";
import { makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const SHOTS = process.env.KEPLER_SHOTS;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;
test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("the sidebar lets the desktop through, and the content stays solid", async () => {
  test.skip(!MAC, "macOS only");
  box = makeSandbox();
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  await expect(page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  // The nearest colour behind an element.
  const behind = (selector: string) =>
    page.evaluate((s) => {
      for (let el = document.querySelector(s); el; el = el.parentElement) {
        const color = getComputedStyle(el).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)") return color;
      }
      return null;
    }, selector);
  // One tint, and only one: stacked, they would hide what is behind.
  expect(await behind('nav[aria-label="Main"]')).toMatch(/\/ 0\.25\)$/);
  expect(
    await page.evaluate(
      () =>
        getComputedStyle(document.querySelector('nav[aria-label="Main"]') as Element)
          .backgroundColor,
    ),
  ).toBe("rgba(0, 0, 0, 0)");
  expect(await behind("h1")).toBe("rgb(15, 15, 15)");
  const session = await page.context().newCDPSession(page);
  for (const feature of ["prefers-reduced-transparency", "prefers-contrast"]) {
    const value = feature === "prefers-contrast" ? "more" : "reduce";
    await session.send("Emulation.setEmulatedMedia", { features: [{ name: feature, value }] });
    expect(await behind('nav[aria-label="Main"]'), feature).toBe("rgb(6, 6, 6)");
  }
  // The Swift module loaded and attached: a failure would be written here.
  const log = readFileSync(join(box.dataDir, "logs", "app.log"), "utf8");
  expect(log).toContain("[main] Memento");
  expect(log).not.toContain("[glass]");
});

test("each kind of row opens a Mac menu", async () => {
  test.skip(!MAC, "macOS only");
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const running = app;
  const page = await app.firstWindow();
  const nav = page.getByRole("navigation", { name: "Main" });
  const rows = async () => {
    const list = await menuRows(running, page);
    await closeMenu(running, page);
    return list;
  };

  await test.step("projects", async () => {
    await page.getByRole("button", { name: /^Kepler .*Memories/ }).click({ button: "right" });
    expect(await rows()).toContain("Project settings");
    await nav.getByRole("button", { name: /^Kepler/ }).focus();
    await page.keyboard.press("Shift+F10");
    expect(await menuRows(running, page)).toContain("Add to favorites");
    await choose(running, page, "Add to favorites");
    await expect(nav.getByRole("button", { name: "Favorites", exact: true })).toBeVisible();
  });

  await test.step("sessions: archive from the row", async () => {
    await nav.getByRole("button", { name: /^Sessions\b/ }).click();
    const sessions = page.getByRole("tree", { name: "Sessions" }).locator("[data-session]");
    const before = await sessions.count();
    await sessions.first().click({ button: "right" });
    await choose(running, page, "Archive");
    await expect(sessions).toHaveCount(before - 1);
    await (await panelPage(running, page, "memento-toast"))
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(sessions).toHaveCount(before);
    await page.getByRole("tree", { name: "Sessions" }).focus();
    await page.keyboard.press("Shift+F10");
    expect(await rows()).toContain("Open session");
  });

  await test.step("memories: the row is chosen first", async () => {
    await nav.getByRole("button", { name: /^Kepler/ }).click();
    await nav.getByRole("button", { name: "Go to Knowledge in Kepler" }).click();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await choose(running, page, "All memories");
    const memory = page.getByRole("option").nth(3);
    await memory.click({ button: "right" });
    await expect(memory).toHaveAttribute("aria-selected", "true");
    expect(await rows()).toEqual(["Open", "Edit", "Copy title", "Archive"]);
  });

  await test.step("documents: delete, then empty the recycle folder", async () => {
    await nav.getByRole("button", { name: "Go to Documents in Kepler" }).click();
    await page.getByRole("button", { name: "New document", exact: true }).click();
    await page.getByLabel("Name of the new document").fill("Scratch");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Done" }).click();
    const tree = page.getByRole("navigation", { name: "Documents of this project" });
    await tree.getByRole("button", { name: "Scratch" }).click({ button: "right" });
    await choose(running, page, "Delete");
    const recycle = page.getByRole("region", { name: "Recycle folder" });
    await recycle.getByRole("button", { name: /Recycle folder/ }).click();
    await recycle.getByRole("button", { name: "Empty…" }).click();
    await answer(running, page, "Cancel");
    await expect(recycle.getByText("Scratch.md")).toBeVisible();
    await recycle.getByRole("button", { name: "Empty…" }).click();
    await answer(running, page, "Delete forever");
    await expect(recycle.getByText("Scratch.md")).toHaveCount(0);
  });
});

test("Search, Settings and the notices are placed where the page has room for them", async () => {
  test.skip(!MAC, "macOS only");
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  // Setup has just ended, so the Get started card shows.
  writeFileSync(
    join(box.dataDir, "config.json"),
    JSON.stringify({ firstRunDone: true, onboarding: { setupFinishedAt: "2026-12-01T00:00:00Z" } }),
  );
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const running = app;
  const page = await app.firstWindow();
  const main = await app.browserWindow(page);
  const errors: string[] = [];
  app.on("window", (w) => w.on("pageerror", (e) => errors.push(e.message)));
  const shot = async (target: Page, name: string) => {
    if (!SHOTS) return;
    // The glass isn't in the picture: a grey like it stands in, so what is on it can be judged.
    const grey = name.includes("light") ? "rgb(238,238,238)" : "rgb(52,52,54)";
    await target.screenshot({
      path: join(SHOTS, `mac-${name}.png`),
      style: `html { background: ${grey} !important; }`,
      animations: "disabled",
    });
  };
  /** A panel's window against the main window's page, in points. */
  const place = async (panel: Page) => {
    const own = await running.browserWindow(panel);
    const [at, frame, shown] = await Promise.all([
      own.evaluate((w) => w.getBounds()),
      main.evaluate((w) => w.getContentBounds()),
      own.evaluate((w) => w.isVisible()),
    ]);
    return { ...at, x: at.x - frame.x, y: at.y - frame.y, room: frame, shown };
  };
  const fits = async (panel: Page) => {
    // The window is exactly its content: nothing cut off, no empty glass.
    await expect
      .poll(() =>
        panel.evaluate(() => {
          const box = document.getElementById("panel")?.getBoundingClientRect();
          return Math.max(
            Math.abs((box?.width ?? 0) - innerWidth),
            Math.abs((box?.height ?? 0) - innerHeight),
          );
        }),
      )
      .toBeLessThanOrEqual(1);
  };

  const start = await panelPage(app, page, "memento-start");
  await expect.poll(async () => (await place(start)).shown).toBe(true);
  await fits(start);
  const card = await place(start);
  expect(card.x + card.width).toBeLessThanOrEqual(card.room.width - 16);
  expect(card.y + card.height).toBeLessThanOrEqual(card.room.height - 16);
  await shot(start, "start");

  await page.keyboard.press("Meta+K");
  const search = await panelPage(app, page, "memento-search");
  const field = search.getByRole("combobox");
  await expect(field).toBeVisible();
  await expect.poll(async () => (await place(search)).shown).toBe(true);
  await fits(search);
  const empty = await place(search);
  expect(Math.abs(empty.x + empty.width / 2 - empty.room.width / 2)).toBeLessThanOrEqual(1);
  await field.fill("Reduced motion");
  await expect(search.getByRole("option").first()).toBeVisible();
  await fits(search);
  await shot(search, "search");
  // The card steps aside, as it does under Search on Windows.
  await expect.poll(async () => (await place(start)).shown).toBe(false);
  await search.keyboard.press("Enter");
  await expect.poll(async () => (await place(search)).shown).toBe(false);

  const reader = page.locator("[data-reading-panel]");
  await reader.getByRole("checkbox", { name: /Pinned/ }).click();
  const toast = await panelPage(app, page, "memento-toast");
  await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect.poll(async () => (await place(toast)).shown).toBe(true);
  await fits(toast);
  const message = await place(toast);
  const beside = await reader.boundingBox();
  expect(message.x + message.width).toBeLessThanOrEqual(beside?.x ?? 0);
  await shot(toast, "toast");
  // It is read out from the page the person is in.
  await expect(page.getByRole("status", { name: "Undo" })).toContainText(/pinned/i);

  await page.keyboard.press("Meta+,");
  const settings = await panelPage(app, page, "memento-settings");
  await expect(settings.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  // The workspace is still in use beside it.
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  for (const [name, theme] of [
    ["Appearance", "light"],
    ["Connected agents", "dark"],
  ] as const) {
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await settings.getByLabel("Interface theme").selectOption(theme);
    await expect(settings.locator("html")).toHaveAttribute("data-theme", theme);
    await settings.getByRole("button", { name, exact: true }).click();
    await shot(settings, `settings-${theme}`);
    await shot(page, `main-${theme}`);
  }
  // At the largest size every panel follows, and Search still fits the smallest window.
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  for (let i = 0; i < 5; i++) await settings.keyboard.press("Meta+=");
  await main.evaluate((w) => w.setSize(820, 560));
  await closeSettings(settings);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(560);
  await page.keyboard.press("Meta+K");
  await field.fill("Reduced motion");
  await expect(search.getByRole("option").first()).toBeVisible();
  await fits(search);
  const large = await place(search);
  expect(large.x).toBeGreaterThanOrEqual(0);
  expect(large.x + large.width).toBeLessThanOrEqual(large.room.width);
  await shot(search, "search-150");
  expect(errors).toEqual([]);
});
