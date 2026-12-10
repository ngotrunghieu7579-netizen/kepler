import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ openPath: vi.fn(async () => "") }));
vi.mock("electron", () => ({ shell: { openPath: spies.openPath }, dialog: {} }));

import { isOpenableDocument, openDocument } from "../src/main/documents";

const dataDir = mkdtempSync(join(tmpdir(), "kepler-docs-open-"));
const project = join(dataDir, "projects", "thesis");
mkdirSync(join(project, "Plans"), { recursive: true });
mkdirSync(join(project, ".recycle"), { recursive: true });
const doc = join(project, "Plans", "v1.md");
writeFileSync(doc, "# Plan");
writeFileSync(join(project, ".recycle", "old.md"), "old");
writeFileSync(join(project, "run.cmd"), "echo no");
writeFileSync(join(dataDir, "projects", "loose.md"), "not in a project");
writeFileSync(join(dataDir, "outside.md"), "outside");
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

beforeEach(() => spies.openPath.mockClear());

describe("Open in editor", () => {
  it("opens a Markdown file inside a project's folder", async () => {
    expect(isOpenableDocument(doc, dataDir)).toBe(true);
    await openDocument(doc, dataDir);
    expect(spies.openPath).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a file that isn't Markdown", join(project, "run.cmd")],
    ["a file in the recycle folder", join(project, ".recycle", "old.md")],
    ["a file beside the project folders", join(dataDir, "projects", "loose.md")],
    ["a file outside the projects folder", join(dataDir, "outside.md")],
    ["a path that climbs out", join(project, "..", "..", "outside.md")],
    ["a folder", join(project, "Plans")],
    ["a file that isn't there", join(project, "gone.md")],
    ["a network path", String.raw`\server\share\projects\thesis\a.md`],
    ["a relative path", "projects/thesis/Plans/v1.md"],
    ["something that isn't a path", 42],
  ])("refuses %s", async (_what, path) => {
    expect(isOpenableDocument(path, dataDir)).toBe(false);
    await expect(openDocument(path, dataDir)).rejects.toThrow(/isn't there any more/);
    expect(spies.openPath).not.toHaveBeenCalled();
  });
});
