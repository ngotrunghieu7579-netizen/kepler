// The live galaxy in the built desktop app. All data and client folders are
// redirected to the disposable seed sandbox. KEPLER_SHOTS keeps screenshots.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { archiveProject, call, connect, makeSandbox, type Sandbox, seed } from "./seed";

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

test("galaxy rotation, project focus, topic edits, reader, search and live archive", async () => {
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

  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const list = page.getByRole("complementary", { name: "Organize topics" });
  const project = (name: string) => space.getByRole("button", { name, exact: true });
  const entry = (name: string) => list.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `space-${name}.png`) });
  };
  const memoriesHeading = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(memoriesHeading)).toBeVisible();
  test.skip(await memoriesHeading.isVisible(), "No WebGL here: the app fell back to the List.");
  for (const name of ["About me", "Kepler", "Hanoi trip", "Garden"])
    await expect(project(name)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Galaxy" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Pause motion|Zoom in|Zoom out/ })).toHaveCount(0);
  const card = page.getByRole("tooltip");
  await project("Hanoi trip").focus();
  await expect(card).toContainText("Two weeks in Vietnam");
  await expect(card).toContainText(/Memories\s*12/);
  await expect(card).toContainText(/Sessions\s*1/);
  await project("Hanoi trip").blur();
  await expect(card).toHaveCount(0);
  await shot("overview");

  // Test actual pointer capture and projected positions. Rotation changes
  // a star's position without translating the personal cloud or zooming.
  const centre = await project("About me").boundingBox();
  const before = await project("Kepler").boundingBox();
  if (!centre || !before) throw new Error("Missing galaxy anchors");
  await page.mouse.move(340, 205);
  await page.mouse.down();
  await page.mouse.move(570, 257, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs(((await project("Kepler").boundingBox())?.x ?? before.x) - before.x))
    .toBeGreaterThan(10);
  const after = await project("About me").boundingBox();
  expect(after?.x).toBeCloseTo(centre.x, 0);
  expect(after?.y).toBeCloseTo(centre.y, 0);
  expect(after?.width).toBeCloseTo(centre.width, 0);
  const open = async (name: string) => {
    await page
      .getByRole("navigation", { name: "Galaxy" })
      .getByRole("button", { name: new RegExp("^" + name) })
      .click();
    await expect(page.getByRole("button", { name: "Organize topics" })).toBeVisible();
    await shot("system");
    await page.getByRole("button", { name: "Organize topics" }).click();
    await expect(list.getByRole("heading", { name, exact: true })).toBeVisible();
  };
  await open("Kepler");
  await entry("All memories").click();
  await expect(list.getByRole("heading", { name: /Decisions/ })).toBeVisible();
  await entry("Topics").click();
  await list.getByRole("button", { name: /^Sessions/, expanded: false }).click();
  await expect(entry("Settings sheet layout")).toBeVisible();
  await entry("Renderer 2").click();
  await expect(entry("Quality tiers")).toBeVisible();
  await expect(list.getByText("Linked memories")).toBeVisible();
  await list.getByRole("button", { name: /Quality tiers ↔/ }).click();
  await expect(page.getByRole("complementary", { name: "Memory", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await list.getByRole("checkbox", { name: "Select Quality tiers" }).check();
  await entry("Split off").click();
  await list.getByRole("textbox", { name: "Topic name" }).fill("Rendering quality");
  await entry("Create").click();
  await expect(list.getByText("Rendering quality", { exact: true })).toBeVisible();
  await entry("← All topics").click();
  await expect(entry("Rendering quality 1")).toBeVisible();
  await expect(entry("Renderer 1")).toBeVisible();
  await entry("Undo").click();
  await expect(entry("Rendering quality 1")).toHaveCount(0);
  await entry("Renderer 2").click();
  await entry("Rename").click();
  await list.getByRole("textbox", { name: "Topic name" }).fill("Rendering");
  await entry("Save").click();
  await expect(list.getByText("Rendering", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Organize topics" }).click();
  await entry("Rendering 2").click();
  await expect(entry("Quality tiers")).toBeVisible();
  // A secondary topic (issue #29): the memory is listed here too, opens as the same memory, and
  // can be taken out of this topic without leaving its home.
  const removeReduced = list.getByRole("button", {
    name: "Remove Reduced motion is respected from Rendering",
  });
  await expect(removeReduced).toBeVisible();
  await shot("also");
  // Its name also says its home topic ("Home: Accessibility").
  await list.getByRole("button", { name: /^Reduced motion is respected/ }).click();
  await expect(page.getByRole("heading", { name: "Reduced motion is respected" })).toBeVisible();
  await page.keyboard.press("Escape");
  await removeReduced.click();
  await expect(removeReduced).toHaveCount(0);
  await list.getByRole("checkbox", { name: "Select Quality tiers" }).check();
  await entry("Also list in…").click();
  await list.locator("select").selectOption({ label: "Design" });
  await entry("List").click();
  await expect(
    list.getByRole("button", { name: "Remove Quality tiers from Design" }),
  ).toBeVisible();
  await entry("← All topics").click();
  await entry("Rendering 2").click();
  await expect(entry("Quality tiers")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await project("Rendering").press("Enter");
  const interior = page.getByRole("navigation", { name: "Topic memories" });
  await expect(interior).toBeVisible();
  await shot("topic");
  await interior.getByRole("button", { name: /Quality tiers/ }).click();
  await expect(memoriesHeading).toBeVisible();
  await expect(page.getByRole("heading", { name: "Quality tiers" })).toBeVisible();
  await expect(
    page.getByRole("option", { selected: true }).filter({ hasText: "Quality tiers" }),
  ).toBeVisible();
  await shot("reader");
  await page.keyboard.press("Escape");
  await expect(interior).toBeVisible();
  await page.reload();
  await expect(interior).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(project("Rendering")).toBeVisible();
  await page.keyboard.press("Escape");
  await open("Hanoi trip");
  await expect(list.locator('header svg[data-star="ivory"]')).toBeVisible();
  const links = list.getByRole("button", { name: /^Linked memories/ });
  await expect(links).toHaveAttribute("aria-expanded", "false");
  await links.click();
  await expect(list.getByRole("button", { name: /↔/ }).first()).toBeVisible();
  await links.click();
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill("Raised bed size");
  await palette.getByRole("option", { name: /Raised bed size/ }).click();
  await expect(page.getByRole("heading", { name: "Raised bed size" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list.getByRole("heading", { name: "Hanoi trip" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await open("About me");
  await list.getByRole("button", { name: /^Food / }).click();
  await expect(entry("Cà phê sữa đá every morning")).toBeVisible();
  await entry("Close project").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await archiveProject(KEPLER_JS, box.env, "Hanoi trip");
  await expect(space.locator(".point.star")).toHaveCount(3);
  await expect(project("Hanoi trip")).toHaveCount(0);
  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});

// SP-2: a WebGL context lost after a good start (sleep, a driver reset) shows the List with one
// line and a way back; the context coming back, or that way back, builds the space again.
test("a lost WebGL context shows the List, and the space comes back", async () => {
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
    errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const memoriesHeading = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(memoriesHeading)).toBeVisible();
  test.skip(await memoriesHeading.isVisible(), "No WebGL here: the app fell back to the List.");
  await page.waitForTimeout(1000);
  const note = page.getByText("The 3D view stopped. Your memories are safe.");
  /** Loses the current canvas's context; keeps its extension to restore it. */
  const lose = () =>
    page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      const gl = canvas?.getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_lose_context");
      if (!ext) throw new Error("no WEBGL_lose_context");
      (window as unknown as { __lose: unknown }).__lose = ext;
      ext.loseContext();
    });

  // Lost: the List, the line, and nothing of the scene over it.
  await lose();
  await expect(memoriesHeading).toBeVisible();
  await expect(note).toBeVisible();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "space-context-lost.png") });

  // The context comes back: the space is built again under the List, which stays open.
  await page.evaluate(() =>
    (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext(),
  );
  await expect(note).toHaveCount(0);
  await expect(memoriesHeading).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(space).toBeVisible();
  await expect(space.getByRole("button", { name: "Garden", exact: true })).toBeAttached();

  // Lost again, and the person asks for the space back.
  await page.waitForTimeout(500);
  await lose();
  await expect(note).toBeVisible();
  await page.getByRole("button", { name: "Show the space again" }).click();
  await expect(note).toHaveCount(0);
  await expect(memoriesHeading).toHaveCount(0);
  await expect(space).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(1);
  await page.waitForTimeout(1000);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "space-context-back.png") });

  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});

test("twenty reduced-motion round trips reuse one canvas and a restart restores the topic", async () => {
  box = makeSandbox();
  const { env } = box;
  await seed(KEPLER_JS, env);
  const launch = async () => {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [...SOFTWARE_GL, APP_DIR],
      env,
    });
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    return page;
  };
  const page = await launch();
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const fallback = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(fallback)).toBeVisible();
  test.skip(await fallback.isVisible(), "WebGL unavailable");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const original = await page.locator("canvas").elementHandle();
  const enter = async () => {
    await space.getByRole("button", { name: "Kepler", exact: true }).press("Enter");
    await page
      .getByRole("combobox", { name: "Enter topic or open loose memory" })
      .selectOption({ label: "Renderer (2)" });
    await expect(page.getByRole("navigation", { name: "Topic memories" })).toBeVisible();
  };
  for (let i = 0; i < 20; i++) {
    await enter();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Organize topics" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("navigation", { name: "Galaxy" })).toBeVisible();
  }
  expect(await original?.evaluate((canvas) => canvas === document.querySelector("canvas"))).toBe(
    true,
  );
  await expect(page.locator("canvas")).toHaveCount(1);
  await enter();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem("kepler.route.v1") ?? "null")?.topic),
    )
    .toBeTruthy();
  await app?.close();
  const restored = await launch();
  await expect(restored.getByRole("heading", { name: "Renderer", exact: true })).toBeVisible();
  await expect(restored.getByRole("navigation", { name: "Topic memories" })).toBeVisible();
  await restored.evaluate(() => localStorage.setItem("kepler.route.v1", "invalid"));
  await restored.reload();
  await expect(restored.getByRole("navigation", { name: "Galaxy" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("linked systems expose membership, inspection and exact memory targets without a panel", async () => {
  box = makeSandbox();
  const code = await connect(KEPLER_JS, box.env, "claude-code");
  const titles = ["Rendering", "Camera", "Navigation", "Research", "Ideas"];
  const ids: string[] = [];
  try {
    for (const name of titles) {
      const result = (await call(code, "memory_save", {
        title: name === "Rendering" ? "Surface materials" : name + " decisions",
        body: "Notes on " + name,
        kind: "note",
      })) as { memory: { id: string } };
      ids.push(result.memory.id);
      await call(code, "topic_edit", { action: "new", name, ids: [result.memory.id] });
    }
    for (const [a, b] of [
      [0, 1],
      [1, 2],
    ] as const)
      await call(code, "memory_link", { from: ids[a], to: ids[b], kind: "related" });
  } finally {
    await code.close();
  }
  app = await _electron.launch({
    executablePath: ELECTRON,
    args: [...SOFTWARE_GL, APP_DIR],
    env: box.env,
  });
  const page = await app.firstWindow();
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const fallback = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(fallback)).toBeVisible();
  test.skip(await fallback.isVisible(), "WebGL unavailable");
  await space.getByRole("button", { name: "About me", exact: true }).press("Enter");
  const camera = space.getByRole("button", { name: "Camera", exact: true });
  await expect(camera).toBeVisible();
  await expect(space.locator(".topic .title:visible")).toHaveCount(5);
  const capture = async (name: string) => {
    if (SHOTS) {
      await page.screenshot({
        path: join(SHOTS, "system-" + name + ".png"),
        animations: "disabled",
      });
    }
  };
  await page.mouse.move(2, 2);
  await page.getByRole("button", { name: "Reset view" }).click();
  await page.mouse.move(2, 2);
  await page.getByRole("heading", { name: "About me", exact: true }).focus();
  // Check real orbital motion after the entrance camera has settled.
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("kepler.view.v1.system")))
    .toContain("personal");
  const centers = () =>
    space.locator(".topic").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
  const moving = await centers();
  await expect
    .poll(async () => (await centers()).some((x, i) => Math.abs(x - moving[i]!) > 2))
    .toBe(true);
  await page.keyboard.press("Space");
  await expect(space.locator(".topic .title:visible")).toHaveCount(5);
  await capture("overview");
  await camera.focus();
  await expect(page.getByRole("tooltip")).toContainText("1 link to Rendering");
  await expect(page.getByRole("tooltip")).toContainText("1 link to Navigation");
  const restWidth = (await camera.boundingBox())!.width;
  await page.keyboard.press("f");
  await expect(page.locator(".field[data-inspecting]")).toHaveCount(1);
  await expect
    .poll(async () => (await camera.boundingBox())!.width)
    .toBeGreaterThan(restWidth * 1.35);
  await expect(page.locator(".field[data-travel]")).toHaveCount(0);
  await capture("inspect");
  // A far-side target can put the star behind the lens. It must not
  // occlude the selected topic in that case.
  await expect(camera).toBeVisible();
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(920, 660));
  await space.getByRole("button", { name: "About me", exact: true }).press("Enter");
  await expect(space.locator(".topic .title:visible")).toHaveCount(5);
  await page.getByRole("button", { name: "Reset view" }).click();
  await page.mouse.move(2, 2);
  await capture("compact");
  const home = await camera.boundingBox();
  if (!home) throw Error("Missing Camera");
  await page.mouse.move(400, 165);
  await page.mouse.down();
  await page.mouse.move(545, 165, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs((await camera.boundingBox())!.x - home.x))
    .toBeGreaterThan(10);
  await capture("turned");
  await page.getByRole("button", { name: "Reset view" }).click();
  await expect.poll(async () => Math.abs((await camera.boundingBox())!.x - home.x)).toBeLessThan(2);
  await space.getByRole("button", { name: "Rendering", exact: true }).press("Enter");
  await page.locator('[data-body="' + ids[0] + '"]').press("Enter");
  await expect(page.getByRole("heading", { name: "Surface materials", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Rendering", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(camera).toBeVisible();
});

test("a dense system keeps every topic and loose memory in the picker", async () => {
  box = makeSandbox();
  const code = await connect(KEPLER_JS, box.env, "claude-code");
  try {
    const ids: string[] = [];
    for (let i = 0; i < 42; i++) {
      const title = "Observation " + (i + 1);
      const result = (await call(code, "memory_save", {
        title,
        body: "Field notes on " + title,
        kind: "note",
      })) as { memory: { id: string } };
      ids.push(result.memory.id);
      if (i < 26) {
        await call(code, "topic_edit", {
          action: "new",
          name: "Chapter " + (i + 1),
          ids: [result.memory.id],
        });
        if (i > 0)
          await call(code, "memory_link", { from: ids[i - 1], to: ids[i], kind: "related" });
      }
    }
  } finally {
    await code.close();
  }
  app = await _electron.launch({
    executablePath: ELECTRON,
    args: [...SOFTWARE_GL, APP_DIR],
    env: box.env,
  });
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  const fallback = page.getByRole("heading", { level: 1, name: "Memories" });
  await expect(space.or(fallback)).toBeVisible();
  test.skip(await fallback.isVisible(), "WebGL unavailable");
  await space.getByRole("button", { name: "About me", exact: true }).press("Enter");
  const picker = page.getByRole("combobox", { name: "Enter topic or open loose memory" });
  await expect(picker.locator("option")).toHaveCount(43);
  await expect(space.locator(".topic")).toHaveCount(24);
  await expect(space.locator(".topic .title:visible").first()).toBeVisible();
  await expect(space.locator(".topic[style]")).toHaveCount(24);
  await expect.poll(() => space.locator(".topic .title:visible").count()).toBeLessThanOrEqual(8);
  if (SHOTS) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
        ),
    );
    await page.screenshot({ path: join(SHOTS, "system-dense.png") });
  }
  await picker.selectOption({ label: "Chapter 26 (1)" });
  await expect(page.getByRole("heading", { name: "Chapter 26", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await picker.selectOption({ label: "Observation 42" });
  await expect(page.getByRole("heading", { name: "Observation 42", exact: true })).toBeVisible();
});
