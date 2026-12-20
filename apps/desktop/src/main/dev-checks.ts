// Development-only harness for the scaffold's checks. Does nothing unless its env vars are set,
// and never runs in a packaged build.
//   KEPLER_CAPTURE_DIR=<dir>  first, if first-run setup is showing (a data folder that never finished it):
//                           first-run-welcome-<mode>.png and first-run-summaries-<mode>.png in light and
//                           dark, then Skip setup, which records it in the dev data's config.json, so
//                           it shows once per .dev-data folder; delete firstRunDone there to see it
//                           again. Then write light.png, dark.png (the List over the dimmed space), space-light.png
//                           and space-dark.png (the bare space, the List closed; with how many frames
//                           it drew in an idle second), settings-dark.png and a few Settings sections
//                           (settings-<section>-dark.png, and what Copy says). The app is dark only: the
//                           "-light" shots are kept as a check that Windows' light mode changes nothing;
//                           sheet-<list|sessions|projects|settings>-<mode>.png, project-page-<mode>.png
//                           and session-page-<mode>.png (the first project, and the first session
//                           that is already summarized, so no summary is queued; skipped if none),
//                           palette-<mode>.png (Ctrl+K, empty) and palette-search-<mode>.png ("cà phê");
//                           then panel-*.png: the reading panel on a memory it writes, edits,
//                           and deletes forever again. It archives and deletes only that memory: if
//                           the panel shows anything else by then, it stops and says so.
//   KEPLER_MOTION=full|reduce emulate Windows' animation setting (prefers-reduced-motion) for the
//                           checks: the page loads once more with it, then the checks run
//   KEPLER_WAIT_FOR=<text>    print "[check] saw <text> at <epoch ms>" when it appears in the window
//   KEPLER_CHECK_QUIT=1       quit when the above are done
//   KEPLER_IDLE_PROBE=1       no captures: open the space, wait 3 s, count the animation frames in the next
//                           second (stacks of who asked, and what the camera controls were doing, when
//                           there are any), then after a focus glide and after Home; print one
//                           "[probe]" line and quit. For finding a camera that keeps redrawing.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow, nativeTheme } from "electron";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let motionEmulated = false;

export async function runDevChecks(win: BrowserWindow): Promise<void> {
  if (app.isPackaged) return;
  if (process.env.KEPLER_IDLE_PROBE) return probeIdle(win);
  const captureDir = process.env.KEPLER_CAPTURE_DIR;
  const waitFor = process.env.KEPLER_WAIT_FOR;
  if (!captureDir && !waitFor) return;

  const motion = process.env.KEPLER_MOTION;
  if (motion && !motionEmulated) {
    motionEmulated = true;
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-motion", value: motion === "reduce" ? "reduce" : "no-preference" },
      ],
    });
    console.log(`[check] motion emulated: ${motion}`);
    win.webContents.reload(); // the checks run on the next load
    return;
  }

  // From the page's first load: the space loads lazily after it, so its warnings land here.
  const logged: string[] = [];
  const onConsole = (event: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
    if (event.level === "warning" || event.level === "error") logged.push(event.message);
  };
  win.webContents.on("console-message", onConsole);

  await sleep(1500); // fonts and the first list load
  console.log(`[check] ready at ${Date.now()}`);

  if (captureDir) {
    mkdirSync(captureDir, { recursive: true });
    // A window behind others repaints only some of its layers after a change, and capturePage
    // then returns a mix of old and new (a dark sheet over a light void). On top, it paints it all.
    win.setAlwaysOnTop(true);
    win.moveTop();
    // On an unattended PC Chromium may still count the window as hidden and stop its animation
    // frames, so the space draws nothing after a change and the captures come out stale.
    win.webContents.setBackgroundThrottling(false);
    try {
      await captureFirstRun(win, captureDir).catch((error) =>
        console.log(`[check] first run: failed, ${(error as Error).message}`),
      );
      const before = nativeTheme.themeSource;
      for (const mode of ["dark"] as const) {
        nativeTheme.themeSource = mode;
        await sleep(400);
        const image = await win.webContents.capturePage();
        writeFileSync(join(captureDir, `${mode}.png`), image.toPNG());
        const fonts = await win.webContents.executeJavaScript(
          `[...document.fonts].filter(f => f.status !== "unloaded").map(f => [f.family, f.style, f.weight, f.status].join(" ")).join("; ")`,
        );
        console.log(`[check] captured ${mode}; fonts: ${fonts}`);
      }
      nativeTheme.themeSource = before;

      await captureSpace(win, captureDir, logged).catch((error) =>
        console.log(`[check] space: failed, ${(error as Error).message}`),
      );
      await captureSheets(win, captureDir).catch((error) =>
        console.log(`[check] sheets: failed, ${(error as Error).message}`),
      );
      await capturePalette(win, captureDir).catch((error) =>
        console.log(`[check] palette: failed, ${(error as Error).message}`),
      );

      // Settings through the real UI: the same clicks a person would make.
      const clickDock = (label: string) =>
        win.webContents.executeJavaScript(
          `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`,
        );
      await clickDock("Settings");
      await sleep(400);
      writeFileSync(
        join(captureDir, "settings-dark.png"),
        (await win.webContents.capturePage()).toPNG(),
      );
      console.log("[check] settings: opened");
      // A few sections, each its own page, through the sheet's index: settings-<section>-dark.png.
      for (const [section, title] of [
        ["graphics", "Graphics quality"],
        ["summaries", "Summaries"],
        ["background-work", "Background work"],
        ["search-model", "Search model"],
        ["agents", "Connected agents"],
        ["desktop-instructions", "Claude Desktop instructions"],
        ["ignored-folders", "Ignored folders"],
        ["import", "Import history"],
        ["data-folder", "Data folder"],
        ["backup", "Backup"],
        ["outbound", "What leaves this PC"],
        ["updates", "Updates"],
        ["about", "About"],
      ]) {
        await win.webContents.executeJavaScript(
          `[...document.querySelectorAll('nav[aria-label="Settings sections"] button')].find((b) => b.textContent === ${JSON.stringify(title)})?.click()`,
        );
        await sleep(700);
        writeFileSync(
          join(captureDir, `settings-${section}-dark.png`),
          (await win.webContents.capturePage()).toPNG(),
        );
      }
      // Copy, as a click from the person (user gesture), then what the section says. Each section
      // is its own page, so open that one first.
      const copied = await win.webContents.executeJavaScript(
        `(async () => {
        [...document.querySelectorAll('nav[aria-label="Settings sections"] button')].find((b) => b.textContent === "Claude Desktop instructions")?.click();
        await new Promise((r) => setTimeout(r, 300));
        const section = document.getElementById("settings-desktop-instructions");
        [...section.querySelectorAll("button")].find((b) => b.textContent === "Copy")?.click();
        await new Promise((r) => setTimeout(r, 300));
        return section.querySelector('[role="status"]')?.textContent || section.querySelector('[role="alert"]')?.textContent || "nothing";
      })()`,
        true,
      );
      console.log(`[check] settings: Copy says "${copied}", focused=${win.isFocused()}`);
      await clickDock("List");
      await capturePanel(win, captureDir).catch((error) =>
        console.log(`[check] panel: failed, ${(error as Error).message}`),
      );
    } finally {
      win.setAlwaysOnTop(false);
      win.webContents.setBackgroundThrottling(true);
    }
  }

  if (waitFor) {
    const needle = JSON.stringify(waitFor);
    for (let i = 0; i < 600; i++) {
      const seen = await win.webContents.executeJavaScript(
        `document.body.innerText.includes(${needle})`,
      );
      if (seen) {
        console.log(`[check] saw ${needle} at ${Date.now()}`);
        break;
      }
      await sleep(50);
    }
  }

  if (process.env.KEPLER_CHECK_QUIT) app.quit();
}

/**
 * First-run setup, if it is showing: each of its four steps (the welcome over the live space, then
 * Connect your AI apps with the Claude Code summaries line, Make it smarter, You're all set), then
 * Show me around and the tour's first two stops, then the Get started card once the tour is closed,
 * so the captures after it show what they were written for. It never clicks Connect or a switch on
 * Make it smarter: those would write Claude's real config, download the model or start the real
 * `claude`. The summaries line runs `claude auth status`, which sends no request. Show me around
 * records setup as done in this data folder, as Skip setup did before.
 */
async function captureFirstRun(win: BrowserWindow, dir: string): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const heading = () =>
    js<string>(`document.querySelector('[role="dialog"] h1')?.textContent ?? ""`);
  /** Clicks the button with this text (or aria-label) inside a dialog. */
  const press = (label: string) =>
    js<boolean>(
      `(() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((e) => e.textContent.trim() === ${JSON.stringify(label)} || e.getAttribute("aria-label") === ${JSON.stringify(label)}); if (b) b.click(); return !!b; })()`,
    );
  /** Waits (up to `ms`) until the first dialog's h1 says `title`. */
  const waitForHeading = async (title: string, ms = 3_000) => {
    for (let i = 0; i < ms / 50 && (await heading()) !== title; i++) await sleep(50);
    return (await heading()) === title;
  };
  if ((await heading()) !== "One shared memory for your AI apps") {
    console.log("[check] first run: not showing (this data folder already recorded it)");
    return;
  }
  const before = nativeTheme.themeSource;
  const shoot = async (name: string) => {
    for (const mode of ["dark"] as const) {
      nativeTheme.themeSource = mode;
      await sleep(400);
      win.webContents.invalidate();
      await sleep(200);
      writeFileSync(
        join(dir, `${name}-${mode}.png`),
        (await win.webContents.capturePage()).toPNG(),
      );
      console.log(`[check] captured ${name}-${mode}`);
    }
  };
  // The welcome: let the space draw and the spotlight settle on the sun, then the second beat.
  await sleep(1_500);
  await shoot("first-run-welcome");
  await js(
    `[...document.querySelectorAll('[aria-label="How the space works"] button')][1]?.click()`,
  );
  await sleep(900);
  await shoot("first-run-welcome-planets");

  await press("Get started");
  if (!(await waitForHeading("Connect your AI apps"))) {
    console.log(`[check] first run: Get started went to "${await heading()}"`);
    return;
  }
  // Wait (up to 12 s) for the checks to answer: "Checking your agents…" and "Checking
  // whether Claude Code can write…" go away.
  for (
    let i = 0;
    i < 240 &&
    (await js<boolean>(
      `/Checking (your agents|whether Claude Code)/.test(document.querySelector('[role="dialog"]')?.textContent ?? "")`,
    ));
    i++
  ) {
    await sleep(50);
  }
  console.log(
    `[check] first run: ${await heading()}: ${await js<string>(`document.querySelector('[data-testid="summaries-line"]')?.textContent ?? "(no summaries line)"`)}`,
  );
  await shoot("first-run-connect");

  await press("Next");
  if (await waitForHeading("Make it smarter")) {
    // The import row copies the transcripts and counts them first (nothing is queued).
    for (
      let i = 0;
      i < 160 &&
      (await js<boolean>(
        `/Counting your Claude Code sessions/.test(document.querySelector('[role="dialog"]')?.textContent ?? "")`,
      ));
      i++
    ) {
      await sleep(50);
    }
    await shoot("first-run-smarter");
  }
  await press("Next");
  if (await waitForHeading("You're all set")) await shoot("first-run-done");
  nativeTheme.themeSource = before;

  await press("Show me around");
  for (let i = 0; i < 60 && !(await js<boolean>(`!!document.querySelector("[data-tour]")`)); i++)
    await sleep(50);
  console.log(
    `[check] first run: ended, tour showing=${await js<boolean>(`!!document.querySelector("[data-tour]")`)}`,
  );
  await sleep(900);
  await shoot("tour-1");
  await press("Next");
  await sleep(900);
  await shoot("tour-2");
  await press("Close the tour");
  for (let i = 0; i < 40 && (await js<boolean>(`!!document.querySelector("[data-tour]")`)); i++)
    await sleep(50);
  await sleep(600);
  if (await js<boolean>(`!!document.querySelector("[data-get-started]:not([data-hidden])")`))
    await shoot("checklist");
  else console.log("[check] first run: no Get started card showing after the tour");
  const closed = await js<boolean>(`!document.querySelector('[role="dialog"]')`);
  console.log(`[check] first run: done, closed=${closed}`);
}

/**
 * The bare space: the List closed through the dock's Space button, after the opening, in light and
 * dark; then how many frames it asks for in a second with no input (on-demand frames: expect 0),
 * and any warning or error the page logged (a CSP refusal, three.js). Opens the List again.
 */
async function captureSpace(win: BrowserWindow, dir: string, logged: string[]): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  /** requestAnimationFrame calls in the next `ms`: fiber's loop asks for one per frame it draws. */
  const framesIn = (ms: number) =>
    js<number>(`new Promise((done) => {
      const raf = window.requestAnimationFrame;
      let n = 0;
      window.requestAnimationFrame = (cb) => { n++; return raf(cb); };
      setTimeout(() => { window.requestAnimationFrame = raf; done(n); }, ${ms});
    })`);
  const before = nativeTheme.themeSource;
  const hasCanvas = await js<boolean>(`!!document.querySelector("canvas")`);
  const reduced = await js<boolean>(`matchMedia("(prefers-reduced-motion: reduce)").matches`);
  console.log(`[check] space: canvas=${hasCanvas}, reduced motion=${reduced}`);

  nativeTheme.themeSource = "light";
  await sleep(300);
  // The opening glides about 70 frames over 1.2 s; a cut would draw 2 or 3.
  const opening = framesIn(1600);
  await js(
    `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith("Space"))?.click()`,
  );
  console.log(`[check] space: frames during the opening: ${await opening}`);
  await sleep(200);
  console.log(`[check] space: frames in an idle second after the opening: ${await framesIn(1000)}`);
  win.webContents.invalidate();
  await sleep(250);
  writeFileSync(join(dir, "space-light.png"), (await win.webContents.capturePage()).toPNG());
  console.log("[check] captured space-light");

  // A theme change re-reads the tokens and draws once.
  const counting = framesIn(1000);
  nativeTheme.themeSource = "dark";
  console.log(`[check] space: frames in the second of a theme change: ${await counting}`);
  win.webContents.invalidate();
  await sleep(250);
  writeFileSync(join(dir, "space-dark.png"), (await win.webContents.capturePage()).toPNG());
  console.log("[check] captured space-dark");

  // Real input: one wheel step over the space zooms, then the frames stop again.
  const [w, h] = win.getContentSize();
  win.webContents.sendInputEvent({
    type: "mouseWheel",
    x: Math.round((w ?? 800) / 2),
    y: Math.round((h ?? 600) / 3),
    deltaY: -120,
  });
  const perSecond: number[] = [];
  for (let i = 0; i < 6; i++) perSecond.push(await framesIn(1000));
  console.log(`[check] space: frames each second after a wheel step: ${perSecond.join(", ")}`);

  await checkMoons(win, dir, js, framesIn);
  await checkFocus(win, dir, js, framesIn).catch((error) =>
    console.log(`[check] focus: failed, ${(error as Error).message}`),
  );
  await checkQuality(win, js, framesIn);
  await checkShadowTiers(win, dir, js, framesIn);

  nativeTheme.themeSource = before;
  await js(
    `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith("List"))?.click()`,
  );
  await sleep(300);
  console.log(
    `[check] space: page warnings and errors: ${logged.length ? logged.join(" | ") : "none"}`,
  );
}

/**
 * The moons and labels in the real space, on the populated data folder: the camera at four
 * distances (`moons-<distance>.png`, with how many moons, titles and planet names are shown and the
 * frames drawn in an idle second), then a real pointer over a moon (hover: its title), a right click
 * (the moon menu), Esc, a left click (the reading panel) and a click on empty space (it closes).
 * Skips itself if the space has no moons.
 */
async function checkMoons(
  win: BrowserWindow,
  dir: string,
  js: <T>(code: string) => Promise<T>,
  framesIn: (ms: number) => Promise<number>,
): Promise<void> {
  const labels = () =>
    js<string>(`(() => {
      const nav = document.querySelector('nav[aria-label="Space"]');
      if (!nav) return "no labels";
      const planets = [...nav.querySelectorAll("button")].filter((b) => !b.hasAttribute("data-hidden")).map((b) => b.textContent);
      const titles = [...nav.querySelectorAll("span")].map((s) => s.textContent);
      return JSON.stringify({ planets, titles });
    })()`);
  const sceneMoons = await js<number>(`window.__keplerSpace?.moons?.().length ?? 0`);
  console.log(`[check] moons: the scene has ${sceneMoons} moons`);
  const place = (distance: number) => js(`window.__keplerSpace?.place?.(${distance})`);
  for (const distance of [46, 26, 16, 9]) {
    await place(distance);
    await sleep(700);
    console.log(
      `[check] moons: distance ${distance}: frames in an idle second ${await framesIn(1000)}; labels ${await labels()}`,
    );
    await shootTo(win, dir, `moons-${distance}`);
  }

  // A real pointer over a moon, at the closest distance, where its planet is near.
  const target = await js<{ x: number; y: number; title: string } | null>(`(async () => {
    const moons = window.__keplerSpace?.moons?.() ?? [];
    const onScreen = moons
      .map((m) => ({ m, p: window.__keplerSpace.point(m.x, m.z) }))
      .filter((c) => c.p && c.p.x > 80 && c.p.x < window.innerWidth - 480 && c.p.y > 120 && c.p.y < window.innerHeight - 140);
    const first = onScreen[0];
    return first ? { x: first.p.x, y: first.p.y, title: first.m.title } : null;
  })()`).catch(() => null);
  if (!target) {
    console.log(
      "[check] moons: no moon on screen to point at (none in the scene, or none in view)",
    );
    return;
  }
  const at = { x: Math.round(target.x), y: Math.round(target.y) };
  win.webContents.sendInputEvent({ type: "mouseMove", ...at });
  await sleep(150);
  win.webContents.sendInputEvent({ type: "mouseMove", x: at.x + 1, y: at.y });
  await sleep(500);
  console.log(`[check] moons: hovering "${target.title}": labels ${await labels()}`);
  await shootTo(win, dir, "moons-hover");
  win.webContents.sendInputEvent({ type: "mouseDown", ...at, button: "right", clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", ...at, button: "right", clickCount: 1 });
  await sleep(500);
  console.log(
    `[check] moons: right click: menu items ${await js<string>(`JSON.stringify([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent))`)}`,
  );
  await shootTo(win, dir, "moons-menu");
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await sleep(300);
  win.webContents.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
  await sleep(800);
  console.log(
    `[check] moons: left click: panel ${await js<string>(`!!document.querySelector('aside[aria-label="Memory"]')`)}`,
  );
  await shootTo(win, dir, "moons-selected");
  win.webContents.sendInputEvent({ type: "mouseMove", x: 90, y: 160 });
  await sleep(150);
  win.webContents.sendInputEvent({
    type: "mouseDown",
    x: 90,
    y: 160,
    button: "left",
    clickCount: 1,
  });
  win.webContents.sendInputEvent({ type: "mouseUp", x: 90, y: 160, button: "left", clickCount: 1 });
  await sleep(600);
  console.log(
    `[check] moons: click on empty space: panel ${await js<string>(`!!document.querySelector('aside[aria-label="Memory"]')`)}; idle frames ${await framesIn(1000)}`,
  );
  await place(46);
  await sleep(500);
}

/**
 * Graphics quality in the real space: the pixel ratio it draws at, what Settings says Auto is
 * using, and that picking Low in Settings changes the ratio at once (no restart) and the frames
 * still stop afterwards. Puts the stored setting back as it was.
 */
async function checkQuality(
  win: BrowserWindow,
  js: <T>(code: string) => Promise<T>,
  framesIn: (ms: number) => Promise<number>,
): Promise<void> {
  const ratio = () =>
    js<number>(
      `(() => { const c = document.querySelector("canvas"); return c.width / c.clientWidth; })()`,
    );
  const pick = (value: string) =>
    js(`document.querySelector('input[name="graphics-quality"][value="${value}"]').click()`);
  const dock = (label: string) =>
    js(
      `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))?.click()`,
    );
  const says = () =>
    js<string>(
      `document.querySelector('#settings-graphics [role="status"]')?.textContent ?? "(no status line)"`,
    );
  console.log(
    `[check] quality: window devicePixelRatio ${await js<number>("devicePixelRatio")}, canvas pixel ratio before Settings ${(await ratio()).toFixed(2)}`,
  );
  await dock("Settings");
  await sleep(400);
  const stored = await js<string>(
    `document.querySelector('input[name="graphics-quality"]:checked')?.value ?? "none"`,
  );
  console.log(`[check] quality: stored setting ${stored}; Settings says "${await says()}"`);
  await pick("low");
  await sleep(600);
  console.log(
    `[check] quality: after picking Low, canvas pixel ratio ${(await ratio()).toFixed(2)}; Settings says "${await says()}"; frames in the next idle second ${await framesIn(1000)}`,
  );
  await pick("high");
  await sleep(600);
  console.log(
    `[check] quality: after picking High, canvas pixel ratio ${(await ratio()).toFixed(2)}`,
  );
  if (stored !== "none") await pick(stored);
  await sleep(400);
  console.log(`[check] quality: restored ${stored}; Settings says "${await says()}"`);
  win.webContents.invalidate();
  await dock("Space");
  await sleep(300);
}

/**
 * The shadow tiers (space spec §11): for High, Balanced and Low, the space in dark
 * (`space-<tier>-dark.png`; Kepler is going dark only) and the frames it asks for in an idle second
 * after the tier changed (shadows are drawn once, so expect 0). Puts the stored setting back.
 */
async function checkShadowTiers(
  win: BrowserWindow,
  dir: string,
  js: <T>(code: string) => Promise<T>,
  framesIn: (ms: number) => Promise<number>,
): Promise<void> {
  const dock = (label: string) =>
    js(
      `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))?.click()`,
    );
  const pick = (value: string) =>
    js(`document.querySelector('input[name="graphics-quality"][value="${value}"]').click()`);
  const before = nativeTheme.themeSource;
  await dock("Settings");
  await sleep(400);
  const stored = await js<string>(
    `document.querySelector('input[name="graphics-quality"]:checked')?.value ?? "none"`,
  );
  for (const tier of ["high", "balanced", "low"]) {
    await dock("Settings");
    await sleep(300);
    await pick(tier);
    await sleep(300);
    await dock("Space");
    for (const mode of ["dark"] as const) {
      nativeTheme.themeSource = mode;
      // The maps of a new texture size load, then the shadows are drawn once.
      await sleep(1500);
      console.log(
        `[check] shadows: ${tier} ${mode}: frames in an idle second ${await framesIn(1000)}`,
      );
      await shootTo(win, dir, `space-${tier}-${mode}`);
    }
  }
  await dock("Settings");
  await sleep(300);
  if (stored !== "none") await pick(stored);
  await sleep(300);
  await dock("Space");
  nativeTheme.themeSource = before;
  await sleep(300);
}

/** Repaints the whole window, then writes it to `<dir>/<name>.png`. */
async function shootTo(win: BrowserWindow, dir: string, name: string): Promise<void> {
  win.webContents.invalidate();
  await sleep(250);
  writeFileSync(join(dir, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  console.log(`[check] captured ${name}`);
}

/** The same shot in light and in dark: `<name>-light.png` and `<name>-dark.png`. */
async function shootBoth(win: BrowserWindow, dir: string, name: string): Promise<void> {
  for (const mode of ["light", "dark"] as const) {
    nativeTheme.themeSource = mode;
    await sleep(400);
    await shootTo(win, dir, `${name}-${mode}`);
  }
}

/**
 * Each sheet from the dock, in light and dark, the first project's page, and the page of the first
 * session that is already summarized. Ends on the List. Opening a session that isn't summarized
 * would queue its summary (getSession in the back end), a Claude run, so only a summarized one is
 * opened: a row shows a summary state only when it is not summarized (SessionsSheet.tsx).
 * Opening pages writes nothing else.
 */
async function captureSheets(win: BrowserWindow, dir: string): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const dock = (label: string) =>
    js(
      `[...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))?.click()`,
    );
  const before = nativeTheme.themeSource;
  for (const [label, name] of [
    ["List", "list"],
    ["Sessions", "sessions"],
    ["Projects", "projects"],
    ["Settings", "settings"],
  ] as const) {
    await dock(label);
    await sleep(600);
    await shootBoth(win, dir, `sheet-${name}`);
  }

  await dock("Projects");
  await sleep(400);
  // Expand the first project, then enter its page.
  const project = await js<boolean>(
    `(() => { const b = document.querySelector('ul[aria-label="Projects"] > li:first-child button[aria-expanded]'); if (b) b.click(); return !!b; })()`,
  );
  if (project) {
    await sleep(200);
    await js(
      `document.querySelector('ul[aria-label="Projects"] > li:first-child [aria-hidden="false"] button')?.click()`,
    );
    await sleep(600);
    await shootBoth(win, dir, "project-page");
  } else console.log("[check] sheets: no project to open");

  await dock("Sessions");
  await sleep(400);
  // A session row (it has a time; a fold has none) with no summary status (data-status): summarized.
  // A click only chooses a row; a double-click opens it.
  const session = await js<boolean>(
    `(() => { const o = [...document.querySelectorAll('main [role="option"]')].find((r) => r.querySelector("time") && !r.querySelector("[data-status]")); if (o) o.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); return !!o; })()`,
  );
  if (session) {
    await sleep(600);
    await shootBoth(win, dir, "session-page");
  } else
    console.log(
      "[check] sheets: no summarized session in view; skipped session-page (opening another would queue a summary)",
    );

  nativeTheme.themeSource = before;
  await dock("List");
  await sleep(300);
}

/**
 * Ctrl+K over the List: empty (the commands and settings it offers), then searching "cà phê",
 * in light and dark. The key goes to the window's one listener (useShortcuts), as a real press
 * would; Esc closes it again.
 */
async function capturePalette(win: BrowserWindow, dir: string): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const press = (init: string) =>
    js(`window.dispatchEvent(new KeyboardEvent("keydown", { ${init}, bubbles: true }))`);
  const before = nativeTheme.themeSource;
  await press(`key: "k", ctrlKey: true`);
  await sleep(400);
  const open = await js<boolean>(
    `!!document.querySelector('[role="dialog"][aria-label="Search everything"]')`,
  );
  if (!open) {
    console.log("[check] palette: Ctrl+K didn't open it");
    return;
  }
  await shootBoth(win, dir, "palette");
  await js(`document.querySelector('[role="combobox"]').focus()`);
  win.webContents.insertText("cà phê");
  await sleep(800); // the 120 ms debounce and the search
  await shootBoth(win, dir, "palette-search");
  const results = await js<string>(
    `document.querySelector('[role="dialog"] [role="status"]')?.textContent ?? ""`,
  );
  console.log(`[check] palette: "cà phê" says "${results}"`);
  await press(`key: "Escape"`);
  await sleep(200);
  nativeTheme.themeSource = before;
}

/**
 * The reading panel through the real UI: New memory, type, Save (read mode), Edit, Save again,
 * History with Compare open; in light and dark. Then Archive and Delete forever, so the dev data
 * is as it was. Runs only on a development build, whose data folder is never the real one, and
 * only on the memory it wrote: before Archive and before Delete forever it checks that the panel
 * still shows that memory (its title and the line it added), and stops if not.
 */
async function capturePanel(win: BrowserWindow, dir: string): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const clickButton = (name: string, within = "aside") =>
    js<boolean>(
      `(() => { const b = [...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} [role=menuitem]`)})]
        .find((e) => e.getAttribute("aria-label") === ${JSON.stringify(name)} || e.textContent.trim() === ${JSON.stringify(name)} || e.firstChild?.textContent?.trim() === ${JSON.stringify(name)});
        if (b) b.click(); return !!b; })()`,
    );
  /** Waits (up to 3 s) until the page says `code` is true. */
  const until = async (code: string) => {
    for (let i = 0; i < 60 && !(await js<boolean>(code)); i++) await sleep(50);
  };
  const shoot = (name: string) => shootTo(win, dir, name);
  const before = nativeTheme.themeSource;
  const title = "Memento dev check: cà phê sữa đá in the morning";
  const added = "Less ice since December.";
  /** The panel shows the memory this check wrote, in read mode: its title and its edit. */
  const showsOwn = () =>
    js<boolean>(
      `(() => { const a = document.querySelector("aside"); return !!a && [...a.querySelectorAll("h1, h2")].some((h) => h.textContent.trim() === ${JSON.stringify(title)}) && a.textContent.includes(${JSON.stringify(added)}); })()`,
    );

  nativeTheme.themeSource = "light";
  await clickButton("New memory", "nav");
  await sleep(400);
  win.webContents.insertText(title);
  // A new memory is its own page (2026-12-11): a sheet, not the panel.
  await js(`document.querySelector("main textarea").focus()`);
  win.webContents.insertText(
    "One cà phê sữa đá before work ☕, strong, with condensed milk. 👨‍👩‍👧 Weekends: at the café by the lake.",
  );
  await sleep(200);
  await shoot("new-memory-page");
  await clickButton("Save", "main");
  await sleep(600);
  if (await clickButton("Save as new", "main")) await sleep(600);
  await shoot("panel-light");
  nativeTheme.themeSource = "dark";
  await sleep(400);
  await shoot("panel-dark");

  await clickButton("Edit");
  await sleep(300);
  win.webContents.insertText(` ${added}`);
  await js(`document.querySelector("aside input[placeholder^='Why']").focus()`);
  win.webContents.insertText("Less ice now");
  await sleep(200);
  await shoot("panel-edit-dark");
  await clickButton("Save");
  await sleep(600);
  await clickButton("History");
  await sleep(500);
  await clickButton("Compare");
  await sleep(300);
  await shoot("panel-history-dark");
  nativeTheme.themeSource = "light";
  await sleep(400);
  await shoot("panel-history-light");

  // Leave the dev data as it was, touching nothing but the memory written above.
  await clickButton("Back to the memory");
  await sleep(300);
  if (!(await showsOwn())) {
    nativeTheme.themeSource = before;
    console.log(
      "[check] panel: the panel doesn't show the check's own memory; left everything as it is",
    );
    return;
  }
  await clickButton("More actions");
  await clickButton("Archive");
  await until(`document.querySelector("aside")?.textContent.includes("Archived.")`);
  if (!(await showsOwn())) {
    nativeTheme.themeSource = before;
    console.log("[check] panel: after Archive the panel shows another memory; deleted nothing");
    return;
  }
  await clickButton("More actions");
  await clickButton("Delete forever");
  await sleep(200);
  await shoot("panel-delete-light");
  await clickButton("Delete forever", "[role=alertdialog]");
  await sleep(600);
  const closed = await js<boolean>(`!document.querySelector("aside")`);
  console.log(`[check] panel: deleted the check memory, panel closed=${closed}`);
  nativeTheme.themeSource = before;
}

type Js = <T>(code: string) => Promise<T>;

const press = (win: BrowserWindow, keyCode: string) => {
  win.webContents.sendInputEvent({ type: "keyDown", keyCode });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode });
};

const click = (
  win: BrowserWindow,
  at: { x: number; y: number },
  button: "left" | "right" = "left",
) => {
  win.webContents.sendInputEvent({ type: "mouseMove", ...at });
  win.webContents.sendInputEvent({ type: "mouseDown", ...at, button, clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", ...at, button, clickCount: 1 });
};

/**
 * Focus and navigation in the real space: the camera, in real input. A planet's label, the sun's
 * label, a click on a planet in the scene, `]`, `[` and Home, a click on a moon (the panel opens and
 * the moon sits in the room it leaves), Esc stepping back out. After each glide the frames in an idle
 * second must be 0. Writes focus-*.png. Skips itself if the scene has no planets.
 */
async function checkFocus(
  win: BrowserWindow,
  dir: string,
  js: Js,
  framesIn: (ms: number) => Promise<number>,
) {
  const state = () =>
    js<{ at: number[]; distance: number } | null>(`(() => {
      const d = window.__keplerSpace?.diagnose?.();
      return d ? { at: d.at, distance: Math.round(d.distance * 100) / 100 } : null;
    })()`);
  const round = (v: number[] | undefined) =>
    (v ?? []).map((n) => Math.round(n * 10) / 10).join(",");
  const report = async (what: string) => {
    await sleep(1100);
    const now = await state();
    const frames = await framesIn(1000);
    console.log(
      `[check] focus: ${what}: looking at ${round(now?.at)} from ${now?.distance}; idle frames ${frames}`,
    );
  };
  const planets = await js<{ id: string; name: string; x: number; z: number; radius: number }[]>(
    `window.__keplerSpace?.planets?.() ?? []`,
  );
  if (planets.length === 0) {
    console.log("[check] focus: no planets in the scene, skipped");
    return;
  }
  const [w] = win.getContentSize();
  const planetLabel = (name: string) =>
    js<boolean>(`(() => {
      const b = [...document.querySelectorAll('nav[aria-label="Space"] button')].find((x) => x.getAttribute("aria-label") === ${JSON.stringify(name)});
      b?.click();
      return !!b;
    })()`);

  await js(`window.__keplerSpace.place(46)`);
  await sleep(500);
  const big = [...planets].sort((a, b) => b.radius - a.radius)[0];
  if (!big) return;
  console.log(`[check] focus: clicking the label of "${big.name}" (radius ${big.radius})`);
  await planetLabel(big.name);
  await report("planet label");
  await shootTo(win, dir, "focus-planet");

  await planetLabel("About me");
  await report("sun label");
  await shootTo(win, dir, "focus-sun");

  press(win, "Home");
  await report("Home");
  await shootTo(win, dir, "focus-home");

  // A click on a planet in the scene itself.
  const spot = await js<{ x: number; y: number } | null>(
    `window.__keplerSpace.point(${planets[planets.length - 1]?.x}, ${planets[planets.length - 1]?.z})`,
  );
  if (spot) {
    click(win, { x: Math.round(spot.x), y: Math.round(spot.y) });
    await report(`click on "${planets[planets.length - 1]?.name}" in the scene`);
  }
  press(win, "]");
  await report("]");
  press(win, "[");
  await report("[");
  press(win, "Escape");
  await report("Esc from a planet");

  // A moon: focus its planet, click it, the panel opens and the moon sits in the room it leaves.
  await planetLabel(big.name);
  await sleep(1000);
  const moon = await js<{ x: number; y: number; title: string } | null>(`(() => {
    const planet = window.__keplerSpace.planets().find((p) => p.name === ${JSON.stringify(big.name)});
    const moons = window.__keplerSpace.moons()
      .filter((m) => Math.hypot(m.x - planet.x, m.z - planet.z) < planet.radius * 6)
      .map((m) => ({ m, p: window.__keplerSpace.point(m.x, m.z) }))
      .filter((c) => c.p && c.p.x > 80 && c.p.x < window.innerWidth - 480 && c.p.y > 120 && c.p.y < window.innerHeight - 140);
    return moons[0] ? { x: moons[0].p.x, y: moons[0].p.y, title: moons[0].m.title } : null;
  })()`);
  if (!moon) {
    console.log("[check] focus: no moon on screen to click");
  } else {
    click(win, { x: Math.round(moon.x), y: Math.round(moon.y) });
    await report(`click on the moon "${moon.title}"`);
    const where = await js<{ x: number; panelLeft: number } | null>(`(() => {
      const m = window.__keplerSpace.moons().find((m) => m.title === ${JSON.stringify(moon.title)});
      const p = m && window.__keplerSpace.point(m.x, m.z);
      const panel = document.querySelector('aside[aria-label="Memory"]');
      return p && panel ? { x: Math.round(p.x), panelLeft: Math.round(panel.getBoundingClientRect().left) } : null;
    })()`);
    console.log(
      `[check] focus: the moon is at x=${where?.x} of ${w}, the panel starts at x=${where?.panelLeft}; the room it leaves is middle ${where ? Math.round(where.panelLeft / 2) : "?"}`,
    );
    await shootTo(win, dir, "focus-moon");
    press(win, "Escape");
    await report("Esc closes the panel and goes back to the planet");
    press(win, "Escape");
    await report("Esc steps out to the system");
  }
  press(win, "Home");
  await report("Home again");
}

/**
 * The idle probe (KEPLER_IDLE_PROBE): opens the space the way a person does (the dock's Space
 * button, after the List), waits for the opening to end, and counts the frames asked for in a
 * second, with who asked and what the camera controls were doing. Again after a focus glide and
 * after Home. One "[probe]" JSON line, then it quits.
 */
async function probeIdle(win: BrowserWindow): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const measure = (ms: number) =>
    js<{ frames: number; stacks: Record<string, number> }>(`new Promise((done) => {
      const raf = window.requestAnimationFrame;
      const stacks = {};
      let frames = 0;
      window.requestAnimationFrame = (cb) => {
        frames++;
        const key = (new Error().stack || "").split(String.fromCharCode(10)).slice(2, 5).map((l) => l.trim().split("/").pop()).join(" < ");
        stacks[key] = (stacks[key] || 0) + 1;
        return raf(cb);
      };
      setTimeout(() => { window.requestAnimationFrame = raf; done({ frames, stacks }); }, ${ms});
    })`);
  const out: Record<string, unknown> = {};
  try {
    await sleep(1500);
    await js(
      `[...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith("Space"))?.click()`,
    );
    await sleep(3000);
    const diag = () => js<unknown>(`window.__keplerSpace?.diagnose?.() ?? null`);
    out.open = await measure(1000);
    out.openDiag = await diag();
    const label = await js<string | null>(`(() => {
      const b = [...document.querySelectorAll('nav[aria-label="Space"] button')].find((x) => x.getAttribute("aria-label") !== "About me");
      b?.click();
      return b?.getAttribute("aria-label") ?? null;
    })()`);
    out.label = label;
    await sleep(2000);
    out.focus = await measure(1000);
    out.focusDiag = await diag();
    press(win, "Home");
    await sleep(2000);
    out.home = await measure(1000);
    out.homeDiag = await diag();
  } catch (error) {
    out.error = (error as Error).message;
  }
  console.log(`[probe] ${JSON.stringify(out)}`);
  app.quit();
}
