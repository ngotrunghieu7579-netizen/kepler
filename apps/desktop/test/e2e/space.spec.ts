// What the galaxy view used to do, on the screens that replaced it (redesign 2026-12-18): projects,
// section edits, the reader, search and live archive in the built desktop app. All data and client
// folders are redirected to the disposable seed sandbox. KEPLER_SHOTS keeps screenshots.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { archiveProject, makeSandbox, type Sandbox, seed } from "./seed";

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

/** The built app on a freshly seeded sandbox, with every renderer error collected. */
async function start(flags: string[] = []) {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({
    executablePath: ELECTRON,
    args: [...flags, APP_DIR],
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
  await expect(page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  return { page, errors, env: box.env };
}

/** The Knowledge tab's controls: its sections, its More menu and the dialog they open. */
function knowledge(page: Page) {
  const panel = page.getByRole("tabpanel", { name: "Knowledge" });
  const outline = page.getByRole("navigation", { name: "Knowledge sections" });
  const picker = page.getByRole("combobox", { name: "Knowledge section" });
  return {
    panel,
    /** A section's row, with the number of memories it lists. */
    async expectSection(name: string, count: number) {
      await expect(
        outline.getByRole("button", { name: new RegExp(`^${name}\\s*${count}$`) }),
      ).toBeVisible();
    },
    async section(name: string) {
      // The toolbar arrives with the page's data; only then is it known which control shows.
      await expect(panel.getByRole("button", { name: "More", exact: true })).toBeVisible();
      if (await outline.isVisible())
        await outline.getByRole("button", { name: new RegExp(`^${name}\\s*\\d*$`) }).click();
      else await picker.selectOption({ label: name });
      await expect(panel.getByRole("heading", { name, exact: true, level: 2 })).toBeVisible();
    },
    async more(name: string) {
      await panel.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    },
    /** The row that opens one of the shown section's memories. */
    async memory(title: string) {
      const all = panel.locator("details", { hasText: /All \d+ memories|The only memory/ });
      if ((await all.getAttribute("open")) === null) await all.locator(":scope > summary").click();
      return all.getByRole("button", { name: title });
    },
  };
}

test("projects, section edits, secondary listings, reader, search and live archive", async () => {
  const { page, errors, env } = await start();
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `space-${name}.png`) });
  };
  const nav = page.getByRole("navigation", { name: "Main" });
  // A project's sidebar row ends in its memory count.
  const shortcut = (name: string) =>
    nav.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
  const projects = page.getByRole("region", { name: "Projects", exact: true });
  const row = (name: string) => projects.getByRole("listitem").filter({ hasText: name });
  for (const name of ["Kepler", "Hanoi trip", "Garden"]) {
    await expect(row(name)).toBeVisible();
    await expect(shortcut(name)).toBeVisible();
  }
  await expect(nav.getByRole("button", { name: "You & General" })).toBeVisible();
  // 12 memories and the summary of its one session.
  await expect(row("Hanoi trip")).toContainText(/Memories\s*13/);
  await expect(row("Hanoi trip")).toContainText(/Sessions\s*1/);
  await shot("overview");

  const tabs = page.getByRole("tablist", { name: "Project" });
  const openKnowledge = async (name: string) => {
    await shortcut(name).click();
    await tabs.getByRole("tab", { name: "Knowledge" }).click();
  };
  await openKnowledge("Kepler");
  const known = knowledge(page);
  const dialog = (name: string) => page.getByRole("dialog", { name });
  const pick = async (name: string, title: string) => {
    await dialog(name)
      .getByRole("checkbox", { name: new RegExp(`^${title}`) })
      .check();
    await dialog(name).getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog(name)).toHaveCount(0);
  };

  // Renderer holds two memories of its own and lists a third from Accessibility.
  await known.expectSection("Renderer", 3);

  // Split a memory off into a new section, then undo the filing.
  await known.more("New section");
  await dialog("New section").getByLabel("Section name").fill("Rendering quality");
  await dialog("New section").getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog("New section")).toHaveCount(0);
  await known.section("Rendering quality");
  await known.more("File memories");
  await pick("File memories", "Quality tiers");
  await known.expectSection("Rendering quality", 1);
  await known.expectSection("Renderer", 2);
  await known.panel.getByRole("button", { name: "Undo", exact: true }).click();
  await known.expectSection("Rendering quality", 0);
  await known.expectSection("Renderer", 3);

  // A renamed section keeps its memories across a reload.
  await known.section("Renderer");
  await known.more("Rename section");
  await dialog("Rename section").getByLabel("Section name").fill("Rendering");
  await dialog("Rename section").getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog("Rename section")).toHaveCount(0);
  await known.expectSection("Rendering", 3);
  await page.reload();
  await openKnowledge("Kepler");
  await known.section("Rendering");
  await expect(await known.memory("Quality tiers")).toBeVisible();

  // A secondary listing (issue #29) opens as the same memory, and can be taken out of this
  // section without leaving its home.
  await (await known.memory("Reduced motion is respected")).click();
  const reader = page.locator("[data-reading-panel]");
  await expect(reader.getByRole("heading", { name: "Reduced motion is respected" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await shot("also");
  await known.more("Remove secondary listing");
  await pick("Remove secondary listing", "Reduced motion is respected");
  await known.expectSection("Rendering", 2);
  await expect(await known.memory("Reduced motion is respected")).toHaveCount(0);
  await known.section("Accessibility");
  await expect(await known.memory("Reduced motion is respected")).toBeVisible();

  // List a memory in a second section without copying it or moving it.
  await known.section("Design");
  await known.more("Also list in section");
  await pick("Also list in section", "Quality tiers");
  await expect(await known.memory("Quality tiers")).toBeVisible();
  await known.section("Rendering");
  await expect(await known.memory("Quality tiers")).toBeVisible();
  await shot("section");

  // The reader, and a link followed from it.
  await (await known.memory("Quality tiers")).click();
  await expect(reader.getByRole("heading", { name: "Quality tiers" })).toBeVisible();
  // Settled: the panel has slid all the way in.
  await expect(reader).toHaveCSS("transform", "none");
  await expect(reader.getByRole("button", { name: "Close", exact: true })).toBeInViewport({
    ratio: 1,
  });
  await shot("panel");
  await reader.getByRole("button", { name: "Bought a new monitor", exact: true }).click();
  await expect(reader.getByRole("heading", { name: "Bought a new monitor" })).toBeVisible();
  await reader.getByRole("button", { name: "Close", exact: true }).click();
  await expect(reader).toHaveCount(0);

  await tabs.getByRole("tab", { name: "Sessions" }).click();
  await expect(
    page.getByRole("tabpanel").getByRole("button", { name: /Settings sheet layout/ }),
  ).toBeVisible();

  // Search reaches another project. Escape closes the reader and leaves the person where they were.
  await shortcut("Hanoi trip").click();
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill("Raised bed size");
  await palette.getByRole("option", { name: /Raised bed size/ }).click();
  await expect(reader.getByRole("heading", { name: "Raised bed size" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hanoi trip" }).first()).toBeVisible();

  // What is about the user, in no project.
  await nav.getByRole("button", { name: "You & General" }).click();
  await known.section("Food");
  await expect(await known.memory("Cà phê sữa đá every morning")).toBeVisible();

  // Archived by an agent while the app is open.
  await nav.getByRole("button", { name: "All projects" }).click();
  await expect(row("Hanoi trip")).toBeVisible();
  await archiveProject(KEPLER_JS, env, "Hanoi trip");
  await expect(row("Hanoi trip")).toHaveCount(0);
  await expect(shortcut("Hanoi trip")).toHaveCount(0);
  await expect(row("Garden")).toBeVisible();
  await app?.close();
  app = undefined;
  expect(errors).toEqual([]);
});

// SP-2 guarded against a graphics failure hiding the person's memories behind a dead 3D view. The
// view is gone, so what holds now is stronger: nothing on screen may depend on 3D graphics at all.
test("without 3D graphics the workspace opens and reads memories", async () => {
  const { page, errors } = await start(["--disable-gpu", "--disable-software-rasterizer"]);
  expect(await page.evaluate(() => !document.createElement("canvas").getContext("webgl2"))).toBe(
    true,
  );
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: /^Garden \d+$/ }).click();
  await page
    .getByRole("tablist", { name: "Project" })
    .getByRole("tab", { name: "Knowledge" })
    .click();
  const known = knowledge(page);
  await known.section("Beds");
  await (await known.memory("Raised bed size")).click();
  await expect(
    page.locator("[data-reading-panel]").getByRole("heading", { name: "Raised bed size" }),
  ).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await app?.close();
  app = undefined;
  expect(errors).toEqual([]);
});
