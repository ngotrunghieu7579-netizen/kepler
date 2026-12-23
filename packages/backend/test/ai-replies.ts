// Replies for fakeAsk that answer whatever a conflict check or a sorting run actually asked.
import type { AskInput } from "../src/ai/types.js";
import type { Verdict } from "../src/contradictions/judge.js";
import { ok } from "./fake-ask.js";

/** The quoted memories of a request: reference to title. */
export function quotedTitles(prompt: string): Map<string, string> {
  if (prompt.includes("Pairs to judge") || prompt.includes("Focus pairs"))
    return new Map(
      [...prompt.matchAll(/^(m\d+)\.0 (.*)$/gm)].map((m) => [m[1] as string, m[2] as string]),
    );
  return new Map(
    [...prompt.matchAll(/<memory ref="(m\d+)"[^>]*>\ntitle: (.*)\n/g)].map((m) => [
      m[1] as string,
      m[2] as string,
    ]),
  );
}

/** The pairs a conflict check asked about, as references. */
export function askedPairs(prompt: string): [string, string][] {
  if (prompt.lastIndexOf("Focus pairs") > prompt.lastIndexOf("Pairs to judge"))
    return [
      ...prompt.slice(prompt.lastIndexOf("Focus pairs")).matchAll(/^(m\d+)\.\d+ (m\d+)\.\d+$/gm),
    ].map((m) => [m[1] as string, m[2] as string]);
  const list = prompt.slice(prompt.lastIndexOf("Pairs to judge"));
  return [...list.matchAll(/^(m\d+) with (.*)$/gm)].flatMap((line) =>
    (line[2] as string).split(", ").map((b): [string, string] => [line[1] as string, b]),
  );
}

export function citation(first: string, second: string, verdict: Verdict) {
  const relation = {
    fine: "compatible",
    same: "identical",
    replaced: "superseded",
    conflict: "incompatible",
  }[verdict];
  return `${first} ${relation} ${second}`;
}

/** Answers every pair with one verdict, or with what `of` says for the two titles. */
export const verdicts =
  (of: Verdict | ((a: string, b: string) => Verdict)) =>
  ({ prompt }: AskInput) => {
    const titles = quotedTitles(prompt);
    const pairs: string[] = [];

    for (const [a, b] of askedPairs(prompt)) {
      const verdict =
        typeof of === "string" ? of : of(titles.get(a) as string, titles.get(b) as string);
      pairs.push(citation(`${a}.0`, `${b}.0`, verdict));
    }
    return ok({ pairs });
  };
