import {
  existsSync,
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
