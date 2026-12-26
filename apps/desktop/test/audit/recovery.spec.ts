// Area 5's window proofs (G-1, G-3, G-8, G-9): the recovery screen on a database that can't be
// opened and on one a newer Kepler made, restoring a backup from it, the crash screen after the
// page's process dies, and a second start on the same data folder. Run `pnpm build` first:
//   pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts recovery.spec.ts
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Sandbox } from "../e2e/seed";
import { APP_DIR, KEPLER_JS, launch, type Running, SHOTS } from "./harness";

// better-sqlite3 as the back end resolves it (N-API, so plain Node loads it too).
type Db = {
  pragma(s: string): unknown;
  exec(s: string): void;
  close(): void;
};
const Database = createRequire(KEPLER_JS)("better-sqlite3") as new (file: string) => Db;

let run: Running | undefined;
let box: Sandbox | undefined;
test.afterEach(async () => {
  await run?.close();
  run = undefined;
  box?.remove();
  box = undefined;
});

/** A sandbox whose kepler.db the app has made (and migrated), with the app closed again. */
async function madeByTheApp(): Promise<Sandbox> {
  const first = await launch();
  await expect(first.page.getByRole("button", { name: "Settings" }).first()).toBeVisible({
    timeout: 30_000,
  });
  await first.close();
  return first.box;
}

const dbFile = (b: Sandbox) => join(b.dataDir, "kepler.db");
function dropWal(b: Sandbox): void {
  for (const s of ["-wal", "-shm"]) rmSync(`${dbFile(b)}${s}`, { force: true });
}

test("a kepler.db that can't be opened shows the recovery screen, and a backup restores it", async () => {
  box = await madeByTheApp();
  // A backup as Kepler names them, made from the app's own database.
  const db = new Database(dbFile(box));
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.pragma("journal_mode = delete");
  db.close();
  dropWal(box);
  mkdirSync(join(box.dataDir, "backups"), { recursive: true });
  const backup = join(box.dataDir, "backups", "kepler-20261201-090000-000.db");
  copyFileSync(dbFile(box), backup);
  writeFileSync(dbFile(box), "this is not a database\n".repeat(500));

  run = await launch({ box });
  const { page } = run;
  await expect(page.getByRole("heading", { name: "Kepler can't open its data file." })).toBeVisible(
    {
      timeout: 30_000,
    },
  );
  await expect(page.getByText(dbFile(box))).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open the data folder" })).toBeVisible();
  await run.shot("recovery-unreadable");

  // No restart loop: the host stays up in recovery mode, so nothing restarts.
  await page.waitForTimeout(4_000);
  expect(run.output.join("\n")).not.toMatch(/restarting/);

  await page.getByRole("button", { name: "Restore a backup" }).click();
  await expect(page.getByRole("heading", { name: "Restore a backup" })).toBeVisible();
  await run.shot("recovery-backups");
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  // The back end starts on the restored file and the app opens.
  await expect(page.getByRole("button", { name: "Settings" }).first()).toBeVisible({
    timeout: 30_000,
  });
  expect(run.errors.filter((e) => !/Chromium|GPU/i.test(e))).toEqual([]);
});

test("data a newer Kepler made shows the recovery screen, with no Restore", async () => {
  box = await madeByTheApp();
  const db = new Database(dbFile(box));
  db.pragma("user_version = 999");
  db.close();

  run = await launch({ box });
  const { page } = run;
  await expect(
    page.getByRole("heading", { name: /made by a newer version of Kepler/ }),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Restore a backup" })).toHaveCount(0);
  await run.shot("recovery-newer");
});

test("the page's process ending shows the crash screen, and Reload brings the app back", async () => {
  run = await launch();
  const { app } = run;
  await expect(run.page.getByRole("button", { name: "Settings" }).first()).toBeVisible({
    timeout: 30_000,
  });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.fromId(1)?.webContents.forcefullyCrashRenderer(),
  );
  // Playwright's page object stays "crashed" after its process ends, so the reloaded page is
  // read through main.
  const inPage = (script: string) =>
    app.evaluate(
      ({ BrowserWindow }, js) =>
        BrowserWindow.fromId(1)?.webContents.executeJavaScript(js) as Promise<unknown>,
      script,
    );
  await expect
    .poll(() => inPage("document.querySelector('h1')?.textContent ?? ''").catch(() => ""), {
      timeout: 30_000,
    })
    .toMatch(/window stopped/);
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.fromId(1)?.webContents.capturePage())?.toPNG().toString("base64"),
  );
  if (png) writeFileSync(join(SHOTS, "crash-screen.png"), Buffer.from(png, "base64"));
  await inPage(
    "[...document.querySelectorAll('button')].find((b) => b.textContent === 'Reload')?.click()",
  );
  await expect
    .poll(
      () =>
        inPage(
          "!document.querySelector('#crash-title') && (document.body.textContent ?? '').includes('Settings')",
        ).catch(() => false),
      { timeout: 30_000 },
    )
    .toBe(true);
});

test("a second start on the same data folder exits and leaves one window", async () => {
  run = await launch();
  await expect(run.page.getByRole("button", { name: "Settings" }).first()).toBeVisible({
    timeout: 30_000,
  });
  const env: Record<string, string> = { ...run.box.env };
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  const electron = createRequire(__filename)("electron") as string;
  const second = spawn(electron, [APP_DIR], { env, stdio: "ignore" });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill();
      reject(new Error("the second start did not exit"));
    }, 30_000);
    second.on("exit", (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  expect(code).toBe(0);
  expect(
    await run.app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((w) => !w.getParentWindow()).length,
    ),
  ).toBe(1);
  expect(existsSync(run.box.dataDir)).toBe(true);
});
