// Projects-first navigation in Electron, with a temporary store and agent homes.
// Set KEPLER_SHOTS=<dir> to keep screenshots.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { choose, closeMenu, closeSettings, MAC, menuRows, panelPage } from "./native-ui";
import { call, connect, makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const SHOTS = process.env.KEPLER_SHOTS;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

/** Opens one of the lists behind the knowledge page. */
async function openList(page: Page, name: string) {
  await page.getByRole("tabpanel").getByRole("button", { name: "More", exact: true }).click();
  if (app) await choose(app, page, name);
}

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("project workspace, knowledge, sessions, handoffs and icon choices", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("console", (message) => {
    // The CSP meta tag's frame-ancestors warning is Chromium's, not ours (see documents.spec.ts).
    if (message.type() === "error" && !message.text().includes("frame-ancestors")) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `project-${name}.png`) });
  };

  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByText("More", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "All projects" })).toBeVisible();
  await nav.getByRole("button", { name: /^Kepler/ }).click();
  const tabs = page.getByRole("tablist", { name: "Project" });
  await expect(tabs.getByRole("tab")).toHaveCount(7);
  await expect(tabs.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Project knowledge/ })).toBeVisible();
  const favorite = page.getByRole("button", { name: "Favorite project" });
  await favorite.click();
  await expect(nav.getByRole("button", { name: "Favorites", exact: true })).toBeVisible();
  await favorite.click();
  await nav.getByRole("button", { name: "Go to Knowledge in Kepler" }).click();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await tabs.getByRole("tab", { name: "Overview" }).click();
  await shot("1-overview");
  await nav.getByRole("button", { name: /^Kepler/ }).click({ button: "right" });
  expect(await menuRows(app, page)).toContain("Project settings");
  await closeMenu(app, page);
  if (!MAC) await expect(nav.getByRole("button", { name: "Actions for Kepler" })).toBeFocused();
  await tabs.getByRole("tab", { name: "Knowledge" }).click();
  await expect(page.getByRole("heading", { name: "All knowledge" })).toBeVisible();
  const outline = page.getByRole("navigation", { name: "Knowledge sections" });
  const section = async (name: string) => {
    if (await outline.isVisible())
      await outline.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    else
      await page.getByRole("combobox", { name: "Knowledge section" }).selectOption({ label: name });
  };
  await section("Renderer");
  await expect(
    page.getByRole("button", { name: /^Source \d+: Reduced motion is respected/ }).first(),
  ).toBeVisible();
  await shot("knowledge");
  await section("Storage");
  await openList(page, "New subsection");
  const dialog = page.getByRole("dialog", { name: "New section" });
  await dialog.getByLabel("Section name").fill("Backups");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("No active memories here yet.", { exact: false })).toBeVisible();
  await page.getByRole("tabpanel").getByRole("button", { name: "New memory", exact: true }).click();
  await expect(page.getByLabel("Knowledge section").locator("option:checked")).toHaveText(
    "Storage / Backups",
  );
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Snapshot integrity");
  await page
    .getByRole("textbox", { name: "Text", exact: true })
    .fill("Snapshots must be verified before restore.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("[data-reading-panel]")).toContainText("Snapshot integrity");
  await page.keyboard.press("Escape");
  await expect(
    page
      .getByRole("tabpanel", { name: "Knowledge" })
      .getByText("Snapshots must be verified before restore.")
      .first(),
  ).toBeVisible();
  const agent = await connect(KEPLER_JS, box.env, "codex-mcp-client");
  try {
    const project = "Kepler";
    const memory = (await call(agent, "memory_save", {
      title: "Recovery objective",
      project,
      topic: "Backups",
      body: "Recovery requires a recent backup.",
    })) as { memory: { id: string } };
    await expect(page.getByText("Recovery requires a recent backup.").first()).toBeVisible();
    await call(agent, "memory_update", {
      id: memory.memory.id,
      body: "Recovery requires a verified replica.",
      change: "evolution",
      reason: "Reduce restore time",
    });
    await expect(page.getByText("Recovery requires a verified replica.").first()).toBeVisible();
    const story = page.getByRole("list", { name: "How it got here" });
    await expect(story.getByRole("listitem").first()).toContainText(
      "Recovery requires a recent backup.",
    );
    await openList(page, "History");
    await expect(page.getByText("Reduce restore time")).toBeVisible();
    const result = (await call(agent, "knowledge_get", { project })) as {
      sections: { name: string; parentId: string | null; id: string }[];
    };
    expect(result.sections.find((s) => s.name === "Backups")?.parentId).toBe(
      result.sections.find((s) => s.name === "Storage")?.id,
    );
  } finally {
    await agent.close();
  }
  await section("All knowledge");
  await openList(page, "All memories");
  await page.getByRole("searchbox", { name: "Search records" }).fill("SQLite");
  await page.getByRole("option", { name: /Backups use the SQLite backup API/ }).dblclick();
  await expect(page.locator("[data-reading-panel]")).toContainText("Never VACUUM INTO");
  const reader = page.locator("[data-reading-panel]");
  await expect(reader).toHaveCSS("transform", "none");
  await expect(reader.getByRole("button", { name: "Close", exact: true })).toBeInViewport({
    ratio: 1,
  });
  await shot("2-reader");
  await page.keyboard.press("Escape");
  await nav.getByRole("button", { name: /^Garden/ }).click();
  await expect(tabs.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
  await nav.getByRole("button", { name: /^Kepler/ }).click();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search records" })).toHaveValue("SQLite");
  const settingsButton = nav.getByRole("button", { name: "Settings", exact: true });
  await settingsButton.click();
  const own = await panelPage(app, page, "memento-settings");
  const modal = own.getByRole("dialog", { name: "Settings" });
  await modal.getByRole("searchbox", { name: "Search settings" }).fill("backup");
  await own.keyboard.press("Enter");
  await expect(modal.getByRole("heading", { name: "Backup", level: 2 })).toBeVisible();
  await closeSettings(own);
  await expect(settingsButton).toBeFocused();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search records" })).toHaveValue("SQLite");
  await tabs.getByRole("tab", { name: "Sessions" }).click();
  await page
    .getByRole("tabpanel")
    .getByRole("button", { name: /Settings sheet layout/ })
    .click();
  await expect(page.getByText("What it knew")).toBeVisible();
  await page.getByRole("button", { name: "Expand", exact: true }).click();
  await page.getByRole("button", { name: "Back to list" }).click();
  await expect(tabs.getByRole("tab", { name: "Sessions", selected: true })).toBeVisible();
  for (const name of ["Code", "Skills", "Handoffs"]) {
    await tabs.getByRole("tab", { name, exact: true }).click();
    await expect(tabs.getByRole("tab", { name, selected: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "New handoff", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Check navigation");
  await page.getByLabel("Objective", { exact: true }).fill("Verify project scope.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Check navigation" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Handoff progress" })).toContainText(
    "Waiting for an agent",
  );
  await shot("3-handoff");
  await expect(page.getByRole("button", { name: /Check navigation/ })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Handoffs", selected: true })).toBeVisible();
  await expect(
    page.getByRole("tabpanel").getByRole("heading", { name: "Check navigation" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Project settings" }).click();
  await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();
  await expect(page.getByText("Orbit colour")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Briefing scope" }).locator("[data-project-icon]"),
  ).toHaveCount(2);
  await tabs.getByRole("tab", { name: "Docs" }).click();
  await expect(page.getByRole("button", { name: "New document" })).toBeVisible();
  await nav.getByRole("button", { name: "All projects" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  const form = page.getByRole("form", { name: "New project" });
  await form.getByRole("button", { name: "Developer starter" }).click();
  await shot("blueprint");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Atlas");
  await form.getByRole("button", { name: "Choose project icon and colour" }).click();
  if (MAC) {
    await expect(form.locator("[data-project-icon=folder] svg")).toHaveAttribute("fill", "none");
    await expect(page.getByRole("button", { name: "No colour" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  const colours = page.getByRole("group", { name: "Colour" }).getByRole("button");
  expect(
    await colours.evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).color)),
  ).toEqual([
    "rgb(207, 63, 70)",
    "rgb(204, 90, 38)",
    "rgb(185, 127, 16)",
    "rgb(63, 138, 58)",
    "rgb(31, 138, 114)",
    "rgb(47, 116, 200)",
    "rgb(106, 90, 205)",
    "rgb(189, 63, 116)",
    "rgb(125, 125, 133)",
  ]);
  await page.getByRole("button", { name: "Yellow" }).click();
  const searchIcon = page.getByRole("searchbox", { name: "Search icons" });
  await searchIcon.fill("book");
  await searchIcon.press("ArrowDown");
  await expect(page.getByRole("button", { name: "book", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeVisible();
  await expect(outline.getByRole("button", { name: /^Backend/ })).toBeVisible();
  await section("Backend");
  await shot("new-project");
  const icon = nav.getByRole("button", { name: "Change the icon of Atlas" });
  await expect(icon.locator("[data-project-icon=book]")).toHaveCSS("color", "rgb(185, 127, 16)");
  await icon.click();
  await page.getByRole("button", { name: "No colour" }).click();
  if (MAC) {
    const book = icon.locator("[data-project-icon=book]");
    await expect(book).toHaveCSS(
      "color",
      await icon.evaluate((node) => getComputedStyle(node).color),
    );
    await expect(book).toHaveAttribute("data-color", "moss");
  } else {
    await expect(icon.locator("[data-project-icon=book]")).toHaveCSS("color", "rgb(125, 125, 133)");
  }
  await shot("4-picker");
  expect(errors).toEqual([]);
});

test("review proposals, undo and inspect a changed dependency across sections in a compact window", async () => {
  box = makeSandbox();
  const project = "Dispatch";
  const client = await connect(KEPLER_JS, box.env, "codex-mcp-client");
  try {
    await call(client, "project_create", {
      name: project,
      blueprint: [{ name: "Backend", children: [{ name: "Database" }] }, { name: "Operations" }],
    });
    const save = async (title: string, body: string, extra: Record<string, unknown> = {}) => {
      const { memory } = (await call(client, "memory_save", {
        project,
        title,
        body,
        ...extra,
      })) as { memory: { id: string } };
      return memory.id;
    };
    const engine = await save("Storage engine", "SQLite stores pending jobs.", {
      topic: "Database",
      kind: "fact",
    });
    await save(
      "Storage boundaries",
      "Workers must use a separate connection. Is snapshot isolation required?",
      { topic: "Database" },
    );
    await save(
      "Recovery strategy",
      "Run nightly exports because point-in-time recovery is required.",
      { topic: "Operations", kind: "decision", links: [{ to: engine, kind: "depends_on" }] },
    );
    await call(client, "doc_write", {
      project,
      path: "recovery.md",
      content: "# Recovery guide\nUse SQLite online backups.",
    });
    await call(client, "handoff_create", {
      project,
      title: "Rehearse failover",
      objective: "Verify the restore instructions",
      memories: [engine],
    });
    for (const word of ["Rotation", "Revocation", "Scopes"])
      await save(`OAuth ${word}`, "Protect the refresh token.");
    await call(client, "memory_update", {
      id: engine,
      body: "PostgreSQL stores pending jobs.",
      change: "evolution",
      reason: "Support concurrent writers",
    });
    app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("button", { name: /^Dispatch/ }).click();
    await page.getByRole("tab", { name: "Knowledge" }).click();
    const panel = page.getByRole("tabpanel");
    // The closed subject brief and the timeline also tell it, further down the page.
    const engineStatement = panel.getByText("PostgreSQL stores pending jobs.").first();
    await expect(engineStatement).toBeVisible();
    await expect(panel.getByText("Run nightly exports", { exact: false })).toHaveCount(0);
    await openList(page, "Review");
    await expect(panel.getByText("Dependency evolved since it was checked").first()).toBeVisible();
    await expect(panel.getByText(/Still mentions.*SQLite/)).toBeVisible();
    await expect(panel.getByRole("button", { name: /^Rehearse failover/ })).toBeVisible();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "review.png") });
    await panel.getByRole("button", { name: /^Rehearse failover/ }).click();
    await expect(page.getByRole("heading", { name: "Rehearse failover" })).toBeVisible();
    await nav.getByRole("button", { name: /^Dispatch/ }).click();
    await page.getByRole("tab", { name: "Knowledge" }).click();
    await openList(page, "Review");
    await panel.getByRole("button", { name: /Review suggestion/ }).click();
    const dialog = page.getByRole("dialog", { name: "Review suggested section" });
    await expect(dialog.getByLabel("Section name")).toHaveValue("OAuth");
    await dialog.getByRole("button", { name: "Create and file" }).click();
    await expect(panel.getByRole("button", { name: /^OAuth 3/ })).toBeVisible();
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(panel.getByRole("button", { name: /^OAuth 3/ })).toHaveCount(0);
    // The user checks the dependent decision, and it returns to the page.
    await panel.getByRole("button", { name: "Check Recovery strategy" }).click();
    await expect(panel.getByText("Before the change")).toBeVisible();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "outdated.png") });
    await panel.getByRole("button", { name: "Recovery strategy is still true" }).click();
    await expect(panel.getByRole("button", { name: "Check Recovery strategy" })).toHaveCount(0);
    await expect(panel.getByText("Run nightly exports", { exact: false }).first()).toBeVisible();
    await nav.getByRole("button", { name: "Settings", exact: true }).click();
    const own = await panelPage(app, page, "memento-settings");
    await own.getByRole("button", { name: "Appearance", exact: true }).click();
    await own.getByLabel("Interface theme").selectOption("light");
    await closeSettings(own);
    // Windows can drop a resize while the machine is busy, so ask until the page has it.
    await expect
      .poll(async () => {
        await app?.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(1)?.setSize(820, 560));
        return page.evaluate(() => window.innerWidth);
      })
      .toBeLessThan(840);
    const pick = panel.getByRole("combobox", { name: "Knowledge section" });
    await pick.selectOption({ label: "Backend / Database" });
    for (const zoom of [0.8, 1, 1.5]) {
      await app.evaluate(
        ({ BrowserWindow }, z) => BrowserWindow.fromId(1)?.webContents.setZoomFactor(z),
        zoom,
      );
      await expect(engineStatement).toBeVisible();
      await expect(panel.getByRole("button", { name: "More", exact: true })).toBeInViewport();
      await expect
        .poll(() => page.evaluate(() => Math.round(window.innerWidth)))
        .toBeCloseTo(Math.round(820 / zoom), -1);
      await expect(panel.getByRole("button", { name: "More", exact: true })).toBeInViewport({
        ratio: 1,
      });
      // The first citation has room below it and the last one may not. Both cards stay whole.
      const sources = panel.getByRole("button", { name: /^Source \d+:/ });
      for (const source of [sources.first(), sources.last()]) {
        await source.focus();
        const card = page.locator("[popover]").filter({ hasText: "Open memory" });
        await expect(card).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await expect(source).toBeFocused();
      }
      await sources.first().scrollIntoViewIfNeeded();
      // Esc keeps a card closed until the pointer leaves, and the last round left it on the number.
      // The real mouse also moves over this window on a computer in use, so point again if it did.
      await expect(async () => {
        await page.mouse.move(0, 0);
        await sources.first().hover();
        await expect(page.locator("[popover]").getByText("Open memory")).toBeVisible({
          timeout: 1000,
        });
      }).toPass();
      if (SHOTS) {
        const png = await app.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.fromId(1)?.webContents.capturePage())?.toPNG().toString("base64"),
        );
        if (png)
          writeFileSync(join(SHOTS, `knowledge-light-${zoom}.png`), Buffer.from(png, "base64"));
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test("focus a brief, compare checkout paths, review every suggested record and confirm a link", async () => {
  box = makeSandbox();
  const client = await connect(KEPLER_JS, box.env, "codex-mcp-client");
  const project = "Atlas";
  try {
    await call(client, "project_create", { name: project });
    const save = async (title: string, body: string) =>
      call(client, "memory_save", { project, title, body, kind: "fact", force: true });
    await save("Canonical checkout", "Work only in /work/alpha.");
    await save("Workspace moved", "The checkout moved from /work/alpha to /work/beta.");
    await save("SQLite storage", "SQLite stores pending jobs.");
    await save("SQLite backups", "Use online snapshots because SQLite must stay available.");
    for (let i = 0; i < 52; i++) await save(`OAuth ${i}`, `Scope number ${i}.`);
    app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: /^Atlas/ })
      .click();
    await page.getByRole("tab", { name: "Knowledge" }).click();
    const panel = page.getByRole("tabpanel");
    await panel.getByText(/^All \d+ memories$/).click();
    const search = panel.getByRole("searchbox", { name: "Knowledge subject" });
    await search.fill("SQLite");
    await search.press("Enter");
    await expect(panel.getByRole("heading", { name: /About .*SQLite/ })).toBeVisible();
    await expect(panel.getByText("SQLite stores pending jobs.").first()).toBeVisible();
    await expect(panel.getByText(/Use online snapshots/).first()).toBeVisible();
    await openList(page, "Review");
    await panel.getByRole("button", { name: /Compare and decide/ }).click();
    const review = page.getByRole("dialog", { name: "Memories to review" });
    await expect(review.getByText(/Work only in/)).toBeVisible();
    await expect(review.getByText(/checkout moved from/)).toBeVisible();
    await review.getByLabel("Reason").fill("Separate workspaces confirmed.");
    await review.getByRole("button", { name: "More" }).click();
    await review.getByRole("button", { name: "Different contexts" }).click();
    await expect(review).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /Compare and decide/ })).toHaveCount(0);
    await panel.getByRole("button", { name: /Review suggestion/ }).click();
    const dialog = page.getByRole("dialog", { name: "Review suggested section" });
    await expect(dialog.getByLabel("Section name")).toHaveValue("OAuth");
    await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(dialog.getByRole("checkbox")).toHaveCount(2);
    await dialog.getByRole("button", { name: "Select page" }).click();
    // An agent files an unrelated memory while the user is reviewing the last page.
    await dialog.getByLabel("Section name").fill("OAuth policies");
    const seed = (await save("Cache policy", "Invalidate once per day.")) as {
      memory: { id: string };
    };
    await call(client, "topic_edit", {
      project,
      action: "new",
      name: "Caching",
      ids: [seed.memory.id],
    });
    await dialog.getByRole("button", { name: "Refresh changes" }).click();
    await expect(dialog.getByText("2 selected")).toBeVisible();
    await expect(dialog.getByLabel("Section name")).toHaveValue("OAuth policies");
    await expect(dialog.getByRole("option", { name: "Caching" })).toHaveCount(1);
    await dialog.getByRole("button", { name: "Create and file" }).click();
    await expect(panel.getByRole("button", { name: /^OAuth policies 2/ })).toBeVisible();
    await panel.getByRole("button", { name: /^All knowledge/ }).click();
    await openList(page, "Connections");
    await panel.getByText("Review link", { exact: true }).first().click();
    await panel.getByLabel("Relationship").first().selectOption("depends_on");
    await panel.getByRole("button", { name: "Confirm link" }).click();
    await expect(panel.getByText("Depends on", { exact: true }).first()).toBeVisible();
    const view = (await call(client, "knowledge_get", { project })) as {
      connections: { items: { relation: string }[] };
    };
    expect(view.connections.items.filter((e) => e.relation === "depends_on")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test("shortcuts can interrupt motion without leaving focus in a closing surface", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  await expect(page.getByRole("heading", { name: "All projects" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: /^Kepler/ })
    .click();
  const tabs = page.getByRole("tablist", { name: "Project" });
  const running = app;
  const settings = async () => {
    const own = await panelPage(running, page, "memento-settings");
    await expect(own.getByRole("dialog", { name: "Settings" }).getByRole("main")).toBeFocused();
    return own;
  };
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    await tabs.getByRole("tab", { name: "Overview" }).focus();
    for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowRight"]) {
      await page.keyboard.press(key);
    }
    await expect(tabs.getByRole("tab", { name: "Knowledge", selected: true })).toBeFocused();
    if (reducedMotion === "reduce") {
      await expect(tabs.locator("[data-selection-glide]:not([hidden])")).toHaveCount(0);
    }
    await page.keyboard.press("Home");
    await page.keyboard.press("ControlOrMeta+,");
    const first = await settings();
    await closeSettings(first);
    await page.keyboard.press("ControlOrMeta+,");
    const second = await settings();
    await second.keyboard.press("ControlOrMeta+k");
    const search = await panelPage(app, page, "memento-search");
    await expect(search.getByRole("combobox")).toBeFocused();
    await search.keyboard.press("Escape");
    if (MAC) await closeSettings(second);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(
      page.getByRole("main", { name: "New memory" }).getByRole("textbox").first(),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tabs).toBeVisible();
  }
});
