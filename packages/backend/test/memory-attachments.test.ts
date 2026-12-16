import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storage } from "../src/handoffs/attachments.js";
import {
  MANAGED_MAX_BYTES,
  prepareCommit,
  prepareFile,
  preparePull,
  prepareUrl,
} from "../src/references/attachments.js";
import { freshDataDir } from "./helpers.js";

const folder = () => mkdtempSync(join(tmpdir(), "refs-"));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("memory attachments", () => {
  it("copies a small file into Kepler as managed", () => {
    const data = freshDataDir();
    const file = join(folder(), "bug.png");
    const bytes = Buffer.from("89504e47", "hex");
    writeFileSync(file, bytes);
    const p = prepareFile(data, file, true);
    expect(p.row).toMatchObject({
      kind: "managed",
      filename: "bug.png",
      mime: "image/png",
      size: 4,
      sha256: sha(bytes),
    });
    expect(readFileSync(join(storage(data), p.row.id))).toEqual(bytes);
    p.discard();
    expect(existsSync(join(storage(data), p.row.id))).toBe(false);
  });

  it("keeps a large file where it is, as a local reference", () => {
    const file = join(folder(), "demo.mp4");
    writeFileSync(file, Buffer.alloc(MANAGED_MAX_BYTES + 1));
    expect(prepareFile(freshDataDir(), file, true).row).toMatchObject({
      kind: "local",
      locator: file,
      size: MANAGED_MAX_BYTES + 1,
      sha256: null,
      mime: "video/mp4",
    });
  });

  it("records a file without a grant by its path only, never reading it", () => {
    const file = join(folder(), "secret.png");
    writeFileSync(file, "x");
    expect(prepareFile(freshDataDir(), file, false).row).toMatchObject({
      kind: "local",
      locator: file,
      size: null,
      sha256: null,
    });
  });

  it("refuses a relative path, a folder and a link", () => {
    const dir = folder();
    writeFileSync(join(dir, "a.txt"), "a");
    expect(() => prepareFile(freshDataDir(), "a.txt", true)).toThrow(/absolute local path/);
    expect(() => prepareFile(freshDataDir(), dir, true)).toThrow();
    try {
      symlinkSync(join(dir, "a.txt"), join(dir, "link.txt"));
      expect(() => prepareFile(freshDataDir(), join(dir, "link.txt"), true)).toThrow();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e; // symlinks need developer mode on Windows
    }
  });

  it("records a PR's state from the cache when it has one", () => {
    const data = freshDataDir();
    writeFileSync(
      join(data, "github-pr-cache.json"),
      JSON.stringify({
        cooldown: 0,
        entries: [
          {
            key: "acme/app#36",
            state: "open",
            title: "Add trace",
            head: "b".repeat(40),
            checked: Date.now(),
          },
        ],
      }),
    );
    const recorded = JSON.parse(preparePull(data, "acme/app#36").row.recorded as string);
    expect(recorded).toMatchObject({
      repo: "acme/app",
      number: "36",
      state: "open",
      head: "b".repeat(40),
    });
    expect(
      JSON.parse(preparePull(freshDataDir(), "acme/app#37").row.recorded as string).state,
    ).toBeUndefined();
  });

  it("accepts commits by sha or GitHub URL and URLs as links", () => {
    expect(prepareCommit("abc1234", "C:\\repo").row).toMatchObject({
      kind: "commit",
      locator: "abc1234",
      filename: "Commit abc1234",
    });
    expect(
      prepareCommit(`https://github.com/acme/app/commit/${"c".repeat(40)}`, null).row.locator,
    ).toBe("c".repeat(40));
    expect(() => prepareCommit("not-a-sha", null)).toThrow();
    expect(prepareUrl("https://example.com/spec").row).toMatchObject({
      kind: "url",
      locator: "https://example.com/spec",
    });
    expect(() => prepareUrl("file:///C:/x")).toThrow();
  });
});
