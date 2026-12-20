// Milestone 5 in the built app (`pnpm build` first): project documents on a temporary, seeded
// data folder. Files written straight to disk stand in for an outside editor, so this covers the
// scan at start, the folder watcher and the screen together.
// Run: `pnpm --filter @kepler/desktop test:e2e`. Set KEPLER_SHOTS=<dir> to keep screenshots.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;
const SHOTS = process.env.KEPLER_SHOTS;

const PLAN = `# Launch plan

The first beta is milestones 1 to 3. See [the open questions](../Notes/Questions.md) and
[the site](https://example.com).

## Steps

1. Build the installer
2. Connect Claude Code and Claude Desktop
3. Import the last 30 days

| Milestone | State |
|---|---|
| Back end | Done |
| App shell | Done |

- [x] Schema
- [ ] Documents

\`\`\`powershell
pnpm dist
\`\`\`
`;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
});

test("documents: adopted from disk, read, edited with history, changed outside, recycled", async () => {
  box = makeSandbox();
  await seed(KEPLER_JS, box.env);
  const file = (path: string) => join(box?.dataDir ?? "", "projects", "kepler", ...path.split("/"));
  /** Writes a file the way another program would. */
  const outside = (path: string, content: string) => {
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(file(path), content, "utf8");
  };
  // Written while the app is closed: the scan at start (or the first listing) adopts them.
  outside("Plans/Launch.md", PLAN);
  outside("Notes/Questions.md", "# Open questions\n\nWhich font ships?\n");

  app = await _electron.launch({ executablePath: ELECTRON, args: [APP_DIR], env: box.env });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("console", (message) => {
    // The built page's CSP meta tag carries frame-ancestors, which Chromium reports at parse time
    // when the listener happens to be attached early enough (milestone 3 follow-ups). Not ours.
    if (message.type() === "error" && !message.text().includes("frame-ancestors")) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
  const shot = async (name: string, target: Page = page) => {
    if (SHOTS) await target.screenshot({ path: join(SHOTS, `${name}.png`) });
  };

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: /^Kepler/ })
    .click();
  await expect(page.getByRole("heading", { name: /Recent documents/, level: 3 })).toBeVisible();
  await shot("1-project-page");
  await page.getByRole("button", { name: /Launch plan/ }).click();
  await page.getByRole("button", { name: "Open document" }).click();
  await expect(page.getByRole("tab", { name: "Docs", selected: true })).toBeVisible();

  // The reader: rendered Markdown, the tree open at the document.
  const pane = page.getByRole("article", { name: "Plans/Launch.md" });
  await expect(pane.getByRole("heading", { name: "Launch plan", level: 2 })).toBeVisible();
  await expect(pane.getByRole("table")).toBeVisible();
  await expect(pane.getByText("Last edited by an outside editor")).toBeVisible();
  await shot("2-reader");

  // A link to another document opens it in place.
  await pane.getByRole("button", { name: "the open questions" }).click();
  await expect(
    page.getByRole("article", { name: "Notes/Questions.md" }).getByText("Which font ships?"),
  ).toBeVisible();
  const tree = page.getByRole("list", { name: "Folders and documents" });
  await tree.getByRole("button", { name: "Launch", exact: true }).click();

  // Edit: typing saves by itself, Done goes back to reading, and History has both versions.
  await pane.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = pane.getByRole("textbox", { name: "Markdown of Plans/Launch.md" });
  await editor.fill(`${PLAN}\nAdded in the app.\n`);
  await shot("3-editor");
  await expect(pane.getByText("Saved", { exact: true })).toBeVisible();
  expect(readFileSync(file("Plans/Launch.md"), "utf8")).toContain("Added in the app.");
  await pane.getByRole("button", { name: "Done" }).click();
  await expect(pane.getByText("Added in the app.")).toBeVisible();
  await expect(pane.getByText("Last edited by you")).toBeVisible();

  // Another program changes the file: the watcher folds it in and the reader shows it.
  outside("Plans/Launch.md", `${PLAN}\nChanged in another program.\n`);
  await expect(pane.getByText("Changed in another program.")).toBeVisible();
  await pane.getByRole("button", { name: "History" }).click();
  const versions = pane.getByRole("list", { name: "Versions" });
  await expect(versions.getByRole("listitem")).toHaveCount(3);
  await versions.getByRole("button", { name: "Compare" }).first().click();
  await expect(versions.locator("ins").first()).toBeVisible();
  await shot("4-history");

  // A file made while the app is open appears in the tree without a reload.
  outside("Plans/Later.md", "# Later\n");
  await expect(tree.getByRole("button", { name: "Later", exact: true })).toBeVisible();

  // New document from the app, then delete it: it waits in the recycle folder.
  await page.getByRole("button", { name: "New document", exact: true }).click();
  await page.getByLabel("Name of the new document").fill("Scratch");
  await page.getByRole("button", { name: "Create" }).click();
  const scratch = page.getByRole("article", { name: "Plans/Scratch.md" });
  await expect(scratch.getByRole("textbox")).toBeVisible();
  await scratch.getByRole("button", { name: "Done" }).click();
  await scratch.getByRole("button", { name: "Document actions" }).click();
  await page
    .getByRole("menu", { name: "Document actions" })
    .getByRole("menuitem", { name: "Delete" })
    .click();
  const recycle = page.getByRole("region", { name: "Recycle folder" });
  await recycle.getByRole("button", { name: /Recycle folder/ }).click();
  await expect(recycle.getByText("Plans/Scratch.md")).toBeVisible();
  await shot("5-recycle");
  await recycle.getByRole("button", { name: "Empty…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete forever" }).click();
  await expect(recycle.getByText("Plans/Scratch.md")).toHaveCount(0);

  // A save over an outside change is refused. Typing, then a write from outside before the
  // autosave (1.5 s) lands: the editor asks, and "Save my text" keeps both texts in the history.
  const later = page.getByRole("article", { name: "Plans/Later.md" });
  await tree.getByRole("button", { name: "Later", exact: true }).click();
  await later.getByRole("button", { name: "History" }).click();
  const laterVersions = later.getByRole("list", { name: "Versions" });
  await expect(laterVersions.getByRole("listitem").first()).toBeVisible();
  const laterBefore = await laterVersions.getByRole("listitem").count();
  await later.getByRole("button", { name: "History" }).click();
  await later.getByRole("button", { name: "Edit", exact: true }).click();
  const laterEditor = later.getByRole("textbox", { name: "Markdown of Plans/Later.md" });
  await laterEditor.fill("# Later\n\nBravo typed here.\n");
  outside("Plans/Later.md", "# Later\n\nAlpha from outside.\n");
  const conflict = later.getByRole("alert");
  await expect(conflict).toContainText("An outside editor changed this document");
  await expect(laterEditor).toHaveValue("# Later\n\nBravo typed here.\n");
  expect(readFileSync(file("Plans/Later.md"), "utf8")).toBe("# Later\n\nAlpha from outside.\n");
  await shot("5b-conflict");
  await conflict.getByRole("button", { name: "Save my text" }).click();
  await expect(conflict).toHaveCount(0);
  await expect(later.getByText("Saved", { exact: true })).toBeVisible();
  expect(readFileSync(file("Plans/Later.md"), "utf8")).toBe("# Later\n\nBravo typed here.\n");
  await later.getByRole("button", { name: "Done" }).click();
  await later.getByRole("button", { name: "History" }).click();
  await expect(laterVersions.getByRole("listitem")).toHaveCount(laterBefore + 2);
  // The outside text is version 2, the typed text version 3, and each differs from the one before.
  await laterVersions.getByRole("button", { name: "Compare" }).first().click();
  await expect(laterVersions.locator("ins").filter({ hasText: "typed" }).first()).toBeVisible();
  await expect(laterVersions.locator("del").filter({ hasText: "outside" }).first()).toBeVisible();
  await laterVersions.getByRole("button", { name: "Compare" }).nth(1).click();
  await expect(laterVersions.locator("ins").filter({ hasText: "outside" }).first()).toBeVisible();

  // Drag to move: a document row dropped on a folder row moves the file, and the selection follows.
  await later.getByRole("button", { name: "History" }).click();
  await tree
    .getByRole("button", { name: "Later", exact: true })
    .dragTo(tree.getByRole("button", { name: "Notes", exact: true }));
  await expect(page.getByRole("article", { name: "Notes/Later.md" })).toBeVisible();
  await expect(page.getByText(/There is no document/)).toHaveCount(0);
  expect(existsSync(file("Notes/Later.md"))).toBe(true);
  expect(existsSync(file("Plans/Later.md"))).toBe(false);
  expect(readFileSync(file("Notes/Later.md"), "utf8")).toBe("# Later\n\nBravo typed here.\n");
  await shot("5c-dragged");

  // Ctrl+K finds a document by its text and opens it.
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Search everything" });
  await palette.getByRole("combobox").fill("font ships");
  await palette.getByRole("option", { name: /Open questions/ }).click();
  await expect(page.getByRole("article", { name: "Notes/Questions.md" })).toBeVisible();
  await shot("6-from-palette");

  await app.close();
  app = undefined;
  expect(errors).toEqual([]);
});
