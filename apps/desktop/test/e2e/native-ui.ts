// The menus and questions of the built app, whichever draws them: the page on Windows, macOS on a
// Mac. Hidden test windows keep a Mac's menus and alerts off the screen (quiet-windows-preload.cjs),
// so there they are read and answered in the main process.

import { type ElectronApplication, expect, type Page } from "@playwright/test";
import type { PanelName } from "../../src/shared/panels";

export const MAC = process.platform === "darwin";

interface Asked {
  menu: {
    menu: { items: { label: string; type: string; enabled: boolean; click(): void }[] };
    close(): void;
  } | null;
  alert: {
    options: { message: string; detail?: string; buttons: string[]; defaultId: number };
    answer(index: number): void;
  } | null;
}

/**
 * Where one of the app's panels is: a window of its own on a Mac, the page itself on Windows. Only
 * the document differs, so the same locators find what is in it.
 */
export async function panelPage(
  app: ElectronApplication,
  page: Page,
  name: PanelName,
): Promise<Page> {
  if (!MAC) return page;
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const candidate of app.windows()) {
        const is = await candidate
          .evaluate(() => document.documentElement.dataset.panel)
          .catch(() => undefined);
        if (is === name) found = candidate;
      }
      return !!found;
    })
    .toBe(true);
  return found as Page;
}

/** Closes Settings with Esc: its window goes on a Mac, before the key is even let go. */
export async function closeSettings(settings: Page): Promise<void> {
  if (!MAC) return settings.keyboard.press("Escape");
  await settings.keyboard.press("Escape").catch(() => {});
  await expect.poll(() => settings.isClosed()).toBe(true);
}

const labels = (app: ElectronApplication) =>
  app.evaluate(() => {
    const { menu } = (globalThis as unknown as { __asked: Asked }).__asked;
    return menu?.menu.items.filter((i) => i.type !== "separator").map((i) => i.label) ?? null;
  });

/** The rows of the menu that is open. */
export async function menuRows(app: ElectronApplication, page: Page): Promise<string[]> {
  if (!MAC) {
    const items = page.getByRole("menu").getByRole("menuitem");
    await expect(items.first()).toBeVisible();
    return items.evaluateAll((all) => all.map((i) => i.getAttribute("aria-label") ?? ""));
  }
  await expect.poll(() => labels(app)).not.toBeNull();
  return (await labels(app)) ?? [];
}

/** Closes the open menu without choosing. */
export async function closeMenu(app: ElectronApplication, page: Page): Promise<void> {
  if (!MAC) return page.keyboard.press("Escape");
  await app.evaluate(() => (globalThis as unknown as { __asked: Asked }).__asked.menu?.close());
}

/** Chooses a row of the menu that is open. */
export async function choose(app: ElectronApplication, page: Page, label: string): Promise<void> {
  if (!MAC) return page.getByRole("menuitem", { name: label, exact: true }).click();
  expect(await menuRows(app, page)).toContain(label);
  await app.evaluate((_electron, name) => {
    const { menu } = (globalThis as unknown as { __asked: Asked }).__asked;
    menu?.menu.items.find((i) => i.label === name)?.click();
    menu?.close();
  }, label);
}

/** Answers the question on screen, after checking that Return and Escape would be the safe answer. */
export async function answer(app: ElectronApplication, page: Page, button: string): Promise<void> {
  if (!MAC) {
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    return dialog.getByRole("button", { name: button, exact: true }).click();
  }
  const options = () =>
    app.evaluate(
      () => (globalThis as unknown as { __asked: Asked }).__asked.alert?.options ?? null,
    );
  await expect.poll(options).not.toBeNull();
  const shown = await options();
  expect(shown?.buttons[shown.defaultId]).toBe("Cancel");
  expect(shown?.buttons).toContain(button);
  await app.evaluate((_electron, name) => {
    const { alert } = (globalThis as unknown as { __asked: Asked }).__asked;
    alert?.answer(alert.options.buttons.indexOf(name));
  }, button);
}
