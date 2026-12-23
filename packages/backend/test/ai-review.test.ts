// The review's blockers: consent read with the provider, an unreadable settings file, our own
// timeouts, the abort signal, waiting jobs after a settings change, and a change during a call.
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropic } from "../src/ai/anthropic.js";
import { ask } from "../src/ai/ask.js";
import { claudeCodeProvider } from "../src/ai/claude-code.js";
import { google } from "../src/ai/google.js";
import { writeKey } from "../src/ai/keys.js";
import { callsToday } from "../src/ai/limits.js";
import { openai } from "../src/ai/openai.js";
import { waitOrThrow } from "../src/ai/outcome.js";
import { guardedFetch } from "../src/ai/shared.js";
import type { AskInput, AskProvider, AskResult, Provider } from "../src/ai/types.js";
import { setUpkeep, syncUpkeep } from "../src/ai/upkeep.js";
import { readConfig, writeAiConfig } from "../src/config.js";
import { judge } from "../src/contradictions/judge.js";
import { setMeta } from "../src/db/meta.js";
import { type Store, writeTx } from "../src/db/open.js";
import { upkeepOn } from "../src/db/reviews.js";
import { createHost } from "../src/host/host.js";
import { enqueue, type JobKind } from "../src/jobs/queue.js";
import { claudeNotReadyUntil, markNotReady, notReadyWhy } from "../src/jobs/state.js";
import { drain, type JobHandler, startupUpkeep } from "../src/jobs/worker.js";
import { aiSettings, setAi, setAiKey, setCallsPerDay, testAi } from "../src/ops-app-only/ai.js";
import { ok } from "./fake-ask.js";
import { freshDataDir, freshStore } from "./helpers.js";

const KEY = "sk-review-0123456789abcdefghij";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const input = (task: AskInput["task"] = "sorting"): AskInput => ({
  task,
  system: "s",
  prompt: "p",
  schema: {},
  maxOutput: 100,
  label: "x",
});

function providers(run: AskProvider = async () => ok({})) {
  const called: Provider[] = [];
  const one =
    (name: Provider): AskProvider =>
    (i) => {
      called.push(name);
      return run(i);
    };
  return {
    called,
    map: {
      "claude-code": one("claude-code"),
      anthropic: one("anthropic"),
      openai: one("openai"),
      google: one("google"),
    },
  };
}

const config = (store: Store, text: string) =>
  writeFileSync(join(store.dataDir, "config.json"), text);
const runs = (store: Store) =>
  store.db.prepare("select outcome from ai_run").pluck().all() as string[];
const failOn = (store: Store) =>
  store.db.exec(
    `create temp trigger stuck before insert on meta when new.key='conflict_model'
 begin select raise(abort,'database is locked'); end`,
  );

describe("consent", () => {
  it.each(["conflicts", "sorting", "memories"] as const)(
    "%s is refused when the provider was not agreed to, and the mirror is put right",
    async (task) => {
      const store = freshStore();
      writeTx(store, () => setMeta(store.db, "conflict_model", "ai")); // a restored backup
      const { called, map } = providers();
      expect(await ask(store, input(task), map)).toMatchObject({
        kind: "not_ready",
        why: "upkeep_off",
      });
      expect(called).toEqual([]);
      expect(upkeepOn(store.db)).toBe(false);
      // Summaries go on: no global mark, and they need no agreement.
      expect(claudeNotReadyUntil(store.db)).toBeNull();
      expect((await ask(store, input("summary"), map)).kind).toBe("ok");
    },
  );

  it("an agreement for one company doesn't cover another", async () => {
    const store = freshStore();
    setUpkeep(store, true);
    config(store, JSON.stringify({ ai: { provider: "openai", upkeep: "claude-code" } }));
    writeKey("openai", KEY);
    const { called, map } = providers();
    expect(await ask(store, input(), map)).toMatchObject({ why: "upkeep_off" });
    expect(called).toEqual([]);
  });

  it("Settings shows what config.json says, not the database's copy", () => {
    const store = freshStore();
    writeTx(store, () => setMeta(store.db, "conflict_model", "ai"));
    expect(aiSettings(store).upkeep).toBe(false);
  });

  it("if the database can't be put right, the job still waits past a lingering worker", async () => {
    const store = freshStore();
    writeTx(store, () => setMeta(store.db, "conflict_model", "ai"));
    failOn(store);
    const result = await ask(store, input(), providers().map);
    // The worker lingers 10 minutes: a shorter wait would have it claim the job over and over.
    expect(result.kind === "not_ready" && result.retryAt.getTime() - Date.now()).toBeGreaterThan(
      10 * 60_000,
    );
  });

  it.each([null, "false", 0, {}, []].map((sorting) => ({ sorting })))(
    "malformed sorting consent $sorting does not grant access",
    async ({ sorting }) => {
      const store = freshStore();
      config(
        store,
        JSON.stringify({ ai: { provider: "claude-code", upkeep: "claude-code", sorting } }),
      );
      syncUpkeep(store);
      const { called, map } = providers();
      expect(await ask(store, input(), map)).toMatchObject({ why: "upkeep_off" });
      expect(called).toEqual([]);
    },
  );
  it("a legacy grant with no sorting preference retains the existing permission", async () => {
    const store = freshStore();
    config(store, JSON.stringify({ ai: { provider: "claude-code", upkeep: "claude-code" } }));
    syncUpkeep(store);
    const { called, map } = providers();
    await ask(store, input(), map);
    expect(called).toHaveLength(1);
  });
  it("a restored backup with upkeep on sends nothing, and the job does not loop", async () => {
    const store = freshStore();
    writeTx(store, () => {
      setMeta(store.db, "conflict_model", "ai");
      setMeta(store.db, "ai_sorting", "on");
      enqueue(store.db, "sort_memories", {});
    });
    const { called, map } = providers();
    const handler: JobHandler = async (s) => {
      const r = await ask(s, input(), map);
      return r.kind === "ok" ? "done" : waitOrThrow(r);
    };
    const result = await drain({ store, handlers: { sort_memories: handler } });
    expect(result.claimed).toBe(1);
    expect(called).toEqual([]);
  });

  it("a worker whose sync failed runs no upkeep job", async () => {
    const store = freshStore();
    writeTx(store, () => setMeta(store.db, "conflict_model", "ai"));
    writeTx(store, () => enqueue(store.db, "sort_memories", {}));
    failOn(store);
    const blockedKinds = startupUpkeep(store);
    expect(blockedKinds).toEqual<JobKind[]>(["check_conflicts", "sort_memories"]);
    const handler = vi.fn<JobHandler>(async () => "done");
    await drain({ store, handlers: { sort_memories: handler }, blockedKinds });
    expect(handler).not.toHaveBeenCalled();
  });

  it("a sync that fails does not stop the host", () => {
    const store = freshStore();
    writeTx(store, () => setMeta(store.db, "conflict_model", "ai"));
    failOn(store);
    const errors: Error[] = [];
    const host = createHost(store, { onError: (e) => errors.push(e) });
    expect(errors.map((e) => e.message)).toEqual(["database is locked"]);
    host.close();
  });
});

describe("a settings file that can't be read", () => {
  const broken: [string, (store: Store) => void][] = [
    ["not JSON", (s) => config(s, "{ not json")],
    ["not an object", (s) => config(s, "[]")],
    ["an unknown provider", (s) => config(s, '{"ai":{"provider":"Anthropic"}}')],
    ["ai that is not an object", (s) => config(s, '{"ai":"openai"}')],
    ["unreadable", (s) => mkdirSync(join(s.dataDir, "config.json"))],
  ];

  it.each(broken)("%s: nothing is sent, and Settings says so", async (_name, breakIt) => {
    const store = freshStore();
    breakIt(store);
    const { called, map } = providers();
    for (const task of ["summary", "sorting", "test"] as const)
      expect(await ask(store, input(task), map)).toMatchObject({
        kind: "not_ready",
        why: "settings_unreadable",
      });
    expect(called).toEqual([]);
    expect(aiSettings(store).notReady?.why).toBe("settings_unreadable");
    // Everything else goes on with the defaults.
    expect(readConfig(store.dataDir).summarizer.model).toBe("haiku");
    // And nothing turns this into a choice of Claude Code by rewriting the file.
    expect(() => setCallsPerDay(store, { calls: 5 })).toThrow(/config\.json/);
  });

  it("choosing a provider again repairs a file with an unknown one", () => {
    const store = freshStore();
    config(store, '{"ai":{"provider":"nope"}}');
    expect(setAi(store, { provider: "claude-code", model: "haiku" }).notReady).toBeNull();
  });

  it("does not turn upkeep off or drop its queued jobs", () => {
    const store = freshStore();
    setUpkeep(store, true);
    config(store, "{ half written");
    expect(syncUpkeep(store)).toBe(false);
    expect(upkeepOn(store.db)).toBe(true);
  });

  it.each([null, "{}", '{"summarizer":{"model":"sonnet"}}', '﻿{"ai":{}}'])(
    "%j is fine",
    async (text) => {
      const store = freshStore();
      if (text !== null) config(store, text);
      const { called, map } = providers();
      expect((await ask(store, input("summary"), map)).kind).toBe("ok");
      expect(called).toEqual(["claude-code"]);
    },
  );
});

describe("retries and timeouts, as in production", () => {
  const all = { anthropic, openai, google };
  const call = (provider: keyof typeof all, timeoutMs?: number) =>
    all[provider]({
      ...input(),
      model: "m",
      key: KEY,
      dataDir: "unused",
      ...(timeoutMs ? { timeoutMs } : {}),
    });

  /** Stubs the network. A null reply hangs until the request is aborted. */
  function network(reply: (() => Response | Error) | null) {
    const sent = vi.fn(async (request: Request, init?: RequestInit) => {
      if (!reply) {
        const signal = init?.signal ?? request.signal;
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      }
      const out = (reply as () => Response | Error)();
      if (out instanceof Error) throw out;
      return out;
    });
    vi.stubGlobal("fetch", sent);
    return sent;
  }
  const status = (code: number) => () =>
    new Response('{"error":{"message":"x"}}', {
      status: code,
      headers: { "content-type": "application/json", "retry-after": "0" },
    });
  const cannot = (code: string) => () => new TypeError("fetch failed", { cause: { code } });

  describe.each(["anthropic", "openai", "google"] as const)("%s", (provider) => {
    it.each([429, 500, 503])("sends one request for a %i", async (code) => {
      const sent = network(status(code));
      await call(provider);
      expect(sent).toHaveBeenCalledTimes(1);
    });

    it("our own timeout is a failed try, after one request", async () => {
      const sent = network(null);
      expect(await call(provider, 200)).toMatchObject({ kind: "failed" });
      expect(sent).toHaveBeenCalledTimes(1);
    });

    it.each(["ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT"])(
      "%s, after the connection opened, is a failed try",
      async (code) => {
        network(cannot(code));
        expect(await call(provider)).toMatchObject({ kind: "failed" });
      },
    );

    it.each(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"])(
      "%s is offline",
      async (code) => {
        const sent = network(cannot(code));
        expect(await call(provider)).toMatchObject({ kind: "not_ready", why: "offline" });
        expect(sent).toHaveBeenCalledTimes(1);
      },
    );
  });

  it.each([1, 2])("charges verification to the same daily budget of %i", async (callsPerDay) => {
    const store = freshStore();
    writeAiConfig(store.dataDir, { provider: "claude-code", upkeep: "claude-code", callsPerDay });
    const fake = providers(async () => ok({ pairs: ["m1.0 revised m2.0"] }));
    const note = (id: string) => ({ id, title: id, body: id, kind: "fact", createdAt: "2026" });
    const result = await judge(
      store,
      (s, input) => ask(s, input, fake.map),
      [{ claim: note("old"), neighbours: [note("new")] }],
      "conflicts",
    );
    expect(fake.called).toHaveLength(callsPerDay);
    expect(callsToday(store.db)).toBe(callsPerDay);
    expect(result).toMatchObject(
      callsPerDay === 1
        ? {
            kind: "ok",
            complete: false,
            judgements: [
              {
                verdict: "conflict",
                newer: null,
                point: expect.stringContaining("Review manually"),
              },
            ],
          }
        : { kind: "ok", complete: true, judgements: [{ verdict: "replaced", newer: "new" }] },
    );
  });
  it("a timed-out call is recorded and counts toward the daily limit", async () => {
    const store = freshStore();
    writeAiConfig(store.dataDir, { provider: "openai" });
    writeKey("openai", KEY);
    writeAiConfig(store.dataDir, { upkeep: "openai" });
    network(null);
    const result = await ask(store, { ...input(), timeoutMs: 200 });
    expect(result.kind).toBe("failed");
    expect(runs(store)).toEqual(["failed"]);
    expect(callsToday(store.db)).toBe(1);
    expect(claudeNotReadyUntil(store.db)).toBeNull();
  });

  it("a long, streamed Anthropic reply that stalls is one failed, counted try", async () => {
    const store = freshStore();
    writeAiConfig(store.dataDir, { provider: "anthropic" });
    writeKey("anthropic", KEY);
    const start = {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "m",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    };
    const sent = vi.fn(async (request: Request, init?: RequestInit) => {
      const signal = init?.signal ?? request.signal;
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(
            new TextEncoder().encode(`event: message_start\ndata: ${JSON.stringify(start)}\n\n`),
          );
          signal.addEventListener("abort", () => stream.error(signal.reason));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", sent);
    const result = await ask(store, { ...input("summary"), maxOutput: 16_000, timeoutMs: 300 });
    expect(result).toMatchObject({ kind: "failed" });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(runs(store)).toEqual(["failed"]);
  });

  it("Claude Code is told not to retry", async () => {
    const dir = freshDataDir();
    const bin = join(dir, "claude.mjs");
    writeFileSync(
      bin,
      `process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify(process.env.CLAUDE_CODE_MAX_RETRIES ?? null) })));`,
    );
    const run = claudeCodeProvider({ env: { ...process.env, KEPLER_CLAUDE_BIN: bin } });
    expect(await run({ ...input(), model: "haiku", dataDir: dir })).toMatchObject({ reply: "0" });
  });

  it.each([
    ["API Error: Connection error. (ECONNRESET)", "failed"],
    ["API Error: Request timed out. Connection error.", "failed"],
    ["API Error: Connection error. (getaddrinfo ENOTFOUND api.anthropic.com)", "not_ready"],
  ])("Claude Code: %s is %s", async (text, kind) => {
    const dir = freshDataDir();
    const bin = join(dir, "claude.mjs");
    const reply = JSON.stringify({ type: "result", is_error: true, result: text });
    writeFileSync(
      bin,
      `process.stdin.resume(); process.stdin.on("end", () => { console.log(${JSON.stringify(reply)}); process.exit(1); });`,
    );
    const run = claudeCodeProvider({ env: { ...process.env, KEPLER_CLAUDE_BIN: bin } });
    expect(await run({ ...input(), model: "haiku", dataDir: dir })).toMatchObject({ kind });
  });
});

describe("guardedFetch and the abort signal", () => {
  it.each(["init", "request"])("passes the %s's signal to fetch itself", async (from) => {
    const send = vi.fn(async (_r: Request, _i?: RequestInit) => new Response());
    const guarded = guardedFetch("http://x.invalid", ["a", "b"], send as never);
    const signal = new AbortController().signal;
    if (from === "init") await guarded("http://x.invalid/", { signal });
    else {
      const request = new Request("http://x.invalid/", { signal });
      await guarded(request);
      expect(send.mock.calls[0]?.[1]?.signal).toBe(request.signal);
      return;
    }
    expect(send.mock.calls[0]?.[1]?.signal).toBe(signal);
  });

  it("still aborts after the garbage collector has run", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const server = createServer(() => {}).listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const guarded = guardedFetch(origin, ["x-key", "k"]);
    const calls = Array.from({ length: 8 }, () =>
      Promise.race([
        guarded(origin, { method: "POST", body: "x", signal: AbortSignal.timeout(600) }).then(
          () => "answered",
          () => "aborted",
        ),
        new Promise((r) => setTimeout(() => r("hung"), 3_000)),
      ]),
    );
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 80));
      gc();
    }
    expect(await Promise.all(calls)).toEqual(Array(8).fill("aborted"));
    server.closeAllConnections();
    server.close();
  });
});

describe("waiting jobs after a settings change", () => {
  const HOUR = 3_600_000;
  function waiting() {
    const store = freshStore();
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    writeTx(store, () => {
      store.db.prepare("delete from job").run();
      const add = (kind: JobKind, n: number, ms: number) =>
        enqueue(store.db, kind, { n }, { runAfter: later(ms) });
      add("summarize_session", 1, 6 * HOUR);
      add("check_conflicts", 2, 6 * HOUR);
      add("sort_memories", 3, 6 * HOUR);
      add("review_skill", 4, 6 * HOUR);
      add("sort_memories", 5, 8 * 60_000); // saves being gathered into one call
      add("summarize_session", 6, 6 * HOUR);
      store.db.prepare(`update job set attempts=1 where payload='{"n":6}'`).run();
      markNotReady(store.db, new Date(Date.now() + 6 * HOUR), "key_rejected");
    });
    const due = () =>
      (
        store.db
          .prepare("select json_extract(payload,'$.n') from job where run_after<=? order by 1")
          .pluck()
          .all(new Date().toISOString()) as number[]
      ).join();
    return { store, due };
  }

  it.each([
    ["a saved key", (s: Store) => setAiKey(s, { provider: "openai", key: KEY })],
    ["another model", (s: Store) => setAi(s, { provider: "claude-code", model: "sonnet" })],
    ["a higher limit", (s: Store) => setCallsPerDay(s, { calls: 500 })],
    ["no limit", (s: Store) => setCallsPerDay(s, { calls: null })],
  ])("%s makes them due", (_what, change) => {
    const { store, due } = waiting();
    change(store);
    expect(due()).toBe("1,2,3,4");
  });

  it("a lower limit leaves them", () => {
    const { store, due } = waiting();
    setCallsPerDay(store, { calls: 5 });
    expect(due()).toBe("");
    expect(notReadyWhy(store.db)?.why).toBe("key_rejected");
  });
});

describe("a setting changed during a call", () => {
  const rejected: AskResult = {
    kind: "not_ready",
    why: "key_rejected",
    retryAt: new Date(Date.now() + 6 * 3_600_000),
  };

  it.each([
    ["model", (s: Store) => void writeAiConfig(s.dataDir, { model: "other" })],
    ["provider", (s: Store) => void writeAiConfig(s.dataDir, { provider: "openai" })],
  ])("the old %s's refusal marks nothing", async (_what, change) => {
    const store = freshStore();
    const { map } = providers(async () => {
      change(store);
      return rejected;
    });
    const result = await ask(store, input("summary"), map);
    expect(claudeNotReadyUntil(store.db)).toBeNull();
    // And the job comes back soon, not in six hours.
    expect(result.kind === "not_ready" && result.retryAt.getTime() - Date.now()).toBeLessThan(
      60_000,
    );
  });

  it("the old model's success clears no mark", async () => {
    const store = freshStore();
    const { map } = providers(async () => {
      writeAiConfig(store.dataDir, { model: "other" });
      writeTx(store, () => markNotReady(store.db, new Date(Date.now() + 3_600_000), "limited"));
      return ok({});
    });
    await ask(store, input("summary"), map);
    expect(notReadyWhy(store.db)?.why).toBe("limited");
    expect(runs(store)).toEqual(["ok"]);
  });
});

describe("testAi", () => {
  it("says until when", async () => {
    const retryAt = new Date(Date.now() + 1_800_000);
    const result = await testAi(freshStore(), async () => ({
      kind: "not_ready",
      why: "limited",
      retryAt,
    }));
    expect(result).toMatchObject({ ok: false, why: "limited", until: retryAt.toISOString() });
  });
});
