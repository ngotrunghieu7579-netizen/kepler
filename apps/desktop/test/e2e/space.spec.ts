// The planet system in the built app (`pnpm build` first): the seeded projects as planets with
// their names, the hover cards, a planet's view with its list, a row into the reading panel, the
// Esc ladder back out, and an archived project leaving the system. On the same sandbox as the
// smoke test (seed.ts): nothing real is read or written. Set KEPLER_SHOTS=<dir> to keep screenshots.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { archiveProject, makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const SHOTS = process.env.KEPLER_SHOTS;
/** On Linux (the cloud's xvfb, no GPU) the scene draws with software WebGL, so this test runs there too. */
const SOFTWARE_GL =
  process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [];

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("planets, hover cards, the planet view and its list, Esc out, archive", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({
    executablePath: ELECTRON,
    args: [...SOFTWARE_GL, APP_DIR],
    env: box.env,
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.text().includes("frame-ancestors")) return;
    errors.push(`console: ${message.text()} [${message.location().url}]`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  /** Moves the pointer onto a body or moon in the scene itself, once the camera has it in place. */
  const pointAt = async (kind: "planets" | "moons", name: string) => {
    const at = await page.evaluate(
      ([k, n]) => {
        const hook = (
          window as unknown as { __keplerSpace: Record<string, (...a: number[]) => unknown> }
        ).__keplerSpace;
        const all = hook[k]?.() as { x: number; z: number; name?: string; title?: string }[];
        const it = all.find((b) => (b.name ?? b.title) === n);
        return it ? (hook.point?.(it.x, it.z) as { x: number; y: number } | null) : null;
      },
      [kind, name] as const,
    );
    if (!at) throw new Error(`${name} is not on the screen`);
    await page.mouse.move(at.x - 40, at.y + 40);
    await page.mouse.move(at.x, at.y);
  };
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `space-${name}.png`) });
  };

  // The app opens on the space: About me and a name for each project, and no memory titles.
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const memoriesHeading = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(memoriesHeading)).toBeVisible();
  test.skip(await memoriesHeading.isVisible(), "No WebGL here: the app fell back to the List.");
  for (const name of ["About me", "Kepler", "Hanoi trip", "Garden"]) {
    await expect(space.getByRole("button", { name, exact: true })).toBeAttached();
  }
  await expect(space.getByRole("button")).toHaveCount(4);
  // Names are placed once the camera rests after the opening (about 2 s on a large system).
  await page.waitForTimeout(2500);
  await shot("overview");
  const card = page.getByRole("tooltip");
  /** Opens a body's view from its name, the keyboard way: a name can be hidden by another. */
  const open = async (name: string) => {
    await space.getByRole("button", { name, exact: true }).focus();
    await page.keyboard.press("Enter");
  };

  // A name with keyboard focus shows its card: description and counts.
  const hanoi = space.getByRole("button", { name: "Hanoi trip", exact: true });
  await hanoi.focus();
  await expect(card).toContainText("Two weeks in Vietnam");
  await expect(card).toContainText(/Memories\s*12/);
  await expect(card).toContainText(/Session\s*1/);
  await hanoi.blur();
  await expect(card).toHaveCount(0);

  // Pointing at a name shows it too, coming from the space: the canvas's leave must not clear
  // what the name just set. Project angles come from their ids, so two names may overlap and
  // one be hidden: point at a planet name that has its place.
  const shown = space.locator('button:not([data-hidden]):not([aria-label="About me"])').first();
  // A name's text also has its count and what is new today: its accessible name is the name.
  const shownName = (await shown.getAttribute("aria-label")) ?? "";
  const nameAt = await shown.boundingBox();
  if (nameAt) await page.mouse.move(nameAt.x - 30, nameAt.y + nameAt.height / 2);
  await shown.hover();
  await expect(card).toContainText(shownName);
  await expect(card).toContainText("Memories");
  // It sits just above the name, on the screen, not merely in the page.
  // Both read in one go: the planets go round, so the two must come from the same frame.
  const [cardBox, nameBox] = await page.evaluate((label) => {
    const box = (el: Element | null) => {
      const r = el?.getBoundingClientRect();
      return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
    };
    return [
      box(document.querySelector('[role="tooltip"]')),
      box(document.querySelector(`nav[aria-label="Space"] button[aria-label="${label}"]`)),
    ];
  }, shownName);
  // A name moved beside its planet (off another name, as the planets go round) is not centred on it.
  const besideIt = await shown.evaluate((el) => (el as HTMLElement).style.translate !== "-50% 0");
  const view =
    page.viewportSize() ??
    (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  expect(cardBox && nameBox).toBeTruthy();
  if (cardBox && nameBox) {
    // Within a few pixels: the name centres on its box, the card on the body's projected point.
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(nameBox.y + 1);
    if (!besideIt)
      expect(
        Math.abs(cardBox.x + cardBox.width / 2 - (nameBox.x + nameBox.width / 2)),
      ).toBeLessThan(8);
    expect(cardBox.y).toBeGreaterThanOrEqual(0);
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(view.width);
  }
  await shot("hover-planet");
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);

  // The planet itself, in the scene, shows the same card.
  await expect(async () => {
    await pointAt("planets", "Garden");
    await expect(card).toContainText("The vegetable beds", { timeout: 500 });
  }).toPass();
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);

  // A click on the name opens the planet view: its list, by kind, with Sessions last.
  await open("Hanoi trip");
  const list = page.getByRole("complementary", { name: "Hanoi trip" });
  await expect(list).toBeVisible();
  const sections = list.getByRole("heading", { level: 3 });
  await expect(sections.first()).toContainText("Decisions");
  await expect(sections.last()).toContainText("Sessions");
  await expect(list.getByText("Planning the Hanoi food list")).toBeVisible();

  // Pointing at a row shows its moon's card.
  const row = list.getByRole("button", { name: /Ha Long Bay overnight/ });
  await row.hover();
  await expect(card).toContainText("Ha Long Bay overnight");
  await expect(card).toContainText("Decision");
  await expect(row).toHaveAttribute("data-hovered", "");
  await shot("hover-moon");

  // A moon in the scene shows its card and lights its row.
  const sapa = list.getByRole("button", { name: /Hike in Sa Pa/ });
  await expect(async () => {
    await pointAt("moons", "Hike in Sa Pa");
    await expect(card).toContainText("Hike in Sa Pa", { timeout: 500 });
    // A closer moon may stand in front of it for a while: the planet's turn round the sun moves it.
  }).toPass({ timeout: 30_000 });
  await expect(sapa).toHaveAttribute("data-hovered", "");

  // The row opens the reading panel in the list's place; Esc back to the list, Esc to the system.
  await row.click();
  await expect(page.getByRole("heading", { name: "Ha Long Bay overnight" })).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back to the list" })).toBeVisible();
  await shot("panel");
  await page.keyboard.press("Escape");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  // No card is left over the system from the row that was pointed at.
  await expect(card).toHaveCount(0);

  // In a planet view, a memory of another project (from Ctrl+K) moves the view to its planet,
  // so going back lands on that planet's list.
  await open("Hanoi trip");
  await expect(list).toBeVisible();
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill("Raised bed size");
  const hit = palette.getByRole("option", { name: /Raised bed size/ });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole("heading", { name: "Raised bed size" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Garden" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Garden" })).toHaveCount(0);

  // The sun is About me, with the same view.
  await open("About me");
  const aboutMe = page.getByRole("complementary", { name: "About me" });
  await expect(aboutMe.getByText("Cà phê sữa đá every morning")).toBeVisible();
  await expect(aboutMe.getByRole("heading", { level: 3 }).first()).toContainText("Pinned");
  await page.keyboard.press("Escape");
  await expect(aboutMe).toHaveCount(0);
  await expect(card).toHaveCount(0);

  // Claude archives a project: its planet leaves, live.
  await archiveProject(KEPLER_JS, box.env, "Hanoi trip");
  await expect(space.getByRole("button", { name: "Hanoi trip", exact: true })).toHaveCount(0);
  await expect(space.getByRole("button")).toHaveCount(3);

  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});
