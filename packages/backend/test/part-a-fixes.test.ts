import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { buildBriefing } from "../src/briefing/briefing.js";
import { normalizeFolder } from "../src/db/folders.js";
import { openStore } from "../src/db/open.js";
import { KeplerError } from "../src/errors.js";
import { createMcpServer } from "../src/mcp/server.js";
import { deleteDoc, listDocs, readDoc, restoreDoc, writeDoc } from "../src/ops/docs.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject, getProject } from "../src/ops/projects.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

describe("Unicode case folding", () => {
  it("writeDoc with a different Unicode case updates the same document", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" });
    writeDoc(s, "user", { project: "P", path: "Kế hoạch.md", content: "one" });
    const r = writeDoc(s, "user", { project: "P", path: "Kế Hoạch.md", content: "two" });
    expect(r).toMatchObject({ path: "Kế hoạch.md", version: 2, created: false });
    expect(listDocs(s, "user", { project: "P" })).toHaveLength(1);
    expect(readDoc(s, "user", { project: "P", path: "KẾ HOẠCH.md" }).content).toBe("two");
  });

  it("an NFD path resolves to the NFC document", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" });
    writeDoc(s, "user", { project: "P", path: "Kế hoạch.md".normalize("NFC"), content: "one" });
    const r = writeDoc(s, "user", {
      project: "P",
      path: "Kế hoạch.md".normalize("NFD"),
      content: "two",
    });
    expect(r).toMatchObject({ path: "Kế hoạch.md".normalize("NFC"), version: 2 });
    expect(listDocs(s, "user", { project: "P" })).toHaveLength(1);
  });

  it("project names: a differently-cased or NFD name conflicts and is found", () => {
    const s = freshStore();
    createProject(s, "user", { name: "Đồ án" });
    expect(() => createProject(s, "user", { name: "đồ án" })).toThrow(KeplerError);
    expect(() => createProject(s, "user", { name: "Đồ án".normalize("NFD") })).toThrow(KeplerError);
    expect(getProject(s, "user", { project: "ĐỒ ÁN" }).project.name).toBe("Đồ án");
    expect(getProject(s, "user", { project: "Đồ án".normalize("NFD") }).project.name).toBe("Đồ án");
  });
});

describe("tool descriptions", () => {
  it("tools/list describes memory_save's pinned property", async () => {
    const server = createMcpServer({ store: openStore({ dataDir: freshDataDir() }), env: {} });
    const [c, sv] = InMemoryTransport.createLinkedPair();
    await server.connect(sv);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(c);
    const { tools } = await client.listTools();
    const save = tools.find((t) => t.name === "memory_save");
    const props = save?.inputSchema.properties as Record<string, { description?: string }>;
    expect(props.pinned?.description).toContain("every briefing");
    expect(props.force?.description).toBeTruthy();
    expect(tools.find((t) => t.name === "session_save_summary")?.description).toContain(
      "session_update",
    );
  });
});

describe("session summary hint", () => {
  it("the result carries a hint pointing at session_update", () => {
    const s = freshStore();
    const r = saveSessionSummary(s, "claude-desktop", { title: "T", summary: "S" });
    expect(r.hint).toContain("session_update");
  });
});

describe("briefing line clipping", () => {
  it("clips a 5,000-char one-line memory and long summaries; keeps all five session titles", async () => {
    const s = freshStore();
    await saveMemory(s, "user", { title: "Long", body: "m".repeat(5_000), pinned: true });
    for (let i = 0; i < 5; i++) {
      saveSessionSummary(s, "claude-desktop", {
        title: `Session title ${i}`,
        summary: "s".repeat(3_000),
      });
    }
    const text = buildBriefing(s);
    expect(text.length).toBeLessThanOrEqual(8_000);
    for (let i = 0; i < 5; i++) expect(text).toContain(`Session title ${i}`);
    expect(text).not.toContain("m".repeat(241));
    expect(text).not.toContain("s".repeat(241));
    expect(text).toContain(`${"m".repeat(100)}`);
  });
});

describe("normalizeFolder", () => {
  it("rejects rooted-without-drive and relative paths, accepts drive and UNC", () => {
    for (const bad of ["\\foo", "foo", "/foo", "C:foo"]) {
      expect(() => normalizeFolder(bad, "win32"), bad).toThrow(KeplerError);
    }
    expect(normalizeFolder("C:\\a\\b").path).toBe("C:\\a\\b");
    expect(normalizeFolder("\\\\server\\share\\x").path).toBe("\\\\server\\share\\x");
  });
});

describe("kind session_summary", () => {
  it("memory_save and memory_update reject it", async () => {
    const s = freshStore();
    await expect(
      saveMemory(s, "user", { title: "t", body: "b", kind: "session_summary" }),
    ).rejects.toThrow(KeplerError);
    const m = saved(await saveMemory(s, "user", { title: "t", body: "b" }));
    expect(() => updateMemory(s, "user", { id: m.id, kind: "session_summary" })).toThrow(
      KeplerError,
    );
  });
});

describe("document size cap", () => {
  it("accepts 200,000 characters and rejects one more", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" });
    expect(
      writeDoc(s, "user", { project: "P", path: "a.md", content: "x".repeat(200_000) }).version,
    ).toBe(1);
    expect(() =>
      writeDoc(s, "user", { project: "P", path: "b.md", content: "x".repeat(200_001) }),
    ).toThrow(ZodError);
  });
});

describe("recycle bin safety", () => {
  it("restore picks the latest recycled copy when a path was deleted twice", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" });
    writeDoc(s, "user", { project: "P", path: "a.md", content: "first" });
    deleteDoc(s, "user", { project: "P", path: "a.md" });
    writeDoc(s, "user", { project: "P", path: "a.md", content: "second" });
    deleteDoc(s, "user", { project: "P", path: "a.md" });
    restoreDoc(s, "user", { project: "P", path: "a.md" });
    expect(readDoc(s, "user", { project: "P", path: "a.md" }).content).toBe("second");
  });

  it("restoring over a live doc at the same path is a conflict and changes nothing", () => {
    const s = freshStore();
    createProject(s, "user", { name: "P" });
    writeDoc(s, "user", { project: "P", path: "a.md", content: "old" });
    deleteDoc(s, "user", { project: "P", path: "a.md" });
    writeDoc(s, "user", { project: "P", path: "a.md", content: "new" });
    expect(() => restoreDoc(s, "user", { project: "P", path: "a.md" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
    expect(readDoc(s, "user", { project: "P", path: "a.md" }).content).toBe("new");
    expect(existsSync(join(s.dataDir, "projects", "p", "a.md"))).toBe(true);
    expect(listDocs(s, "user", { project: "P", include_recycled: true })).toHaveLength(2);
  });
});
