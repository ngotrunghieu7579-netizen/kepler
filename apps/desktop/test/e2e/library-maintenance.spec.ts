import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test } from "@playwright/test";
import { panelPage } from "./native-ui";
import { makeSandbox, seed } from "./seed";

test("local preview, backup, reversible repair and mode controls", async () => {
  const box = makeSandbox();
  const appDir = resolve(__dirname, "..", "..");
  try {
    await seed(join(appDir, "..", "..", "packages", "backend", "dist", "kepler.js"), box.env);
    const db = new DatabaseSync(join(box.dataDir, "kepler.db"), { timeout: 5_000 });
    try {
      db.exec(`insert into memory(id,title,body,kind,scope,source,created_at,updated_at)
 select value,'Build tools','The compiler is installed.','fact','general','codex','2026','2026' from json_each('["a-test","b-test"]');
 insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
 select id,1,title,body,kind,scope,0,0,'codex','2026' from memory where id in ('a-test','b-test');
 insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,point)
 values('demo','a-test','b-test',1,1,'ai',1,1,0,'2026','same','The same compiler is installed.')`);
      db.exec(`insert into memory(id,title,body,kind,scope,source,created_at,updated_at)
 select value,value,'Build status for '||value,'fact','general','codex','2026','2026' from json_each('["build-a","build-b","build-c"]');
 insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
 select id,1,title,body,kind,scope,0,0,'codex','2026' from memory where id in ('build-a','build-b','build-c');
 insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,point,newer)
 select id,id,'build-c',1,1,'ai',1,1,1,'2026','replaced','A newer build completed.','build-c' from memory where id in ('build-a','build-b')`);
    } finally {
      db.close();
    }
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [appDir],
      env: box.env,
    });
    try {
      const main = await app.firstWindow();
      await main.getByRole("button", { name: "Settings", exact: true }).first().click();
      const page = await panelPage(app, main, "memento-settings");
      await page.getByRole("button", { name: "AI", exact: true }).click();
      const mode = page.getByLabel("Library maintenance", { exact: true });
      await expect(mode).toHaveValue("local");
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      await page.getByRole("button", { name: "Back up and track" }).click();
      const apply = page.getByRole("button", { name: "Apply fix" });
      await expect(apply).toBeVisible();
      await apply.scrollIntoViewIfNeeded();
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "maintenance.png") });
      await apply.click();
      await expect(page.getByText("1 of 3 tracked pairs addressed")).toBeVisible();
      await page.getByRole("button", { name: /Activity · 1/ }).click();
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.getByText("0 of 3 tracked pairs addressed")).toBeVisible();
      await expect(apply).toHaveCount(0);
      await page.getByText("Review related updates together", { exact: false }).click();
      await page.getByText("build-c · 2 possible updates").click();
      await page.getByRole("checkbox", { name: /build-a/ }).check();
      await page.getByRole("checkbox", { name: /build-b/ }).check();
      await page.getByRole("button", { name: "Replace selected notes (2)" }).click();
      await expect(page.getByText("2 of 3 tracked pairs addressed")).toBeVisible();
      await mode.selectOption("assisted");
      await expect(mode).toHaveValue("assisted");
      await mode.selectOption("automatic");
      await expect(mode).toHaveValue("automatic");
      await mode.selectOption("local");
      await expect(mode).toHaveValue("local");
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
