import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { BASE, DEPENDENT, openMemory, seedEnhanced } from "./enhanced";
import { call, connect, makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("Connections groups references by type, with the state when recorded and now", async () => {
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
      const panel = await openMemory(app, page, DEPENDENT);
      await expect(panel.getByRole("heading", { name: "Connections" })).toBeVisible();
      const memories = panel.getByRole("list", { name: "Memories" });
      await expect(memories.getByRole("listitem").filter({ hasText: BASE })).toContainText(
        "Version 2, when recorded",
      );
      await expect(memories.getByRole("listitem").filter({ hasText: BASE })).toContainText(
        "Now version 3",
      );
      await expect(panel.getByRole("list", { name: "Pull requests" })).toContainText(
        "PR #36, state not yet checked",
      );
      await expect(panel.getByRole("list", { name: "Commits" })).toContainText(
        "Commit abc1234, when recorded",
      );
      await expect(
        panel.getByRole("list", { name: "Web links" }).getByRole("link", { name: /example\.com/ }),
      ).toBeVisible();
      await expect(
        panel.getByRole("list", { name: "Files" }).getByRole("img", { name: "bug.png" }),
      ).toBeVisible();
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "connections.png") });

      // A separate MCP client confirms the dependency without editing either memory.
      const client = await connect(KEPLER_JS, box.env, "claude-code");
      try {
        await call(client, "memory_link", { from: dependent, to: base, kind: "depends_on" });
        await expect(memories.getByRole("listitem").filter({ hasText: BASE })).toContainText(
          "Version 3, when recorded",
        );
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
