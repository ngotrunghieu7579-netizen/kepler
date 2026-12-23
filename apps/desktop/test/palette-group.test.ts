import type { ProjectSummary, SearchHit, Session } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import { COMMANDS, SETTINGS } from "../src/renderer/src/palette/commands";
import { fold, GROUP_LIMIT, groupResults, highlight } from "../src/renderer/src/palette/group";
import { linkLabel } from "../src/renderer/src/panel/labels";

const hit = (id: string, title: string, type: SearchHit["type"] = "memory"): SearchHit => ({
  type,
  id,
  title,
  snippet: "",
  project: null,
  pinned: false,
  updatedAt: "2026-12-01T10:00:00.000Z",
  score: 1,
});
const project = (id: string, name: string) => ({ id, name, memoryCount: 2 }) as ProjectSummary;
const session = (id: string, title: string) =>
  ({ id, title, startedAt: "2026-12-01T10:00:00.000Z" }) as Session;

const base = { hits: [], projects: [], sessions: [], commands: COMMANDS, settings: SETTINGS };

describe("groupResults", () => {
  it("groups come in the fixed order and drop empty groups", () => {
    const groups = groupResults({
      ...base,
      query: "claude",
      hits: [hit("m1", "Claude notes")],
      projects: [project("p1", "Claude app")],
      sessions: [session("s1", "Talking to Claude")],
    });
    expect(groups.map((g) => g.group)).toEqual([
      "Memories",
      "Projects",
      "Sessions",
      "Commands",
      "Settings",
    ]);

    const only = groupResults({ ...base, query: "zzzz", hits: [hit("m1", "Anything")] });
    expect(only.map((g) => g.group)).toEqual(["Memories"]);
  });

  it("commands and settings match case- and accent-insensitively on their English titles", () => {
    for (const query of ["MANAGE", "manágé", "Manage"]) {
      const commands = groupResults({ ...base, query }).find((g) => g.group === "Commands");
      expect(commands?.items.map((i) => i.title)).toContain("Manage projects");
    }
    const settings = groupResults({ ...base, query: "IGNORÉD" }).find(
      (g) => g.group === "Settings",
    );
    expect(settings?.items.map((i) => i.title)).toEqual(["Ignored folders"]);
  });

  it("matches every word of the query, in any order", () => {
    const groups = groupResults({ ...base, query: "claude connect" });
    const titles = groups.flatMap((g) => g.items.map((i) => i.title));
    expect(titles).toContain("Connect your agents");
    expect(titles).not.toContain("Claude Desktop instructions");
  });

  it("matches Vietnamese session and project titles without their marks", () => {
    const groups = groupResults({
      ...base,
      query: "ca phe sua da",
      sessions: [session("s1", "Cà phê sữa đá")],
      projects: [project("p1", "Quán cà phê sữa đá")],
    });
    expect(groups.find((g) => g.group === "Sessions")?.items[0]?.title).toBe("Cà phê sữa đá");
    expect(groups.find((g) => g.group === "Projects")?.items[0]?.title).toBe("Quán cà phê sữa đá");
    expect(fold("Đà Nẵng")).toBe("da nang");
  });

  it("keeps search hits in rank order, and puts memory hits and session hits apart", () => {
    const groups = groupResults({
      ...base,
      query: "x",
      hits: [hit("m2", "Second"), hit("s9", "A summary", "session"), hit("m1", "First")],
    });
    expect(groups[0]?.items.map((i) => i.title)).toEqual(["Second", "First"]);
    expect(groups[1]).toMatchObject({ group: "Sessions" });
    expect(groups[1]?.items[0]?.target).toEqual({ type: "session", id: "s9" });
  });

  it("does not list a session twice when its title and a search hit both match", () => {
    const groups = groupResults({
      ...base,
      query: "plan",
      hits: [hit("s1", "Plan the week", "session")],
      sessions: [session("s1", "Plan the week")],
    });
    expect(groups.find((g) => g.group === "Sessions")?.items).toHaveLength(1);
  });

  it("shows at most five per group", () => {
    const hits = Array.from({ length: 12 }, (_, i) => hit(`m${i}`, `Memory ${i}`));
    const groups = groupResults({ ...base, query: "memory", hits });
    expect(groups[0]?.items).toHaveLength(GROUP_LIMIT);
  });

  it("with nothing typed shows only the commands", () => {
    const groups = groupResults({
      ...base,
      query: "  ",
      projects: [project("p1", "Kepler")],
      sessions: [session("s1", "Anything")],
    });
    expect(groups.map((g) => g.group)).toEqual(["Commands"]);
  });

  it("lists document hits with their project and path, opening the document", () => {
    const doc = {
      ...hit("d1", "The plan", "document"),
      path: "Plans/v1.md",
      project: { id: "p1", name: "Thesis" },
    };
    const groups = groupResults({ ...base, query: "plan", hits: [doc] });
    expect(groups.find((g) => g.group === "Documents")?.items).toEqual([
      {
        key: "document:d1",
        group: "Documents",
        title: "The plan",
        detail: "Thesis, Plans/v1.md",
        planet: "p1",
        target: { type: "document", projectId: "p1", path: "Plans/v1.md" },
      },
    ]);
  });

  it("a scope keeps one group, shows more of it, and lists projects before anything is typed", () => {
    const projects = Array.from({ length: 8 }, (_, i) => project(`p${i}`, `Project ${i}`));
    const groups = groupResults({ ...base, query: "", projects, scope: "Projects" });
    expect(groups.map((g) => g.group)).toEqual(["Projects"]);
    expect(groups[0]?.items).toHaveLength(8);
    expect(groups[0]?.items[0]?.planet).toBe("p0");
  });

  it("a scope hides the other groups' matches", () => {
    const groups = groupResults({
      ...base,
      query: "kepler",
      hits: [hit("m1", "Kepler notes")],
      projects: [project("p1", "Kepler")],
      scope: "Memories",
    });
    expect(groups.map((g) => g.group)).toEqual(["Memories"]);
  });

  it("a memory with no project is About me's, so its planet is the sun", () => {
    const groups = groupResults({
      ...base,
      query: "x",
      hits: [{ ...hit("m1", "x"), project: null }],
    });
    expect(groups[0]?.items[0]).toMatchObject({ detail: "About me", planet: "sun" });
  });
});

describe("highlight", () => {
  it("marks the matched word in the original text, accents and all", () => {
    expect(highlight("Cà phê sữa đá", "phe")).toEqual({
      before: "Cà ",
      match: "phê",
      after: " sữa đá",
    });
    expect(highlight("Cà phê sữa đá", "da")).toEqual({
      before: "Cà phê sữa ",
      match: "đá",
      after: "",
    });
  });

  it("marks the longest word when several match, and nothing when none do", () => {
    expect(highlight("Planning the launch", "the launch")?.match).toBe("launch");
    expect(highlight("Planning", "zzz")).toBeNull();
    expect(highlight("Planning", "  ")).toBeNull();
  });
});

describe("a failed approach in the palette", () => {
  it("says so before the place it belongs to", () => {
    const failed = { ...hit("f1", "Native binding"), failedApproach: { why: "x", decisions: [] } };
    const items = groupResults({ ...base, query: "native", hits: [failed] })[0]?.items;
    expect(items?.[0]?.detail).toBe("Failed approach · About me");
  });
});

describe("a link to a failed approach", () => {
  it("does not read as plain support", () => {
    const link = {
      direction: "out",
      kind: "supports",
      id: "f1",
      type: "memory",
      title: "t",
    } as const;
    expect(linkLabel({ ...link, failed: true })).toBe("Supported by · failed approach");
    expect(linkLabel(link)).toBe("Supported by");
  });
});
