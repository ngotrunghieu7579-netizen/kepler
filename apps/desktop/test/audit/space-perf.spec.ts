// The space's frame cost on a large store (area 4, SP-8, 9, 12): 30 projects and 5,000 memories,
// the whole system in view and turning. Each animation frame's callback is timed from inside the
// page (the CPU the frame takes: the scene's JavaScript and the draw calls it issues), so the
// number doesn't depend on the display's refresh rate. Prints the median, the 95th percentile and
// the worst frame. `KEPLER_PERF_FRAMES` sets how many frames are timed (default 600).
import { expect, test } from "@playwright/test";
import { makeSandbox } from "../e2e/seed";
import { seedBig } from "./big-seed";
import { KEPLER_JS, launch, type Running } from "./harness";

let run: Running | undefined;

test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

test("frame cost with 30 projects and 5,000 memories", async () => {
  const box = makeSandbox();
  const started = Date.now();
  await seedBig(KEPLER_JS, box.env);
  console.log(`seeded in ${Math.round((Date.now() - started) / 1000)} s`);
  run = await launch({ box });
  const { page } = run;
  const space = page.getByRole("navigation", { name: "Space", exact: true });
  await expect(space).toBeAttached({ timeout: 60_000 });
  // The opening glide and the first label pass settle.
  await page.waitForTimeout(4000);
  const frames = Number(process.env.KEPLER_PERF_FRAMES ?? 600);
  const measure = () =>
    page.evaluate(async (count) => {
      const costs: number[] = [];
      const intervals: number[] = [];
      const real = window.requestAnimationFrame.bind(window);
      let last = 0;
      window.requestAnimationFrame = (callback) =>
        real((time) => {
          const start = performance.now();
          callback(time);
          costs.push(performance.now() - start);
          if (last) intervals.push(time - last);
          last = time;
        });
      await new Promise<void>((resolve) => {
        const check = () => (costs.length >= count ? resolve() : setTimeout(check, 100));
        check();
      });
      window.requestAnimationFrame = real;
      const stats = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        const at = (q: number) =>
          sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
        return { median: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? 0, n: sorted.length };
      };
      return { cost: stats(costs), interval: stats(intervals) };
    }, frames);
  const fmt = (s: { median: number; p95: number; max: number; n: number }) =>
    `median ${s.median.toFixed(2)} ms, p95 ${s.p95.toFixed(2)} ms, max ${s.max.toFixed(2)} ms (${s.n})`;
  const system = await measure();
  console.log(`system view, frame callback: ${fmt(system.cost)}`);
  console.log(`system view, frame interval: ${fmt(system.interval)}`);
  await run.shot("space-perf-5000");
  // The largest planet's view: its moons all shown, its list on the right.
  await page.keyboard.press("BracketRight");
  await page.waitForTimeout(3000);
  const planet = await measure();
  console.log(`planet view, frame callback: ${fmt(planet.cost)}`);
  console.log(`planet view, frame interval: ${fmt(planet.interval)}`);
  await run.shot("space-perf-5000-planet");
  // The same with the pointer resting on the space over the planet's moons: what is under it is
  // picked again every few frames (SP-20), all 5,000 moons tested each time.
  const rest = await page.evaluate(() => {
    const x = Math.round((window.innerWidth - 380) / 2);
    for (const y of [window.innerHeight / 2, window.innerHeight / 2 + 40, 200]) {
      if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return { x, y };
    }
    return null;
  });
  if (rest) {
    await page.mouse.move(rest.x, rest.y);
    const resting = await measure();
    console.log(`planet view, pointer resting, frame callback: ${fmt(resting.cost)}`);
  } else console.log("planet view, pointer resting: no empty canvas found");
  expect(system.cost.n).toBeGreaterThan(0);
});
