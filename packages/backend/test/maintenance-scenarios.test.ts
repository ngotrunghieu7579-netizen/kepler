import { describe, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { readConfig } from "../src/config.js";
import { recordJudgements } from "../src/contradictions/candidates.js";
import { openStore, type Store, writeTx } from "../src/db/open.js";
import {
  autoMaintain,
  captureMaintenance,
  maintenanceReport,
  repairMaintenance,
  undoMaintenance,
} from "../src/maintenance/library.js";
import { linkMemories, unlinkMemories } from "../src/ops/links.js";
import { forgetMemory, saveMemoryRow, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { reviewConflict } from "../src/ops/reviews.js";
import { searchMemory } from "../src/ops/search.js";
import { backupNow, restoreBackup } from "../src/ops-app-only/backup.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { freshStore } from "./helpers.js";

function add(s: Store, body: string, projectId: string | null = null) {
  return saveMemoryRow(s.db, "codex", {
    title: "Compiler",
    body,
    kind: "fact",
    projectId,
    pinned: false,
  }).id;
}
function nominate(s: Store, a: string, b: string, verdict: "same" | "replaced" = "replaced") {
  const id = recordJudgements(
    s.db,
    [
      {
        claim: a,
        other: b,
        verdict,
        newer: verdict === "replaced" ? b : null,
        point: "Version changed.",
      },
    ],
    new Map([
      [a, 1],
      [b, 1],
    ]),
    () => 1,
  )[0];
  if (!id) throw Error("missing suggestion");
  return id;
}
function fixture() {
  const s = freshStore();
  const a = add(s, "Compiler version is 1.0");
  const b = add(s, "Compiler version changed from 1.0 to 2.0");
  const id = nominate(s, a, b);
  const items = captureMaintenance(s).ready;
  expect(items).toHaveLength(1);
  const apply = () => repairMaintenance(s, { items });
  return { s, a, b, id, items, apply };
}
function automate(s: Store, ids: string[]) {
  writeTx(s, () => autoMaintain(s, ids, readConfig(s.dataDir).ai.consentId));
}

describe("maintenance evidence and recovery", () => {
  it("tracks 5,000 disjoint comparisons in one 10,000-note project without unrelated alternatives", () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Imported archive" }).id;
    writeTx(s, () => {
      s.db
        .prepare(`with recursive seq(n) as (select 1 union all select n+1 from seq where n<10000)
        insert into memory(id,title,body,kind,scope,project_id,source,created_at,updated_at)
        select printf('m%06d',n),'Package '||n,'Version '||n,'fact','project',?,'codex','2026','2026' from seq`)
        .run(project);
      s.db.exec(`insert into memory_version(memory_id,version,title,body,kind,scope,project_id,pinned,archived,changed_by,created_at)
        select id,1,title,body,kind,scope,project_id,0,0,'codex','2026' from memory;
        insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,point,newer)
        select id,id,printf('m%06d',rowid+1),1,1,'ai',1,1,1,'2026','replaced','Version changed',printf('m%06d',rowid+1)
        from memory where rowid%2=1`);
    });
    expect(maintenanceReport(s)).toMatchObject({ open: 5000, total: 0 });
    expect(captureMaintenance(s)).toMatchObject({
      total: 5000,
      remaining: 5000,
      blocked: [],
      alternatives: [],
      updates: [],
    });
    expect(s.db.prepare("select count(*) from ai_run").pluck().get()).toBe(0);
  });
  it.each(["replace", "merge"] as const)(
    "records the actual result of a manual %s, then rechecks its evidence",
    (action) => {
      const { s, b, id } = fixture();
      reviewConflict(s, "user", {
        id,
        action,
        expected: "possible",
        keep: b,
        reason: "Current release",
        ...(action === "merge" ? { body: "Combined current version and release notes." } : {}),
      });
      expect(maintenanceReport(s).remaining).toBe(0);
      updateMemory(s, "user", { id: b, body: "Rewritten as a different project note." });
      expect(maintenanceReport(s).remaining).toBe(1);
    },
  );
  it.each(["confirm", "context", "dismiss"] as const)(
    "tracks manual %s correctly when checks are off",
    (action) => {
      const { s, id } = fixture();
      reviewConflict(s, "user", {
        id,
        action,
        expected: "possible",
        reason: "Reviewed both sources",
      });
      expect(maintenanceReport(s).remaining).toBe(action === "confirm" ? 1 : 0);
    },
  );
  it.each([0, 6, 25])("rejects a batch of %i items before writing anything", (length) => {
    const { s, items } = fixture();
    expect(() =>
      repairMaintenance(s, {
        items: Array.from({ length }, () => items[0] as (typeof items)[number]),
      }),
    ).toThrow();
    expect(maintenanceReport(s)).toMatchObject({ remaining: 1, history: [] });
  });
  it("a reversal of a supersedes link invalidates the original outcome", () => {
    const { s, a, b, apply } = fixture();
    expect(apply().remaining).toBe(0);
    unlinkMemories(s, "user", { from: b, to: a, kind: "supersedes" });
    expect(maintenanceReport(s).remaining).toBe(1);
    linkMemories(s, "user", { from: a, to: b, kind: "supersedes" });
    expect(maintenanceReport(s).remaining).toBe(1);
  });
  it("changing the current note to an unrelated fact invalidates the original outcome", () => {
    const { s, b, apply } = fixture();
    apply();
    updateMemory(s, "codex", { id: b, body: "The cafeteria closes at 5." });
    expect(maintenanceReport(s).remaining).toBe(1);
  });
  it("replacing a link manually with the same edge prevents undo from deleting it", () => {
    const { s, a, b, apply } = fixture();
    apply();
    const link = { from: b, to: a, kind: "supersedes" as const };
    unlinkMemories(s, "user", link);
    linkMemories(s, "user", link);
    expect(() => undoMaintenance(s, { id: 1 })).toThrow(/changed/);
    expect(s.db.prepare("select count(*) from link").pluck().get()).toBe(1);
  });
  it("permanent deletion removes derived maintenance text and dangling undo entries", () => {
    const { s, a, apply } = fixture();
    apply();
    forgetMemory(s, "user", { id: a });
    deleteMemoryForever(s, { id: a });
    expect(maintenanceReport(s).history).toHaveLength(0);
    expect(maintenanceReport(s).remaining).toBe(1);
  });
  it("a new confirmed disagreement on a third note prevents a grouped repair", () => {
    const { s, b, items } = fixture();
    const third = add(s, "Third fact");
    const id = nominate(s, third, b);
    reviewConflict(s, "user", { id, action: "confirm", expected: "possible" });
    expect(() => repairMaintenance(s, { items, keep: b })).toThrow(/changed/);
  });
  it("an outgoing manual conflict on the proposed winner prevents a grouped repair", () => {
    const s = freshStore();
    const [winner, third] = [add(s, "Active"), add(s, "Other")].sort();
    if (!winner || !third) throw Error("missing fixture");
    const id = nominate(s, add(s, "Prior"), winner);
    captureMaintenance(s);
    const items = [{ id, ax: 1, bx: 1 }];
    linkMemories(s, "user", { from: winner, to: third, kind: "conflicts_with" });
    expect(() => repairMaintenance(s, { items, keep: winner })).toThrow(/changed/);
  });
  it("failed audit writes roll back changes, history and tracking together", () => {
    const { s, apply } = fixture();
    s.db.exec(
      "create trigger fail_log before insert on conflict_action begin select raise(abort,'simulated disk failure'); end",
    );
    expect(apply).toThrow(/simulated disk failure/);
    expect(maintenanceReport(s)).toMatchObject({ remaining: 1, history: [] });
    expect(s.db.prepare("select count(*) from link").pluck().get()).toBe(0);
    s.db.exec("drop trigger fail_log");
    expect(apply().remaining).toBe(0);
  });
  it("duplicates in a batch cannot partially apply", () => {
    const { s, items } = fixture();
    expect(() => repairMaintenance(s, { items: [...items, ...items] })).toThrow(/changed/);
    expect(maintenanceReport(s)).toMatchObject({ remaining: 1, history: [] });
  });
  it("a second writer editing the target after preview invalidates the batch", () => {
    const { s, b, apply } = fixture();
    const other = openStore({ dataDir: s.dataDir });
    try {
      updateMemory(other, "user", { id: b, pinned: true });
    } finally {
      other.close();
    }
    expect(apply).toThrow(/changed/);
    expect(maintenanceReport(s).history).toHaveLength(0);
  });
  it("verified backup, restart, search, undo and restoration preserve both originals", async () => {
    const { s, apply } = fixture();
    const backup = await backupNow(s, { verify: true, prune: false });
    apply();
    const find = (store: Store, include_superseded = false) =>
      searchMemory(
        store,
        "codex",
        { query: "Compiler", include_superseded },
        { vectors: "if-loaded" },
      );
    expect(await find(s)).toHaveLength(1);
    expect(await find(s, true)).toHaveLength(2);
    s.close();
    const reopened = openStore({ dataDir: s.dataDir });
    try {
      expect(maintenanceReport(reopened).remaining).toBe(0);
      expect(undoMaintenance(reopened, { id: 1 }).remaining).toBe(1);
      expect(await find(reopened)).toHaveLength(2);
      await restoreBackup(reopened, backup);
      expect(maintenanceReport(reopened)).toMatchObject({ history: [], remaining: 1 });
      expect(reopened.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(reopened.db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      reopened.close();
    }
  });
  it("does not apply suggestions across scopes with identical facts", () => {
    const s = freshStore();
    setUpkeep(s, true, true, false);
    const p = createProject(s, "user", { name: "Client" }).id;
    const q = createProject(s, "user", { name: "Server" }).id;
    const ids = [
      [p, q],
      [p, null],
      [null, q],
    ].map(([x, y]) => nominate(s, add(s, "fact", x), add(s, "fact", y), "same"));
    automate(s, ids);
    expect(maintenanceReport(s)).toMatchObject({ open: 3, history: [] });
  });
  it.each(["decision", "preference", "note", "event"] as const)(
    "never automatically retires a %s",
    (kind) => {
      const s = freshStore();
      setUpkeep(s, true, true, false);
      const a = saveMemoryRow(s.db, "codex", {
        title: "Compiler",
        body: "Same",
        kind,
        projectId: null,
        pinned: false,
      }).id;
      automate(s, [nominate(s, a, add(s, "Same"), "same")]);
      expect(maintenanceReport(s).history).toHaveLength(0);
    },
  );
  it("checks a thousand synthetic comparisons and a second pass without duplicate work", () => {
    const s = freshStore();
    setUpkeep(s, true, true, false);
    const ids = writeTx(s, () =>
      Array.from({ length: 1000 }, (_, i) => {
        const title = `Package${i}`;
        const a = add(s, `${title} version is 1.0`);
        const b = add(
          s,
          `${title} version changed from 1.0 to 2.0${i % 2 ? " and keep the workaround" : ""}`,
        );
        return nominate(s, a, b);
      }),
    );
    expect(captureMaintenance(s)).toMatchObject({ total: 1000, remaining: 1000 });
    for (let i = 0; i < ids.length; i += 100) automate(s, ids.slice(i, i + 100));
    automate(s, ids);
    const result = maintenanceReport(s);
    expect(result.history).toHaveLength(500);
    expect(result.remaining).toBe(500);
    expect(result.open).toBe(500);
    expect(s.db.prepare("select count(*) from ai_run").pluck().get()).toBe(0);
  }, 60000);
});
