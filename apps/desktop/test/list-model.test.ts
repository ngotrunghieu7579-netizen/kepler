import type { MemoryListRow, SearchHit } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  filterMemories,
  onlyRanked,
  rangeIds,
  rankHits,
  sortMemories,
} from "../src/renderer/src/sheets/list-model";

const row = (id: string, over: Partial<MemoryListRow> = {}): MemoryListRow => ({
  id,
  title: id,
  snippet: "",
  kind: "note",
  projectId: null,
  source: "user",
  sessionId: null,
  pinned: false,
  archived: false,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

const ids = (rows: MemoryListRow[]) => rows.map((r) => r.id);

describe("sortMemories", () => {
  it("title sort is locale-aware: Ánh sits beside Anh, not after Z", () => {
    const rows = ["Zed", "Ánh", "Bob", "Anh", "zebra"].map((t) => row(t, { title: t }));
    const sorted = sortMemories(rows, "title").map((r) => r.title);
    expect(sorted.slice(0, 2).sort()).toEqual(["Anh", "Ánh"].sort());
    expect(sorted.slice(2)).toEqual(["Bob", "zebra", "Zed"]);
  });

  it("changed and created put the newest first, and don't touch the input", () => {
    const rows = [
      row("old", { updatedAt: "2026-01-01T00:00:00.000Z", createdAt: "2026-03-01T00:00:00.000Z" }),
      row("new", { updatedAt: "2026-06-01T00:00:00.000Z", createdAt: "2026-02-01T00:00:00.000Z" }),
    ];
    expect(ids(sortMemories(rows, "changed"))).toEqual(["new", "old"]);
    expect(ids(sortMemories(rows, "created"))).toEqual(["old", "new"]);
    expect(ids(rows)).toEqual(["old", "new"]);
  });

  it("relevance follows the search hits' order", () => {
    const rows = [row("a"), row("b"), row("c")];
    const ranks = rankHits([hit("c"), hit("a")]);
    expect(ids(sortMemories(rows, "relevance", ranks))).toEqual(["c", "a", "b"]);
    expect(ids(sortMemories(rows, "relevance"))).toEqual(["a", "b", "c"]);
  });
});

function hit(id: string, type: SearchHit["type"] = "memory"): SearchHit {
  return {
    type,
    id,
    title: id,
    snippet: "",
    project: null,
    pinned: false,
    updatedAt: "",
    score: 1,
  };
}

describe("filterMemories", () => {
  const rows = [
    row("a", { projectId: "p1", kind: "fact", source: "claude-code", pinned: true }),
    row("b", { projectId: "p1", kind: "note", source: "claude-code" }),
    row("c", { projectId: null, kind: "fact", source: "user", pinned: true }),
    row("d", { projectId: "p2", kind: "fact", source: "claude-code", archived: true }),
  ];

  it("treats Claude Code and Claude Desktop as one source", () => {
    const both = [
      row("a", { source: "claude-code" }),
      row("b", { source: "claude-desktop" }),
      row("c", { source: "codex" }),
    ];
    expect(ids(filterMemories(both, { source: "claude-code" }))).toEqual(["a", "b"]);
    expect(ids(filterMemories(both, { source: "claude-desktop" }))).toEqual(["a", "b"]);
    expect(ids(filterMemories(both, { source: "codex" }))).toEqual(["c"]);
  });

  it("filters combine", () => {
    expect(ids(filterMemories(rows, {}))).toEqual(["a", "b", "c", "d"]);
    expect(ids(filterMemories(rows, { project: "p1", kind: "fact" }))).toEqual(["a"]);
    expect(ids(filterMemories(rows, { source: "claude-code", pinned: true }))).toEqual(["a"]);
    expect(ids(filterMemories(rows, { kind: "fact", archived: false }))).toEqual(["a", "c"]);
  });

  it("project null means About me, undefined means any project", () => {
    expect(ids(filterMemories(rows, { project: null }))).toEqual(["c"]);
    expect(ids(filterMemories(rows, { project: undefined }))).toHaveLength(4);
  });

  it("pinned: false is no filter, only true narrows", () => {
    expect(filterMemories(rows, { pinned: false })).toHaveLength(4);
    expect(ids(filterMemories(rows, { pinned: true }))).toEqual(["a", "c"]);
  });
});

describe("search hits", () => {
  it("rank only memories, in order, and hide the rows with no hit", () => {
    const ranks = rankHits([hit("s1", "session"), hit("b"), hit("a")]);
    expect([...ranks.keys()]).toEqual(["b", "a"]);
    expect(ids(onlyRanked([row("a"), row("b"), row("c")], ranks))).toEqual(["a", "b"]);
  });
});

describe("rangeIds", () => {
  const rows = ["a", "b", "c", "d"].map((id) => row(id));
  it("covers both ends, in either direction", () => {
    expect(rangeIds(rows, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeIds(rows, "d", "b")).toEqual(["b", "c", "d"]);
  });
  it("is just the one when an end isn't in the list", () => {
    expect(rangeIds(rows, "zz", "c")).toEqual(["c"]);
  });
});
