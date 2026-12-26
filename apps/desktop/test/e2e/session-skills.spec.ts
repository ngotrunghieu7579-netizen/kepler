import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { openMemory, seedSessionWithSkill } from "./enhanced";
import { makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("From the session expands to the skills that session used", async () => {
  const box = makeSandbox();
  try {
    await seedSessionWithSkill(KEPLER_JS, box.env, box.dataDir);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const panel = await openMemory(app, page, "Release checklist");
      await expect(panel.getByText(/From the session/)).toBeVisible();
      const toggle = panel.getByRole("button", { name: "Skills used, 2" });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const skills = panel.getByRole("list", { name: "Skills used" });
      await expect(skills.getByRole("listitem")).toHaveText([
        "probe-skill, version 1",
        "other-skill, version unknown",
      ]);
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
