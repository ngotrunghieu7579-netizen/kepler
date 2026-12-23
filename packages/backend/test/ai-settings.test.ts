// Settings → AI and ask(): the key goes to the credential store and nowhere else, one provider is
// ever tried, and the daily limit counts maintenance calls only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ask } from "../src/ai/ask.js";
import { type KeyStore, readKey, setKeyStore, writeKey } from "../src/ai/keys.js";
import { callsToday } from "../src/ai/limits.js";
import type { AskInput, AskProvider, AskResult, Provider } from "../src/ai/types.js";
import { setUpkeep } from "../src/ai/upkeep.js";
import { readConfig } from "../src/config.js";
import { writeTx } from "../src/db/open.js";
import { upkeepOn } from "../src/db/reviews.js";
import { createHost } from "../src/host/host.js";
import type { HostMethod } from "../src/host/protocol.js";
import { markNotReady, notReadyWhy } from "../src/jobs/state.js";
import { testAi } from "../src/ops-app-only/ai.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { freshStore } from "./helpers.js";

const KEY = "sk-ant-TOPSECRET-9f8e7d6c5b4a39281706";
const SLICE = KEY.slice(7, 19);

const memory = new Map<string, string>();
const memoryStore: KeyStore = {
  get: (account) => memory.get(account) ?? null,
  set: (account, value) => void memory.set(account, value),
  delete: (account) => void memory.delete(account),
};
setKeyStore(memoryStore);

afterEach(() => {
  memory.clear();
  setKeyStore(memoryStore);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setup() {
  const store = freshStore();
  const logged: unknown[] = [];
  const host = createHost(store, { onError: (e) => logged.push(e), kickWorker: () => false });
  let id = 1;
  const call = async (method: HostMethod, params: unknown): Promise<Answer> =>
    (await host.handle({ id: id++, method, params: params as never })) as never;
  return { store, host, call, logged };
}

/** Every file under the data folder, the database and its WAL included. */
function everyByte(dir: string): string {
  return readdirSync(dir)
    .map((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? everyByte(path) : readFileSync(path, "latin1");
    })
    .join("\n");
}

/** The RPC answer, as far as these tests look at it. */
interface Answer {
  ok: boolean;
  result: {
    ok?: boolean;
    callsPerDay: number | null;
    providers: { id: string; hasKey: boolean }[];
  };
}

const input: AskInput = {
  task: "sorting",
  system: "s",
  prompt: "p",
  schema: {},
  maxOutput: 100,
  label: "sorting (1 memory)",
};

describe("the key", () => {
  it("is in the credential store and nowhere else, whatever the provider answers", async () => {
    const { store, call, logged } = setup();
    const answers: string[] = [];
    const remember = async (method: HostMethod, params: unknown) => {
      const answer = await call(method, params);
      answers.push(JSON.stringify(answer));
      return answer;
    };
    await remember("setAi", { provider: "anthropic", model: "claude-haiku-5-5" });
    const saved = await remember("setAiKey", { provider: "anthropic", key: `  ${KEY}\n` });
    expect(memory.get("anthropic")).toBe(KEY);
    expect(saved.result.providers.find((p) => p.id === "anthropic")?.hasKey).toBe(true);

    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ type: "error", error: { type: "authentication_error", message: KEY } }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
    );
    const test = await remember("testAi", {});
    expect(test.result).toMatchObject({ ok: false, why: "key_rejected" });
    expect(notReadyWhy(store.db)?.why).toBe("key_rejected");
    // Refused keys: too long, and with a space.
    expect((await remember("setAiKey", { provider: "anthropic", key: KEY.repeat(20) })).ok).toBe(
      false,
    );
    expect((await remember("setAiKey", { provider: "openai", key: `${KEY} x` })).ok).toBe(false);
    expect(memory.has("openai")).toBe(false);
    await remember("exportEverything", { dir: join(store.dataDir, "export") });
    await remember("backupNow", {});

    const everything = `${answers.join("\n")}\n${everyByte(store.dataDir)}\n${logged.map(String).join("\n")}`;
    expect(everything).toContain("connection test via Anthropic");
    expect(everything).not.toContain(SLICE);

    const removed = await remember("removeAiKey", { provider: "anthropic" });
    expect(removed.result.providers.every((p) => !p.hasKey)).toBe(true);
    expect(memory.size).toBe(0);
  });

  it("a store that fails says so without the key, and reading gives nothing", async () => {
    const boom = () => {
      throw new Error(`cannot use ${KEY}`);
    };
    setKeyStore({ get: boom, set: boom, delete: boom });
    const { call, logged } = setup();
    const answer = await call("setAiKey", { provider: "google", key: KEY });
    expect(answer).toMatchObject({ ok: false, error: expect.stringContaining("credential store") });
    expect(
      JSON.stringify(answer) + logged.map((e) => `${e} ${(e as Error).cause}`).join(),
    ).not.toContain(SLICE);
    expect(readKey("google")).toBeNull();
    expect(() => writeKey("google", KEY)).toThrow(/credential store/);
  });

  it("is never taken from the environment: without a saved one nothing is sent", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "env-key");
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const { store, call } = setup();
    await call("setAi", { provider: "anthropic", model: "claude-haiku-5-5" });
    setUpkeep(store, true);
    expect(await ask(store, input)).toMatchObject({ kind: "not_ready", why: "no_key" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("settings", () => {
  it("another provider gets the model asked for and turns upkeep off", async () => {
    const { store, call } = setup();
    setUpkeep(store, true);
    expect(upkeepOn(store.db)).toBe(true);
    writeTx(store, () => markNotReady(store.db, new Date(Date.now() + 3_600_000), "limited"));
    const answer = await call("setAi", { provider: "openai", model: "gpt-6-luna" });
    expect(answer.result).toMatchObject({
      provider: "openai",
      model: "gpt-6-luna",
      upkeep: false,
      notReady: null,
    });
    expect(readConfig(store.dataDir).ai.upkeep).toBeNull();
    expect(upkeepOn(store.db)).toBe(false);
  });

  it("takes only offered models, and keeps a hand-written one in use", async () => {
    const { store, call } = setup();
    expect(await call("setAi", { provider: "openai", model: "haiku" })).toMatchObject({
      ok: false,
      code: "invalid",
    });
    const { writeAiConfig } = await import("../src/config.js");
    writeAiConfig(store.dataDir, { model: "claude-opus-4" });
    expect((await call("setAi", { provider: "claude-code", model: "claude-opus-4" })).ok).toBe(
      true,
    );
    expect((await call("setAi", { provider: "claude-code", model: "other" })).ok).toBe(false);
    expect((await call("setCallsPerDay", { calls: null })).result.callsPerDay).toBeNull();
    expect((await call("setCallsPerDay", { calls: 0 })).ok).toBe(false);
  });
});

describe("ask", () => {
  it("charges a request spanning local midnight to its reserved day exactly once", async () => {
    const { store, call } = setup();
    setUpkeep(store, true);
    await call("setCallsPerDay", { calls: 1 });
    const { map } = providers(ok({ ok: true }));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 59));
      const yesterday = ask(store, input, map);
      expect(callsToday(store.db)).toBe(1);
      vi.setSystemTime(new Date(2026, 11, 23, 0, 0, 1));
      const today = ask(store, input, map);
      expect((await yesterday).kind).toBe("ok");
      expect((await today).kind).toBe("ok");
      expect(callsToday(store.db)).toBe(1);
      expect(store.db.prepare("select count(*) from ai_run").pluck().get()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
  function providers(result: AskResult | Error) {
    const called: Provider[] = [];
    const one =
      (name: Provider): AskProvider =>
      async () => {
        called.push(name);
        if (result instanceof Error) throw result;
        return result;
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

  it.each([
    { kind: "failed", detail: "x" },
    { kind: "not_ready", why: "offline", retryAt: new Date(Date.now() + 60_000) },
    new Error(KEY),
  ] as (AskResult | Error)[])("never tries a second provider", async (result) => {
    const { store, call } = setup();
    await call("setAi", { provider: "google", model: "gemini-3.5-flash-lite" });
    setUpkeep(store, true);
    writeKey("google", KEY);
    const { called, map } = providers(result);
    const answer = await ask(store, input, map);
    expect(called).toEqual(["google"]);
    expect(JSON.stringify(answer)).not.toContain(SLICE);
    expect(everyByte(store.dataDir)).not.toContain(SLICE);
  });

  it("the daily limit stops maintenance, not summaries or the connection test", async () => {
    const { store, call } = setup();
    await call("setCallsPerDay", { calls: 1 });
    setUpkeep(store, true);
    const { called, map } = providers(ok({ ok: true }));
    expect((await ask(store, input, map)).kind).toBe("ok");
    expect(await ask(store, input, map)).toMatchObject({ kind: "not_ready", why: "daily_limit" });
    expect((await ask(store, { ...input, task: "summary" }, map)).kind).toBe("ok");
    expect((await ask(store, { ...input, task: "test" }, map)).kind).toBe("ok");
    expect(called).toHaveLength(3);
    expect(callsToday(store.db)).toBe(1);
  });

  it("reserves the last slot before sending, counts pre-save comparisons, and drops late replies", async () => {
    const { store, call } = setup();
    await call("setCallsPerDay", { calls: 1 });
    setUpkeep(store, true, false, false);
    const { called, map } = providers(ok({ ok: true }));
    expect(await ask(store, input, map)).toMatchObject({ why: "upkeep_off" });
    const pending = ask(store, { ...input, task: "memories" }, map);
    const extra = ask(store, { ...input, task: "conflicts" }, map);
    setUpkeep(store, false);
    expect(await extra).toMatchObject({ why: "daily_limit" });
    expect(await pending).toMatchObject({ why: "upkeep_off" });
    expect(callsToday(store.db)).toBe(1);
    expect(called).toHaveLength(1);
  });

  it("shares five slots across forty concurrent calls and all upkeep tasks", async () => {
    const { store, call } = setup();
    await call("setCallsPerDay", { calls: 5 });
    setUpkeep(store, true);
    const { called, map } = providers(ok({ ok: true }));
    const tasks = ["conflicts", "memories", "sorting", "skills"] as const;
    const answers = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        ask(store, { ...input, task: tasks[i % 4] ?? "sorting" }, map),
      ),
    );
    expect(answers.filter((r) => r.kind === "ok")).toHaveLength(5);
    expect(answers.filter((r) => r.kind === "not_ready" && r.why === "daily_limit")).toHaveLength(
      35,
    );
    expect(called).toHaveLength(5);
    expect(callsToday(store.db)).toBe(5);
    expect(store.db.prepare("select count(*) from maintenance_reservation").pluck().get()).toBe(0);
  });

  it.each(["memories", "sorting", "conflicts"] as const)(
    "a revoked and restored grant rejects the old %s answer",
    async (task) => {
      const { store } = setup();
      setUpkeep(store, true, true);
      const { map } = providers(ok({ ok: true }));
      const pending = ask(store, { ...input, task }, map);
      setUpkeep(store, false);
      setUpkeep(store, true, true);
      expect(await pending).toMatchObject({ kind: "not_ready", why: "upkeep_off" });
      expect(callsToday(store.db)).toBe(1);
    },
  );

  it("testAi asks once as a test, and a reply that fails is explained", async () => {
    const { store } = setup();
    const good = fakeAsk(ok({ ok: true }));
    expect(await testAi(store, good.ask)).toEqual({ ok: true });
    expect(good.calls.map((c) => c.task)).toEqual(["test"]);
    const bad = fakeAsk({ kind: "failed", detail: "OpenAI answered with HTTP 500." });
    expect(await testAi(store, bad.ask)).toEqual({
      ok: false,
      why: "failed",
      detail: "OpenAI answered with HTTP 500.",
    });
  });
});
