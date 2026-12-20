import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { call, connect, makeSandbox, seed } from "./seed";

test("a delayed review persists in Kepler until the user records a reason", async () => {
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  try {
    await seed(join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js"), box.env);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [appDir],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      const db = new DatabaseSync(join(box.dataDir, "kepler.db"));
      try {
        db.exec(`insert into meta(key,value) values('conflict_model','multi');
 insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
 select 'sample',min(id),max(id),1,1,'multi',0.98,0.92,1,'2026-12-15T12:00:00Z'
 from (select id from memory where project_id is null and kind='preference' order by title limit 2)`);
      } finally {
        db.close();
      }
      const alert = page.getByRole("button", { name: "1 conflict to review" });
      await alert.click();
      await expect(page.getByText("Possible conflict", { exact: true })).toBeVisible();
      await expect(page.locator("article h3")).toHaveCount(2);
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "possible.png") });
      await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption("confirm");
      await expect(page.getByRole("button", { name: "Save decision" })).toBeDisabled();
      await page
        .getByRole("textbox", { name: "Reason", exact: true })
        .fill("Check with the project owner");
      // Simulate another report arriving while the user is typing a reason.
      const later = new DatabaseSync(join(box.dataDir, "kepler.db"));
      try {
        later.exec(`insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
         select 'later',min(id),max(id),1,1,'multi',0.99,0.96,1,'2026-12-16T12:00:00Z'
         from (select id from memory where project_id is null and kind='preference' order by title desc limit 2)`);
        await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
        await expect(page.getByRole("textbox", { name: "Reason", exact: true })).toHaveValue(
          "Check with the project owner",
        );
        later.exec("delete from conflict_review where id='later'");
      } finally {
        later.close();
      }
      await page.getByRole("button", { name: "Save decision" }).click();
      await expect(page.getByText("Confirmed conflict", { exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption("context");
      await page.getByRole("textbox", { name: "Reason", exact: true }).fill("Different contexts");
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "conflicts.png") });
      await page.getByRole("button", { name: "Save decision" }).click();
      await expect(page.getByText("No open conflicts.")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Review memory conflicts" })).toBeVisible();
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});

test("two MCP clients, real local embeddings and NLI, desktop decision and later retrieval", async () => {
  const cache = process.env.KEPLER_TEST_NLI_CACHE;
  test.skip(!cache, "Supply a local model cache to run this offline test.");
  if (!cache) return;
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  const cli = join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js");
  try {
    for (const name of [
      "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
      "MoritzLaurer/mDeBERTa-v3-base-mnli-xnli",
    ]) {
      const dir = join(box.dataDir, "models", name);
      mkdirSync(join(dir, "onnx"), { recursive: true });
      for (const file of [
        "config.json",
        "tokenizer.json",
        "tokenizer_config.json",
        "onnx/model_quantized.onnx",
      ]) {
        copyFileSync(join(cache, "models", name, file), join(dir, file));
      }
    }
    const first = await connect(cli, { ...box.env, KEPLER_CLIENT: "codex" }, "codex");
    const second = await connect(cli, box.env, "claude-code");
    try {
      const save = (client: typeof first, claim: string) =>
        call(client, "memory_save", {
          title: claim,
          body: claim,
          kind: "decision",
          force: true,
        }) as Promise<{ memory: { id: string } }>;
      const [a] = await Promise.all([
        save(first, "Backups are encrypted."),
        save(second, "Backups are not encrypted."),
      ]);
      const app = await _electron.launch({
        executablePath: createRequire(__filename)("electron") as string,
        args: [appDir],
        env: box.env,
      });
      try {
        const page = await app.firstWindow();
        await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible({
          timeout: 60000,
        });
        await page
          .getByRole("navigation", { name: "Main" })
          .getByRole("button", { name: "Settings" })
          .click();
        await page.getByRole("button", { name: "Conflict detection", exact: true }).click();
        await page.getByRole("button", { name: "Turn on", exact: true }).click();
        await expect(page.getByRole("button", { name: "Turn off", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        const alert = page.getByRole("button", { name: "1 conflict to review" });
        await expect(alert).toBeVisible({ timeout: 90000 });
        expect(await call(first, "memory_get", { id: a.memory.id })).toHaveProperty("reviews");
        if (process.env.KEPLER_SHOTS)
          await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "widget.png") });
        await alert.click();
        const dialog = page.getByRole("dialog", { name: "Memory conflicts" });
        await expect(dialog.getByRole("heading", { name: /Backups are encrypted/ })).toBeVisible();
        await expect(
          dialog.getByRole("heading", { name: /Backups are not encrypted/ }),
        ).toBeVisible();
        if (process.env.KEPLER_SHOTS)
          await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "review.png") });
        await dialog.getByRole("combobox", { name: "Decision" }).selectOption("context");
        await dialog.getByRole("textbox", { name: "Reason" }).fill("Production and staging differ");
        await dialog.getByRole("button", { name: "Save decision" }).click();
        await expect(dialog.getByText("No open conflicts.")).toBeVisible();
        expect(await call(second, "memory_get", { id: a.memory.id })).toMatchObject({
          reviewHistory: [
            { action: "context", caller: "user", reason: "Production and staging differ" },
          ],
        });
      } finally {
        await app.close();
      }
    } finally {
      await first.close();
      await second.close();
    }
  } finally {
    box.remove();
  }
});
