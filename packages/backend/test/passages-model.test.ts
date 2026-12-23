// Optional offline evaluation. Only point KEPLER_PASSAGE_TEST_MODELS at a local
// models directory containing Xenova. The database and all notes are synthetic.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { candidates } from "../src/contradictions/candidates.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { embed, MODEL_ID } from "../src/embed/model.js";
import { embedPassages } from "../src/embed/passages.js";
import { drain } from "../src/jobs/worker.js";
import { saveMemory } from "../src/ops/memory.js";
import { searchMemory } from "../src/ops/search.js";
import { freshStore, saved } from "./helpers.js";

const filler =
  "Prepare the vegetables. Clean the chopping board. Set aside the carrots and peppers. ".repeat(
    24,
  );
const cases = [
  [
    "The west entrance must remain locked after sunset.",
    "nighttime door access",
    "The west entrance must remain open after sunset.",
    "conflict",
  ],
  [
    "Do not print customer addresses on invoices.",
    "billing privacy",
    "Always print customer addresses on invoices.",
    "conflict",
  ],
  [
    "The service was renamed from Northwind to Harbor.",
    "Northwind rename",
    "Harbor was once known as Northwind.",
    "compatible",
  ],
  [
    "Bicycle storage is free except on weekends.",
    "weekend bike parking fees",
    "Bicycle storage is free on weekdays.",
    "compatible",
  ],
  [
    "Backups run at midnight and remote copies expire in five days.",
    "retention period for offsite backups",
    "Remote copies expire in thirty days.",
    "conflict",
  ],
  [
    "All training takes place in the red classroom.",
    "training location",
    "The red classroom has new windows.",
    "compatible",
  ],
  [
    "Only managers may approve reimbursements.",
    "expense approvals",
    "Any employee may approve reimbursements.",
    "conflict",
  ],
  [
    "The deployment file is named Atlas.toml.",
    "Atlas.toml",
    "The deployment file Atlas.toml is documented.",
    "compatible",
  ],
] as const;
const unrelated = [
  "Store a bicycle in the cellar.",
  "Backup copies include photos.",
  "The front door is wooden.",
  "Use addresses on shipping labels.",
  "Sign up for training.",
  "Travel expenses vary.",
  "A west facing classroom.",
  "The invoice date is printed.",
  "Access to the greenhouse is free.",
  "The old port at sunset.",
];
const models = process.env.KEPLER_PASSAGE_TEST_MODELS;
it.skipIf(!models)(
  "measures buried facts with the local multilingual model",
  async () => {
    if (!models) return;
    const s = freshStore();
    cpSync(join(models, MODEL_ID), join(s.dataDir, "models", MODEL_ID), { recursive: true });
    try {
      vi.stubEnv("KEPLER_FACT_SEARCH", "1");
      vi.stubEnv("KEPLER_FACT_MAINTENANCE", "1");
      const notes = [];
      for (const [i, body] of [...cases.map(([text]) => filler + text), ...unrelated].entries()) {
        const title = i < cases.length ? `Recipe ${i}` : `Other ${i - cases.length}`;
        notes.push(
          saved(await saveMemory(s, "user", { title, body, force: true }, { vectorCheck: false })),
        );
      }
      const jobs = await drain({ store: s, handlers: embedHandlers });
      expect(jobs.failed).toBe(0);
      const results = [];
      for (const mode of ["0", "1"]) {
        vi.stubEnv("KEPLER_FACT_SEARCH", mode);
        vi.stubEnv("KEPLER_FACT_MAINTENANCE", mode);
        const topFive: number[] = [],
          found: number[] = [];
        for (const [i, [, query, body]] of cases.entries()) {
          const id = notes[i]?.id;
          const hits = await searchMemory(s, "codex", { query, limit: 5 });
          if (hits.some((h) => h.id === id)) topFive.push(i);
          const [v] = await embed(s.dataDir, [`Policy\n${body}`], "passage");
          if (!v) throw Error("Missing test vector");
          const queries = (await embedPassages(s.dataDir, body)).map((p) => p.vector);
          const matches = candidates(s.db, { body, title: "Policy", projectId: null }, v, false, {
            queries,
            dataDir: s.dataDir,
          });
          if (matches.some((m) => m.id === id)) found.push(i);
        }
        results.push({ topFive, found });
      }
      const [base, next] = results;
      if (!base || !next) throw Error("Missing comparison");
      expect(next.topFive).toEqual(expect.arrayContaining(base.topFive));
      expect(next.topFive.length).toBeGreaterThan(base.topFive.length);
      expect(next.found).toEqual(expect.arrayContaining(base.found));
      const issues = (list: number[]) => list.filter((i) => cases[i]?.[3] === "conflict");
      expect(issues(next.found).length).toBeGreaterThan(issues(base.found).length);
      console.log("Retrieval fixture", results);
    } finally {
      vi.unstubAllEnvs();
    }
  },
  60000,
);
