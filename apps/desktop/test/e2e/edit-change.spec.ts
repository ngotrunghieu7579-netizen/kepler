import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { DEPENDENT, openMemory, seedEnhanced } from "./enhanced";
import { makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("editing records the kind of change the user picks", async () => {
  const box = makeSandbox();
  try {
    const { dependent } = await seedEnhanced(KEPLER_JS, box.env, box.root);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const panel = await openMemory(app, page, DEPENDENT);
      await panel.getByRole("button", { name: "Edit" }).click();
      await panel.locator("textarea").fill("Logout revokes the token");
      await panel.getByRole("radio", { name: "The answer changed" }).check();
      const save = panel.getByRole("button", { name: "Save", exact: true });
      await expect(save).toBeDisabled();
      await panel.getByPlaceholder("What changed (needed)").fill("Tokens replaced cookies");
      await save.click();
      await expect(panel.getByText("Logout revokes the token")).toBeVisible();
      const db = new DatabaseSync(join(box.dataDir, "kepler.db"), { timeout: 5_000 });
      try {
        // The open editor holds the same text, so seeing it does not mean the save has landed.
        await expect
          .poll(() =>
            db
              .prepare(
                "select change, reason, changed_by from memory_version where memory_id = ? order by version desc limit 1",
              )
              .get(dependent),
          )
          .toEqual({ change: "evolution", reason: "Tokens replaced cookies", changed_by: "user" });
      } finally {
        db.close();
      }
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
