import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { BASE, openMemory, seedEnhanced } from "./enhanced";
import { makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("History shows evolutions as the timeline and folds revisions", async () => {
  const box = makeSandbox();
  try {
    await seedEnhanced(KEPLER_JS, box.env, box.root);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const panel = await openMemory(app, page, BASE);
      await panel.getByRole("button", { name: "History" }).click();
      const versions = panel.getByRole("list", { name: "Versions" });
      await expect(versions.getByRole("listitem")).toHaveCount(2); // version 3 (evolution) and version 1
      await expect(versions.getByRole("listitem").first()).toContainText("Changed");
      await expect(versions.getByRole("listitem").first()).toContainText("Moved to tokens");
      const folded = panel.getByRole("button", { name: "1 revision" });
      await expect(folded).toHaveAttribute("aria-expanded", "false");
      await folded.click();
      await expect(folded).toHaveAttribute("aria-expanded", "true");
      await expect(versions.getByRole("listitem")).toHaveCount(3);
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
