import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { seedEnhanced } from "./enhanced";
import { call, connect, makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("a moon whose dependency evolved wears the hollow ring", async () => {
  const box = makeSandbox();
  try {
    const { base, dependent } = await seedEnhanced(KEPLER_JS, box.env, box.root);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      // Everything still, so the ring and the moon are compared on the same frame.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      test.skip(
        !(await page.evaluate(() => !!(window as { __keplerSpace?: unknown }).__keplerSpace)),
        "no WebGL here",
      );
      await page
        .getByRole("navigation", { name: "Space", exact: true })
        .getByRole("button", { name: "About me", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          (
            (
              window as unknown as { __keplerSpace: { moons?: () => unknown[] } }
            ).__keplerSpace.moons?.() ?? []
          ).length > 0,
      );
      const moons = await page.evaluate(() =>
        (
          window as unknown as {
            __keplerSpace: {
              moons: () => { id: string; x: number; z: number; dependencyChanged: boolean }[];
            };
          }
        ).__keplerSpace.moons(),
      );
      expect(moons.filter((m) => m.dependencyChanged).map((m) => m.id)).toEqual([dependent]);
      const ring = page.locator(`[data-dependency-ring="${dependent}"]`);
      await expect(ring).toHaveCount(1);
      await expect(page.locator("[data-dependency-ring]")).toHaveCount(1);
      const moon = moons.find((m) => m.id === dependent) as { x: number; z: number };
      const at = await page.evaluate(
        ([x, z]) =>
          (
            window as unknown as {
              __keplerSpace: { point: (x: number, z: number) => { x: number; y: number } | null };
            }
          ).__keplerSpace.point(x, z),
        [moon.x, moon.z] as const,
      );
      const box2 = await ring.boundingBox();
      if (!at || !box2) throw new Error("ring or moon not on screen");
      expect(Math.abs(box2.x + box2.width / 2 - at.x)).toBeLessThan(12);
      expect(Math.abs(box2.y + box2.height / 2 - at.y)).toBeLessThan(12);
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "dependency-ring.png") });

      // A separate MCP client confirms the dependency without editing either memory.
      const client = await connect(KEPLER_JS, box.env, "claude-code");
      try {
        await call(client, "memory_link", { from: dependent, to: base, kind: "depends_on" });
        await expect(ring).toHaveCount(0);
      } finally {
        await client.close();
      }
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
