// Two-finger taps, Shift+F10 and a failed question in the built app, on a Mac. Every kind of row
// offers its own actions, and choosing one does it.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, test } from "@playwright/test";
import { answer, choose, closeMenu, MAC, menuRows } from "./native-ui";
import { makeSandbox, type Sandbox, seed } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const ELECTRON = createRequire(__filename)("electron") as string;

let box: Sandbox | undefined;
let app: ElectronApplication | undefined;
test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  box?.remove();
  box = undefined;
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
    await page.getByRole("status", { name: "Undo" }).getByRole("button", { name: "Undo" }).click();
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
