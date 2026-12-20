import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createSkillSharing } from "../src/skills/share.js";

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "kepler-sharing-"));
  roots.push(root);
  const env = {
    KEPLER_CLAUDE_HOME: join(root, "claude"),
    KEPLER_CLAUDE_DATA_DIR: join(root, "data"),
    KEPLER_CODEX_HOME: join(root, "codex"),
    KEPLER_AGENTS_HOME: root,
  };
  const open = () => createSkillSharing(root, env);
  const path = (agent: string, name = "review") => join(root, agent, "skills", name);
  function put(agent: string, text: string, name = "review") {
    const dir = path(agent, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), text);
  }
  const read = (agent: string) => readFileSync(join(path(agent), "SKILL.md"), "utf8");
  return { open, path, put, read };
}
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("persists each mode and the last synchronized content across restarts", async () => {
  const { open, path, put, read } = sandbox();
  put("claude", "first");
  expect((await open().request("sync")).mode).toBe("off");
  await open().request("manual");
  expect((await open().request("status")).mode).toBe("manual");
  await open().auto();
  expect(existsSync(path("codex"))).toBe(false);
  expect((await open().request("sync")).copied).toBe(2);
  expect((await open().request("sync")).copied).toBe(0);
  put(".agents", "second");
  await open().request("automatic");
  expect(read("codex")).toBe("second");
  put("codex", "third");
  await open().auto();
  expect(read("claude")).toBe("third");
  await open().request("off");
  expect((await open().request("status")).mode).toBe("off");
});
it("preserves conflicting versions on initial and subsequent syncs", async () => {
  const { open, path, put, read } = sandbox();
  put("codex", "one");
  put("claude", "two");
  const service = open();
  expect((await service.request("automatic")).skipped).toEqual(["review"]);
  expect(existsSync(path(".agents"))).toBe(false);
  put("claude", "one");
  await service.auto();
  put("codex", "three");
  put("claude", "four");
  expect((await service.auto())?.skipped).toEqual(["review"]);
  expect(read("codex")).toBe("three");
  expect(read("claude")).toBe("four");
  expect(read(".agents")).toBe("one");
});
it("skips private files, system and plugin folders and linked packages", async () => {
  const { open, path, put } = sandbox();
  for (const name of ["review", ".system", "synced", "linked"]) put("codex", "private", name);
  writeFileSync(join(path("codex"), ".env"), "private");
  symlinkSync(path("codex"), join(path("codex", "linked"), "assets"), "junction");
  const result = await open().request("automatic");
  expect(result.copied).toBe(0);
  expect(result.skipped.sort()).toEqual(["linked", "review"]);
  expect(existsSync(path("claude"))).toBe(false);
});

it("syncs a junction to a plain personal copy without replacing the junction", async () => {
  const { open, path, put, read } = sandbox();
  put(".agents", "---\nname: peer-review\n---\nFirst");
  mkdirSync(join(path("claude"), ".."), { recursive: true });
  symlinkSync(path(".agents"), path("claude"), "junction");
  const service = open();
  expect((await service.request("automatic")).skills).toMatchObject([
    { names: ["peer-review"], state: "synced", matching: ["claude-code", "shared", "codex"] },
  ]);
  expect(read("codex")).toContain("First");

  put("codex", "---\nname: peer-review\n---\nSecond");
  expect(await service.auto()).toMatchObject({ copied: 1 });
  expect(read(".agents")).toContain("Second");
  expect(lstatSync(path("claude")).isSymbolicLink()).toBe(true);
});

it("skips a junction to a different package without touching the target", async () => {
  const { open, path, put, read } = sandbox();
  put(".agents", "Unrelated");
  mkdirSync(join(path("claude"), ".."), { recursive: true });
  symlinkSync(path(".agents"), path("claude", "alias"), "junction");
  const result = await open().request("automatic");
  expect(result.skills.find((item) => item.folder === "alias")).toMatchObject({ state: "skipped" });
  expect(existsSync(path("codex", "alias"))).toBe(false);
  expect(read(".agents")).toBe("Unrelated");
});

it("reports actual package matches, including binary assets, without copying in manual mode", async () => {
  const { open, put, path } = sandbox();
  put("codex", "---\nname: peer-review\n---\nInstructions");
  const asset = (agent: string) => join(path(agent), "assets", "icon.png");
  mkdirSync(join(path("codex"), "assets"));
  writeFileSync(asset("codex"), Buffer.from([0, 255, 4]));
  const service = open();
  expect((await service.request("manual")).skills).toMatchObject([
    { names: ["peer-review"], state: "pending", present: ["codex"], matching: ["codex"] },
  ]);
  expect(existsSync(path("claude"))).toBe(false);
  expect((await service.request("sync")).skills).toMatchObject([{ state: "synced" }]);
  writeFileSync(asset("claude"), Buffer.from([0, 255, 5]));
  expect((await service.auto())?.skills).toMatchObject([
    { state: "pending", matching: ["claude-code"] },
  ]);
  expect(readFileSync(asset("codex"))).toEqual(Buffer.from([0, 255, 4]));
  expect((await service.request("sync")).skills).toMatchObject([{ state: "synced" }]);
  expect(readFileSync(asset(".agents"))).toEqual(Buffer.from([0, 255, 5]));
  rmSync(path(".agents"), { recursive: true });
  expect((await service.request("automatic")).copied).toBe(1);
  expect(readFileSync(asset(".agents"))).toEqual(Buffer.from([0, 255, 5]));
  rmSync(asset("codex"));
  expect((await service.auto())?.skills).toMatchObject([{ state: "skipped", matching: [] }]);
  expect(existsSync(asset("claude"))).toBe(true);
});

it("does not claim sync for conflicts or duplicate identities, and still syncs other skills", async () => {
  const { open, put, path } = sandbox();
  put("codex", "one");
  put("claude", "two");
  put("codex", "---\nname: alias\n---\nOne", "first");
  put("claude", "---\nname: alias\n---\nTwo", "second");
  put(".agents", "Good", "ok");
  const result = await open().request("automatic");
  expect(result.skills.find((s) => s.folder === "review")).toMatchObject({
    state: "conflict",
    matching: [],
  });
  expect(result.skipped.sort()).toEqual(["first", "review", "second"]);
  expect(existsSync(path("claude", "first"))).toBe(false);
  expect(existsSync(path("codex", "ok"))).toBe(true);
});

it("cancels a queued auto run and never publishes to a linked staging directory", async () => {
  const { open, put, path } = sandbox();
  put("codex", "new");
  const service = open();
  const running = service.request("automatic");
  await service.request("off");
  await running;
  expect(existsSync(path("claude"))).toBe(false);
  mkdirSync(path("claude", "other"), { recursive: true });
  symlinkSync(path("claude", "other"), path("claude", ".staging"), "junction");
  expect((await service.request("automatic")).skipped).toEqual(["review"]);
  expect(existsSync(path("claude"))).toBe(false);
  expect((await service.request("off")).skills).toEqual([]);
});
