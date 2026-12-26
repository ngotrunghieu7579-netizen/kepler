import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { makeSandbox } from "./seed";

test("Mac search accepts native edits and follows zoom and navigation", async () => {
  test.skip(process.platform !== "darwin", "AppKit only");
  const desktop = resolve(__dirname, "../..");
  const box = makeSandbox();
  const load = createRequire(__filename);
  const path = join(box.root, "probe.node");
  try {
    execFileSync("xcrun", [
      "clang",
      "-fobjc-arc",
      "-bundle",
      "-undefined",
      "dynamic_lookup",
      "-framework",
      "AppKit",
      "-I",
      load("node-api-headers").include_dir,
      join(desktop, "test/native/search-probe.m"),
      "-o",
      path,
    ]);
    const app = await _electron.launch({
      executablePath: load("electron"),
      args: [desktop],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      const win = await app.browserWindow(page);
      const probe = (type = false) =>
        win.evaluate(
          (window, { path, type }) => {
            const inspect = process.getBuiltinModule("module").createRequire(path)(path);
            return JSON.parse(inspect(window.getNativeWindowHandle(), type)) as {
              name: string;
              text: string;
              x: number;
              y: number;
              hit: boolean;
            }[];
          },
          { path, type },
        );
      await expect(page.locator("html")).toHaveAttribute("data-system-colors", "");
      const skills = page.getByRole("button", { name: /^Skills\b/ });
      await expect(skills).toHaveCSS("border-radius", "9px");
      await expect(skills).toHaveCSS("font-size", "14px");
      const brightness = await skills.evaluate((button) => {
        const canvas = document.createElement("canvas").getContext("2d");
        if (!canvas) throw new Error("Missing canvas");
        canvas.fillStyle = getComputedStyle(button).color;
        canvas.fillRect(0, 0, 1, 1);
        return canvas.getImageData(0, 0, 1, 1).data[0];
      });
      expect(brightness).toBeGreaterThanOrEqual(210);
      await skills.click();
      const input = page.locator('input[aria-label="Search skills"]');
      await expect.poll(probe).toMatchObject([{ name: "Search skills", hit: true }]);
      await probe(true);
      await expect(input).toHaveValue("needle");
      for (const scale of [1, 0.8, 1.5]) {
        if (scale !== 1)
          await page.evaluate(
            (value) => window.kepler?.applyAppearance?.("dark", value),
            scale * 100,
          );
        await expect
          .poll(async () => {
            const rect = await input.evaluate((el) =>
              (el.closest("label") ?? el).getBoundingClientRect().toJSON(),
            );
            const [field] = await probe();
            return field?.hit
              ? Math.max(
                  Math.abs(field.x - (rect.x + rect.width / 2) * scale),
                  Math.abs(field.y - (rect.y + rect.height / 2) * scale),
                )
              : Infinity;
          })
          .toBeLessThan(3);
      }
      await page.getByRole("button", { name: "All projects", exact: true }).first().click();
      await expect
        .poll(async () => (await probe()).map((f) => f.name))
        .not.toContain("Search skills");
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
