// Offline comparison of synthetic conflict-check traffic. Node 24, no provider or data folder.
// Pipe to a tokenizer. The reference request builder is from the reviewed PR #63 merge.
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { buildRequest, judge, MAX_GROUPS } from "../packages/backend/src/contradictions/judge.ts";

const original = execFileSync(
  "git",
  ["show", "61f0bfae94faab86abb6811d20ce4c505e33a402:packages/backend/src/contradictions/judge.ts"],
  { encoding: "utf8" },
);
const baseline = await import(
  `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(original)).toString("base64")}`
);
const notes = Array.from({ length: 96 }, (_, i) => ({
  id: String(i),
  title: `Package ${i % 8} build ${i}`,
  kind: "fact",
  project: "Desktop",
  createdAt: "2026-12-22",
  body: `The Windows build of package ${i % 8} completed at revision ${i}. The installer and the command line client both passed the clean installation check.`,
}));
// Same unordered pairs, with jobs from eight projects of work arriving interleaved or in order.
for (const scenario of ["one edit", "interleaved", "sequential", "disjoint"]) {
  const results = [];
  for (const current of [false, true]) {
    const api = current ? { buildRequest, judge } : baseline;
    const calls = [];
    const done = new Set();
    const queue =
      scenario === "one edit"
        ? notes.slice(0, 1)
        : scenario === "sequential"
          ? [...notes].sort((a, b) => (a.id % 8) - (b.id % 8))
          : [...notes];
    const key = (a, b) => [a.id, b.id].sort().join("/");
    const load = (claim) => ({
      claim,
      neighbours: notes.filter(
        (n) =>
          n !== claim &&
          (scenario === "disjoint"
            ? Number(n.id) === (Number(claim.id) ^ 1)
            : n.id % 8 === claim.id % 8) &&
          !done.has(key(claim, n)),
      ),
    });
    while (queue.length) {
      const first = load(queue.shift());
      if (!first.neighbours.length) continue;
      const batch = [first];
      const waiting = queue.slice(0, current ? 128 : 40);
      if (current)
        waiting.sort(
          (a, b) => Number(first.neighbours.includes(b)) - Number(first.neighbours.includes(a)),
        );
      for (const note of waiting.slice(0, 40)) {
        if (batch.length === (current ? MAX_GROUPS : 8)) break;
        const group = load(note);
        if (group.neighbours.length && !api.buildRequest([...batch, group]).trimmed)
          batch.push(group);
      }
      const request = api.buildRequest(batch);
      const ids = new Map([...request.refs].map(([ref, id]) => [id, ref]));
      const fine = [],
        pairs = [];
      for (const { claim, other } of request.asked.values()) {
        const a = ids.get(claim),
          b = ids.get(other);
        done.add([claim, other].sort().join("/"));
        if ((Number(claim) + Number(other)) % 17 === 0)
          pairs.push(
            current
              ? `${a}.1 incompatible ${b}.1`
              : { a, b, verdict: "conflict", newer: null, point: "Build outcomes differ." },
          );
        else if (current) pairs.push(`${a}.1 events ${b}.1`);
        else fine.push(`${a} ${b}`);
      }
      const reply = current ? { pairs } : { pairs, fine };
      const result = await api.judge(
        {},
        async (_store, input) => {
          const response =
            current && input.label.startsWith("conflict verification")
              ? { pairs: pairs.filter((p) => p.includes(" incompatible ")) }
              : reply;
          calls.push([
            input.system,
            input.prompt,
            JSON.stringify(input.schema),
            JSON.stringify(response),
          ]);
          return { kind: "ok", reply: response, usage: { input: 0, output: 0 } };
        },
        batch,
        "conflicts",
      );
      if (result.judgements.length !== request.asked.size || (current && !result.complete))
        throw Error("Coverage changed");
      for (const { claim } of batch.slice(1)) queue.splice(queue.indexOf(claim), 1);
    }
    results.push({ calls, pairs: [...done].sort() });
  }
  if (JSON.stringify(results[0].pairs) !== JSON.stringify(results[1].pairs))
    throw Error("Pair set changed");
  console.log(
    JSON.stringify({
      scenario,
      pairs: results[0].pairs.length,
      requests: results.map((r) => r.calls),
    }),
  );
}
