import type { Ask, AskInput, AskResult } from "../src/ai/types.js";

/**
 * A stand-in for ask(): gives the replies in order (the last one repeats) and keeps every call.
 * A reply may be computed from the request, or be a whole AskResult for a call that goes wrong.
 */
export function fakeAsk(...replies: (AskResult | ((input: AskInput) => AskResult))[]) {
  const calls: AskInput[] = [];
  const ask: Ask = async (_store, input) => {
    calls.push(input);
    const next = replies[Math.min(calls.length, replies.length) - 1];
    if (!next) throw new Error("fakeAsk was given no reply");
    return typeof next === "function" ? next(input) : next;
  };
  return { ask, calls };
}

export const ok = (reply: unknown): AskResult => ({
  kind: "ok",
  reply,
  usage: { input: 100, output: 10 },
});
