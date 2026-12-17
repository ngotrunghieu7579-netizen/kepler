import { expect, it } from "vitest";
import { dependencyChanged } from "../src/db/dependencies.js";
import { openStore } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import type { HostApi } from "../src/host/protocol.js";
import { freshDataDir } from "./helpers.js";

type Reference = { id: string; kind: string; recorded: string; addedInVersion: number | null };

async function setup() {
  const store = openStore({ dataDir: freshDataDir() });
  const host = createHost(store);
  let n = 0;
  const call = async <T>(method: keyof HostApi, params: object): Promise<T> => {
    const r = (await host.handle({ id: ++n, method, params: params as never })) as
      | { ok: true; result: T }
      | { ok: false; error: unknown };
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return r.result;
  };
  const base = (
    await call<{ memory: { id: string } }>("saveMemory", {
      title: "Auth uses sessions",
      body: "30 days",
    })
  ).memory.id;
  await call("updateMemory", { id: base, body: "14 days" });
  const dependent = (
    await call<{ memory: { id: string } }>("saveMemory", {
      title: "Logout clears the cookie",
      body: "b",
      references: [{ type: "memory", target: base, kind: "depends_on" }],
    })
  ).memory.id;
  await call("updateMemory", {
    id: base,
    body: "Signed tokens",
    change: "evolution",
    reason: "Moved to tokens",
  });
  const cited = async () =>
    (await call<{ references: Reference[] }>("memoryTrace", { id: dependent })).references.find(
      (r) => r.id === base && r.kind === "depends_on",
    );
  const flagged = () => dependencyChanged(store.db, [dependent]).has(dependent);
  return { call, base, dependent, cited, flagged };
}

it("× then Undo puts a citation back as it was recorded, still flagged as changed since", async () => {
  const { call, base, dependent, cited, flagged } = await setup();
  const before = await cited();
  expect(before?.recorded).toBe("Version 2, when recorded");
  expect(flagged()).toBe(true);

  await call("unlinkMemories", { from: dependent, to: base });
  expect(await cited()).toBeUndefined();
  expect(flagged()).toBe(false);

  expect(
    await call("restoreLinks", { links: [{ from: dependent, to: base, kind: "depends_on" }] }),
  ).toEqual({ restored: 1 });
  const after = await cited();
  expect(after?.recorded).toBe("Version 2, when recorded");
  expect(after?.addedInVersion).toBe(before?.addedInVersion);
  expect(flagged()).toBe(true);
});

it("× then Undo leaves an evolution's count of references added as it was", async () => {
  const { call, base, dependent } = await setup();
  await call("updateMemory", {
    id: dependent,
    body: "Logout revokes the token",
    change: "evolution",
    reason: "Tokens",
    references: [{ type: "memory", target: base, kind: "supports" }],
  });
  const added = async () =>
    (
      await call<{ evolutions: { version: number; referencesAdded: string[] }[] }>("memoryTrace", {
        id: dependent,
      })
    ).evolutions.map((e) => [e.version, e.referencesAdded]);
  const before = await added();
  expect(before).toEqual([[2, [base]]]);
  await call("unlinkMemories", { from: dependent, to: base });
  await call("restoreLinks", {
    links: [
      { from: dependent, to: base, kind: "depends_on" },
      { from: dependent, to: base, kind: "supports" },
    ],
  });
  expect(await added()).toEqual(before);
});

it("linking again, as memory_link does, still records the target's state now", async () => {
  const { call, base, dependent, cited, flagged } = await setup();
  await call("unlinkMemories", { from: dependent, to: base });
  await call("linkMemories", { from: dependent, to: base, kind: "depends_on" });
  expect((await cited())?.recorded).toBe("Version 3, when recorded");
  expect(flagged()).toBe(false);
});

it("restoring a link that is there, or one never logged, needs no history", async () => {
  const { call, base, dependent, cited } = await setup();
  // Already there: nothing is logged, the stamp stays.
  await call("restoreLinks", { links: [{ from: dependent, to: base, kind: "depends_on" }] });
  expect((await cited())?.recorded).toBe("Version 2, when recorded");
  // Never added before: it is linked with today's stamp.
  await call("restoreLinks", { links: [{ from: dependent, to: base, kind: "related" }] });
  const related = (
    await call<{ references: Reference[] }>("memoryTrace", { id: dependent })
  ).references.find((r) => r.id === base && r.kind === "related");
  expect(related?.recorded).toBe("Version 3, when recorded");
});
