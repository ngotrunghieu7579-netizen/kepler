// The space's overlays at every window size (area 4, SP-5, 6, 11): 30 projects with long, CJK,
// right-to-left and emoji names (edge-seed.ts). The home legend stays between the top bar and the
// latest saves (or the dock) and scrolls inside; screenshots go to KEPLER_AUDIT_SHOTS.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import { seed } from "../e2e/seed";
import { seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, type Running, SIZES } from "./harness";

let run: Running | undefined;

test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

const rect = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }, selector);

test("the home legend stays in its column and scrolls, at every size", async () => {
  run = await launch();
  await seed(KEPLER_JS, run.box.env);
  await seedEdges(run.box.env);
  const { page } = run;
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  await expect(space).toBeAttached();
  const legend = page.getByRole("navigation", { name: "In the space" });
  await expect(legend.getByRole("button")).toHaveCount(31);

  for (const size of SIZES) {
    await run.resize(size.width, size.height);
    await page.waitForTimeout(300);
    const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const box = await rect(page, 'nav[aria-labelledby="home-legend"]');
    const latest = await rect(page, 'section[aria-labelledby="home-latest"]');
    const dock = await rect(page, 'nav[aria-label="Main"]');
    expect(box, size.name).not.toBeNull();
    if (!box) continue;
    expect(box.top, `${size.name}: under the top bar`).toBeGreaterThanOrEqual(64);
    expect(box.bottom, `${size.name}: inside the window`).toBeLessThanOrEqual(view.height);
    if (latest)
      expect(box.bottom, `${size.name}: above the latest saves`).toBeLessThanOrEqual(latest.top);
    if (latest)
      expect(latest.bottom, `${size.name}: latest inside`).toBeLessThanOrEqual(view.height);
    if (dock && latest && latest.right > dock.left)
      expect(latest.bottom, `${size.name}: latest above the dock`).toBeLessThanOrEqual(dock.top);
    await run.shot(`legend-${size.name}`);
  }

  // At the smallest size the rows scroll inside the legend: by the wheel, and to a focused row.
  await run.resize(820, 560);
  await page.waitForTimeout(300);
  const scroller = page.locator('nav[aria-labelledby="home-legend"] [data-scrolls]');
  const metrics = () =>
    scroller.evaluate((el) => ({
      top: el.scrollTop,
      height: el.scrollHeight,
      client: el.clientHeight,
    }));
  const before = await metrics();
  expect(before.height).toBeGreaterThan(before.client);
  const at = await scroller.boundingBox();
  if (!at) throw new Error("no legend");
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await metrics()).top).toBeGreaterThan(0);
  const last = legend.getByRole("button").last();
  await last.focus();
  const lastBox = await last.boundingBox();
  const scrollBox = await scroller.boundingBox();
  expect(lastBox && scrollBox).toBeTruthy();
  if (lastBox && scrollBox)
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(scrollBox.y + scrollBox.height + 1);
  // The window itself never scrolled.
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollTop,
      document.getElementById("root")?.scrollTop ?? 0,
    ]),
  ).toEqual([0, 0]);
  await run.shot("legend-820x560-scrolled");
  expect(run.errors).toEqual([]);
});

/** A 60-character CJK project name (the back end allows 100). */
const CJK_60 = "東京の旅行計画と食べ物のリスト".repeat(4);

async function createProject(env: Record<string, string>, name: string): Promise<void> {
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [KEPLER_JS, "mcp"],
      env,
      stderr: "pipe",
    }),
  );
  try {
    await client.callTool({
      name: "project_create",
      arguments: { name, description: "Long name." },
    });
    await client.callTool({
      name: "memory_save",
      arguments: {
        title: "A memory on the long name",
        body: "So it has a moon.",
        kind: "note",
        project: name,
      },
    });
  } finally {
    await client.close();
  }
}

test("hover cards stay inside the window at its edges, and a 60-character CJK name shows", async () => {
  run = await launch({ size: { width: 820, height: 560 } });
  await seed(KEPLER_JS, run.box.env);
  await seedEdges(run.box.env);
  await createProject(run.box.env, CJK_60);
  const { page } = run;
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  await expect(space.getByRole("button", { name: CJK_60, exact: true })).toBeAttached();
  await page.waitForTimeout(2500);
  const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

  // The long CJK name: cut with an ellipsis, inside the window when it has a place.
  const cjk = space.getByRole("button", { name: CJK_60, exact: true });
  await expect(cjk).toHaveAttribute("title", CJK_60);
  const cjkBox = await cjk.boundingBox();
  expect(cjkBox).not.toBeNull();
  if (cjkBox) expect(cjkBox.width).toBeLessThan(view.width / 2);
  await cjk.focus();
  await run.shot("cjk-name-820x560");
  await cjk.blur();

  // Point at the planets nearest each edge of the window: the card stays inside, under the top bar.
  const card = page.getByRole("tooltip");
  const edges = ["top", "left", "right", "bottom"] as const;
  for (const edge of edges) {
    await expect(async () => {
      const at = await page.evaluate((e) => {
        const hook = (
          window as unknown as { __keplerSpace: Record<string, (...a: number[]) => unknown> }
        ).__keplerSpace;
        const planets = hook.planets?.() as { x: number; z: number }[];
        const points = planets
          .map((p) => hook.point?.(p.x, p.z) as { x: number; y: number } | null)
          .filter(
            (p): p is { x: number; y: number } =>
              p !== null &&
              p.x > 4 &&
              p.y > 70 &&
              p.x < innerWidth - 4 &&
              p.y < innerHeight - 4 &&
              // Not under the legend or another overlay: the canvas itself is there.
              document.elementFromPoint(p.x, p.y)?.tagName === "CANVAS",
          );
        const key = (p: { x: number; y: number }) =>
          e === "top" ? p.y : e === "bottom" ? -p.y : e === "left" ? p.x : -p.x;
        return points.sort((a, b) => key(a) - key(b))[0] ?? null;
      }, edge);
      if (!at) throw new Error("no planet on screen");
      await page.mouse.move(at.x - 30, at.y + 30);
      await page.mouse.move(at.x, at.y);
      await expect(card).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 20_000 });
    const r = await card.boundingBox();
    expect(r, edge).not.toBeNull();
    if (r) {
      expect(r.y, `${edge}: under the top bar`).toBeGreaterThanOrEqual(64);
      expect(r.x, `${edge}: left`).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width, `${edge}: right`).toBeLessThanOrEqual(view.width);
      expect(r.y + r.height, `${edge}: bottom`).toBeLessThanOrEqual(view.height);
    }
    await run.shot(`hover-card-${edge}-820x560`);
    await page.mouse.move(2, view.height / 2);
  }
  expect(run.errors).toEqual([]);
});
