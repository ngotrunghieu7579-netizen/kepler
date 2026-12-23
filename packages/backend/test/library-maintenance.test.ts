import { describe, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { readConfig } from "../src/config.js";
import { recordJudgements } from "../src/contradictions/candidates.js";
import { type Store, writeTx } from "../src/db/open.js";
import {
  autoMaintain,
  captureMaintenance,
  maintenanceReport,
  repairMaintenance,
  undoMaintenance,
} from "../src/maintenance/library.js";
import { saveMemoryRow, updateMemory } from "../src/ops/memory.js";
import { reviewConflict, reviewCounts, reviewPage } from "../src/ops/reviews.js";
import { freshStore } from "./helpers.js";

function add(
  s: Store,
  body: string,
  title = "Desktop",
  pinned = false,
  failedWhy: string | null = null,
) {
  const fields = { title, body, kind: "fact" as const, projectId: null, pinned, failedWhy };
  return saveMemoryRow(s.db, "codex", fields).id;
}
function compare(
  s: Store,
  a: string,
  b: string,
  verdict: "same" | "replaced" | "conflict" = "same",
) {
  return recordJudgements(
    s.db,
    [
      {
        claim: a,
        other: b,
        verdict,
        point: "Version difference",
        newer: verdict === "replaced" ? b : null,
      },
    ],
    new Map([
      [a, 1],
      [b, 1],
    ]),
    () => 1,
  );
}
function pair(s: Store) {
  return writeTx(s, () => compare(s, add(s, "Same fact"), add(s, "Same fact")));
}
describe("library repair", () => {
  it("tracks every underlying comparison while displayed counts change and upkeep is turned off", () => {
    const s = freshStore();
    setUpkeep(s, true, false, false);
    writeTx(s, () => {
      for (let i = 0; i < 101; i++) {
        const a = add(s, "Before");
        compare(s, a, add(s, "After"), "replaced");
        if (i < 51) compare(s, a, add(s, "Later"), "replaced");
      }
      for (let i = 0; i < 76; i++) compare(s, add(s, "A"), add(s, "B"), "conflict");
      for (let i = 0; i < 4; i++) pair(s);
      for (let i = 0; i < 2; i++)
        s.db
          .prepare("update conflict_review set model='checkout',verdict=null where id=?")
          .run(pair(s)[0]);
    });
    expect(reviewCounts(s)).toMatchObject({ total: 183, alerts: 2 });
    expect(maintenanceReport(s)).toMatchObject({ open: 234, total: 0 });
    expect(captureMaintenance(s)).toMatchObject({ total: 234, remaining: 234, additional: 0 });
    setUpkeep(s, false);
    expect(reviewCounts(s).total).toBe(2);
    expect(maintenanceReport(s).remaining).toBe(234);
    pair(s);
    expect(captureMaintenance(s)).toMatchObject({ total: 234, additional: 1 });
  });
  it("applies only the selected update group, then verifies hidden alternatives against current evidence", () => {
    const s = freshStore();
    const [a, b, current, other] = ["before", "before 2", "now", "alternate"].map((x) =>
      add(s, x),
    ) as [string, string, string, string];
    compare(s, a, current, "replaced");
    compare(s, b, current, "replaced");
    compare(s, a, other, "replaced");
    const group = captureMaintenance(s).updates[0];
    if (!group) throw Error("missing group");
    expect(group.choices).toHaveLength(2);
    expect(() => repairMaintenance(s, { keep: other, items: group.choices })).toThrow(/changed/);
    const report = repairMaintenance(s, { keep: current, items: group.choices });
    expect(report.remaining).toBe(1);
    const alt = report.alternatives[0];
    if (!alt) throw Error("missing evidence");
    const receipt = {
      verify: alt.token,
      reason: "The old status was replaced and both current observations agree.",
    };
    expect(repairMaintenance(s, receipt).remaining).toBe(0);
    expect(() => repairMaintenance(s, receipt)).toThrow(/changed/);
    updateMemory(s, "codex", { id: other, body: "changed again" });
    expect(maintenanceReport(s).remaining).toBe(1);
    expect(() => repairMaintenance(s, receipt)).toThrow(/changed/);
  });
  it.each([0, 1])("never replaces a failed approach by itself (marked: %s)", (marked) => {
    const s = freshStore();
    setUpkeep(s, true, true, false);
    const why = (side: number) => (side === marked ? "It locked the file." : null);
    const ids = writeTx(s, () => {
      const a = add(s, "Same fact", "Desktop", false, why(0));
      return compare(s, a, add(s, "Same fact", "Desktop", false, why(1)));
    });
    expect(ids).toHaveLength(1);
    writeTx(s, () => autoMaintain(s, ids, readConfig(s.dataDir).ai.consentId));
    expect(captureMaintenance(s)).toMatchObject({ ready: [], history: [] });
  });
  it("rejects a stale provider grant and never promotes assisted mode", () => {
    const s = freshStore();
    expect(() => setUpkeep(s, true, true, false, "openai")).toThrow(/Provider changed/);
    setUpkeep(s, true);
    const ids = pair(s);
    writeTx(s, () => autoMaintain(s, ids, readConfig(s.dataDir).ai.consentId));
    expect(maintenanceReport(s).history).toHaveLength(0);
  });
  it("only acts on the current autonomous grant and undo restores the pair with a hold", () => {
    const s = freshStore();
    setUpkeep(s, true, true, false);
    const ids = pair(s);
    const grant = readConfig(s.dataDir).ai.consentId;
    setUpkeep(s, true, true, false);
    writeTx(s, () => autoMaintain(s, ids, grant));
    expect(maintenanceReport(s).history).toHaveLength(0);
    const run = () => writeTx(s, () => autoMaintain(s, ids, readConfig(s.dataDir).ai.consentId));
    run();
    run();
    expect(maintenanceReport(s).history).toHaveLength(1);
    expect(reviewCounts(s).total).toBe(0);
    undoMaintenance(s, { id: 1 });
    run();
    expect(reviewCounts(s).total).toBe(1);
    expect(s.db.prepare("select count(*) from link").pluck().get()).toBe(0);
    expect(() => undoMaintenance(s, { id: 1 })).toThrow(/changed/);
  });
  it("rejects a stale batch atomically, supports explicit decisions offline and preserves holds", () => {
    const s = freshStore();
    pair(s);
    pair(s);
    const { ready } = captureMaintenance(s);
    expect(ready).toHaveLength(2);
    const [first, second] = ready;
    if (!first || !second) throw Error("missing fixtures");
    const row = reviewPage(s, { offset: 0, id: second.id })?.row;
    if (!row) throw Error("missing review");
    updateMemory(s, "user", { id: row.a, pinned: true });
    expect(() => repairMaintenance(s, { items: ready })).toThrow(/changed/);
    expect(maintenanceReport(s).history).toHaveLength(0);
    reviewConflict(s, "user", {
      id: row.id,
      expected: "possible",
      action: "context",
      reason: "Distinct contexts",
    });
    expect(maintenanceReport(s).remaining).toBe(1);
    expect(repairMaintenance(s, { items: [first] }).remaining).toBe(0);
    expect(undoMaintenance(s, { id: 1 }).remaining).toBe(1);
  });
  it("protects pins, partial updates, ambiguous dates, and independent facts", () => {
    const s = freshStore();
    setUpkeep(s, true, true, false);
    writeTx(s, () => {
      const ids = [
        ...compare(s, add(s, "Same", "Desktop", true), add(s, "Same")),
        ...compare(
          s,
          add(s, "App version is 1.0. Keep the workaround."),
          add(s, "App version changed from 1.0 to 2.0"),
          "replaced",
        ),
        ...compare(s, add(s, "App version is 1.0"), add(s, "App version is 2.0"), "replaced"),
        ...compare(
          s,
          add(s, "App version is 1.0"),
          add(s, "Web version changed from 1.0 to 2.0"),
          "replaced",
        ),
        ...compare(
          s,
          add(s, "App version is 1.0"),
          add(s, "App version changed from 1.0 to 2.0"),
          "replaced",
        ),
      ];
      autoMaintain(s, ids, readConfig(s.dataDir).ai.consentId);
    });
    expect(maintenanceReport(s).history).toHaveLength(1);
    expect(reviewCounts(s).total).toBe(4);
    const old = s.db.prepare("select other_id from maintenance_change").pluck().get() as string;
    updateMemory(s, "user", { id: old, pinned: true });
    expect(() => undoMaintenance(s, { id: 1 })).toThrow(/changed/);
  });
});
