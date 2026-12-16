import { statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeTx } from "../src/db/open.js";
import { saveMemory } from "../src/ops/memory.js";
import { recordReferenceHandler } from "../src/ops-app-only/reference-records.js";
import { applyReferences, prepareReferences } from "../src/references/input.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

it("fills a PR's recorded state once, from GitHub", async () => {
  const store = freshStore();
  const id = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Ship trace", body: "b" },
      { vectorCheck: false },
    ),
  ).id;
  const prepared = prepareReferences(store, [{ type: "pr", target: "acme/app#36" }], null, null);
  writeTx(store, () => applyReferences(store.db, "claude-code", id, prepared, null));
  const job = store.db
    .prepare("select payload from job where kind = 'record_reference'")
    .pluck()
    .get() as string;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            state: "open",
            merged: false,
            draft: false,
            title: "Add trace",
            head: { sha: "d".repeat(40) },
          }),
          { status: 200 },
        ),
    ),
  );
  await recordReferenceHandler(store, JSON.parse(job));
  const recorded = () =>
    JSON.parse(
      store.db.prepare("select recorded from attachment where kind = 'pr'").pluck().get() as string,
    );
  expect(recorded()).toMatchObject({ state: "open", head: "d".repeat(40), title: "Add trace" });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            state: "closed",
            merged: true,
            draft: false,
            title: "Add trace",
            head: { sha: "e".repeat(40) },
          }),
          { status: 200 },
        ),
    ),
  );
  await recordReferenceHandler(store, JSON.parse(job));
  expect(recorded().state).toBe("open");
});

it("tries a rate-limited PR again later instead of giving up", async () => {
  const store = freshStore();
  const id = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Ship trace", body: "b" },
      { vectorCheck: false },
    ),
  ).id;
  writeTx(store, () =>
    applyReferences(
      store.db,
      "claude-code",
      id,
      prepareReferences(store, [{ type: "pr", target: "acme/app#36" }], null, null),
      null,
    ),
  );
  const job = store.db
    .prepare("select payload from job where kind = 'record_reference'")
    .pluck()
    .get() as string;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 429, headers: { "retry-after": "60" } })),
  );
  expect(await recordReferenceHandler(store, JSON.parse(job))).toHaveProperty("waitUntil");
});

it("hashes a large local file once", async () => {
  const store = freshStore();
  const file = join(freshDataDir(), "demo.mp4");
  writeFileSync(file, Buffer.alloc(20 * 1024 * 1024 + 1, 1));
  const id = saved(
    await saveMemory(
      store,
      "claude-code",
      { title: "Demo video", body: "b" },
      { vectorCheck: false },
    ),
  ).id;
  const prepared = prepareReferences(store, [{ type: "file", target: file }], null, null);
  writeTx(store, () => applyReferences(store.db, "claude-code", id, prepared, null));
  const job = store.db
    .prepare("select payload from job where kind = 'record_reference'")
    .pluck()
    .get() as string;
  await recordReferenceHandler(store, JSON.parse(job));
  expect(
    store.db.prepare("select sha256 from attachment where kind = 'local'").pluck().get(),
  ).toMatch(/^[0-9a-f]{64}$/);
});

describe("the worker records the modification time with the hash (final review I2)", () => {
  async function bigFileJob() {
    const store = freshStore();
    const file = join(freshDataDir(), "demo.mp4");
    writeFileSync(file, Buffer.alloc(20 * 1024 * 1024 + 1, 1));
    const id = saved(
      await saveMemory(
        store,
        "claude-code",
        { title: "Demo video", body: "b" },
        { vectorCheck: false },
      ),
    ).id;
    const prepared = prepareReferences(store, [{ type: "file", target: file }], null, null);
    writeTx(store, () => applyReferences(store.db, "claude-code", id, prepared, null));
    const job = JSON.parse(
      store.db
        .prepare("select payload from job where kind = 'record_reference'")
        .pluck()
        .get() as string,
    );
    const row = () =>
      store.db.prepare("select sha256, recorded from attachment where kind = 'local'").get() as {
        sha256: string | null;
        recorded: string | null;
      };
    return { store, file, job, row };
  }

  it("keeps the file's modification time beside its hash", async () => {
    const { store, file, job, row } = await bigFileJob();
    await recordReferenceHandler(store, job);
    expect(row().sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(row().recorded ?? "{}")).toEqual({ mtimeMs: statSync(file).mtimeMs });
  });

  it("does not hash a file modified since it was recorded, even at the same size", async () => {
    const { store, file, job, row } = await bigFileJob();
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    await recordReferenceHandler(store, job);
    expect(row().sha256).toBeNull();
  });
});
