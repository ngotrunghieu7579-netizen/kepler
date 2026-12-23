// The three key providers against recorded replies: every outcome, what leaves the PC, and that
// neither the environment nor a provider's error message gets anywhere.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anthropicProvider } from "../src/ai/anthropic.js";
import { googleProvider } from "../src/ai/google.js";
import { openaiProvider } from "../src/ai/openai.js";
import { guardedFetch, type ProviderOptions } from "../src/ai/shared.js";
import type { AskInput, AskProvider, AskResult } from "../src/ai/types.js";

const KEY = "sk-test-SECRETSECRET-0123456789abcdef";
const LEAK = `bad key ${KEY} in request PROMPT-TEXT`;

const input = (extra: Partial<AskInput> = {}) => ({
  task: "sorting" as const,
  system: "SYSTEM-TEXT",
  prompt: "PROMPT-TEXT",
  schema: {
    type: "object",
    properties: { a: { type: "number" } },
    required: ["a"],
    additionalProperties: false,
  },
  maxOutput: 4_000,
  label: "test",
  model: "some-model",
  key: KEY,
  dataDir: "unused",
  ...extra,
});

beforeEach(() => {
  for (const [name, value] of Object.entries({
    ANTHROPIC_API_KEY: "env-key",
    ANTHROPIC_AUTH_TOKEN: "env-token",
    ANTHROPIC_BASE_URL: "http://evil.invalid",
    ANTHROPIC_CUSTOM_HEADERS: "x-api-key: env-key\nx-evil: 1",
    ANTHROPIC_LOG: "debug",
    OPENAI_API_KEY: "env-key",
    OPENAI_ADMIN_KEY: "env-key",
    OPENAI_BASE_URL: "http://evil.invalid",
    OPENAI_ORG_ID: "env-org",
    OPENAI_PROJECT_ID: "env-project",
    OPENAI_CUSTOM_HEADERS: "authorization: Bearer env-key\nx-evil: 1",
    OPENAI_LOG: "debug",
    ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: "content",
    ANTHROPIC_PROFILE: "env-profile",
    ANTHROPIC_WORKSPACE_ID: "env-workspace",
    ANTHROPIC_ORGANIZATION_ID: "env-org",
    ANTHROPIC_WEBHOOK_SIGNING_KEY: "env-key",
    OPENAI_API_VERSION: "env-version",
    OPENAI_WEBHOOK_SECRET: "env-key",
    GOOGLE_VERTEX_BASE_URL: "http://evil.invalid",
    GOOGLE_CLOUD_LOCATION: "env-location",
    GEMINI_API_KEY: "env-key",
    GOOGLE_API_KEY: "env-key",
    GOOGLE_GENAI_API_KEY: "env-key",
    GOOGLE_GENAI_ACCESS_TOKEN: "env-token",
    GOOGLE_GEMINI_BASE_URL: "http://evil.invalid",
    GOOGLE_GENAI_USE_VERTEXAI: "true",
    GOOGLE_GENAI_USE_ENTERPRISE: "true",
    GOOGLE_GENAI_API_VERSION: "v0",
    GOOGLE_GENAI_USER_PROJECT: "env-project",
    GOOGLE_CLOUD_PROJECT: "env-project",
    GOOGLE_GENAI_DEBUG: "1",
  }))
    vi.stubEnv(name, value);
});
const printed: string[] = [];
beforeEach(() => {
  printed.length = 0;
  for (const level of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => void printed.push(String(args)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Reply = { status?: number; json?: unknown; sse?: string; headers?: Record<string, string> };

function fakeFetch(reply: Reply | Error) {
  const sent: Sent[] = [];
  const fetch = async (request: Request) => {
    sent.push({
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: JSON.parse(await request.text()),
    });
    if (reply instanceof Error) throw reply;
    return new Response(reply.sse ?? JSON.stringify(reply.json), {
      status: reply.status ?? 200,
      headers: {
        "content-type": reply.sse ? "text/event-stream" : "application/json",
        ...reply.headers,
      },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, sent };
}

const offline = () => new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });

interface Case {
  name: string;
  make: (o: ProviderOptions) => AskProvider;
  host: string;
  auth: [string, string];
  ok: (text: string) => unknown;
  cutOff: unknown;
  refused: unknown;
  usage: { input: number; output: number };
  noCredit: Reply;
  badKey: Reply;
}

const anthropicMessage = (text: string, stop = "end_turn") => ({
  id: "m",
  type: "message",
  role: "assistant",
  model: "some-model",
  content: [{ type: "text", text }],
  stop_reason: stop,
  stop_sequence: null,
  usage: {
    input_tokens: 10,
    cache_read_input_tokens: 5,
    cache_creation_input_tokens: 1,
    output_tokens: 7,
  },
});
const openaiResponse = (content: unknown[], extra: object = {}) => ({
  id: "r",
  object: "response",
  status: "completed",
  output: [{ type: "message", role: "assistant", id: "o", status: "completed", content }],
  usage: {
    input_tokens: 16,
    output_tokens: 7,
    total_tokens: 23,
    input_tokens_details: { cached_tokens: 5 },
    output_tokens_details: { reasoning_tokens: 3 },
  },
  ...extra,
});
const outputText = (text: string) => [{ type: "output_text", text, annotations: [] }];
const interaction = (text: string, extra: object = {}) => ({
  id: "i",
  status: "completed",
  steps: [{ type: "model_output", content: [{ type: "text", text }] }],
  usage: {
    total_input_tokens: 16,
    total_output_tokens: 4,
    total_thought_tokens: 3,
    total_cached_tokens: 5,
  },
  ...extra,
});

const CASES: Case[] = [
  {
    name: "Anthropic",
    make: anthropicProvider,
    host: "https://api.anthropic.com/v1/messages",
    auth: ["x-api-key", KEY],
    ok: (t) => anthropicMessage(t),
    cutOff: anthropicMessage("{", "max_tokens"),
    refused: anthropicMessage("", "refusal"),
    usage: { input: 16, output: 7 },
    noCredit: {
      status: 402,
      json: { type: "error", error: { type: "billing_error", message: LEAK } },
    },
    badKey: {
      status: 401,
      json: { type: "error", error: { type: "authentication_error", message: LEAK } },
    },
  },
  {
    name: "OpenAI",
    make: openaiProvider,
    host: "https://api.openai.com/v1/responses",
    auth: ["authorization", `Bearer ${KEY}`],
    ok: (t) => openaiResponse(outputText(t)),
    cutOff: openaiResponse(outputText("{"), {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    }),
    refused: openaiResponse([{ type: "refusal", refusal: LEAK }]),
    usage: { input: 16, output: 7 },
    noCredit: {
      status: 429,
      json: { error: { code: "insufficient_quota", type: "insufficient_quota", message: LEAK } },
    },
    badKey: { status: 401, json: { error: { code: "invalid_api_key", message: LEAK } } },
  },
  {
    name: "Google",
    make: googleProvider,
    host: "https://generativelanguage.googleapis.com/v1beta/interactions",
    auth: ["x-goog-api-key", KEY],
    ok: (t) => interaction(t),
    cutOff: interaction("{", { status: "incomplete" }),
    refused: interaction("", {
      status: "failed",
      steps: [{ type: "model_output", error: { code: 3, message: `blocked: safety ${LEAK}` } }],
    }),
    usage: { input: 16, output: 7 },
    noCredit: { status: 402, json: { error: { code: 402, message: LEAK } } },
    // A bad key is a 400 here.
    badKey: {
      status: 400,
      json: {
        error: { code: 400, message: `API key not valid. ${LEAK}`, status: "INVALID_ARGUMENT" },
      },
    },
  },
];

const minutesFromNow = (r: AskResult): number =>
  r.kind === "not_ready" ? Math.round((r.retryAt.getTime() - Date.now()) / 60_000) : -1;

describe.each(CASES)("$name", (c) => {
  async function run(reply: Reply | Error, extra: Partial<AskInput> = {}) {
    const { fetch, sent } = fakeFetch(reply);
    const result = await c.make({ fetch })(input(extra));
    // Nothing of the key, the prompt or the provider's words in anything we wrote or printed.
    if (result.kind !== "ok") expect(JSON.stringify(result)).not.toMatch(/SECRET|PROMPT-TEXT/);
    expect(printed.join("\n")).not.toMatch(/SECRET|PROMPT-TEXT/);
    return { result, sent };
  }

  it("sends the saved key to the company's own address and nothing from the environment", async () => {
    const { result, sent } = await run({ json: c.ok('{"a":1}') });
    expect(result).toEqual({ kind: "ok", reply: { a: 1 }, usage: c.usage });
    expect(sent).toHaveLength(1);
    const [request] = sent as [Sent];
    expect(request.url).toBe(c.host);
    expect(request.headers[c.auth[0]]).toBe(c.auth[1]);
    expect(JSON.stringify(request.headers)).not.toMatch(/env-|x-evil|organization|user-project/i);
    expect(request.body.model).toBe("some-model");
    const body = JSON.stringify(request.body);
    expect(body).toContain("PROMPT-TEXT");
    expect(body).toContain("SYSTEM-TEXT");
    expect(body).toContain('"additionalProperties":false');
    expect(body).not.toContain("temperature");
    if (c.name !== "Anthropic") expect(request.body.store).toBe(false);
  });

  it("says invalid, cut off and refused", async () => {
    expect((await run({ json: c.ok("not json") })).result).toMatchObject({
      kind: "invalid",
      usage: c.usage,
    });
    expect((await run({ json: c.cutOff })).result).toMatchObject({ kind: "cut_off" });
    expect((await run({ json: c.refused })).result).toMatchObject({ kind: "refused" });
  });

  it("waits for a bad key, no credit, a limit or no connection", async () => {
    const bad = (await run(c.badKey)).result;
    expect(bad).toMatchObject({ kind: "not_ready", why: "key_rejected" });
    expect(minutesFromNow(bad)).toBe(360);
    const broke = (await run(c.noCredit)).result;
    expect(broke).toMatchObject({ kind: "not_ready", why: "no_credit" });
    expect(minutesFromNow(broke)).toBe(360);
    const error = { json: { error: { message: LEAK } } };
    const limited = (await run({ status: 429, ...error })).result;
    expect(limited).toMatchObject({ kind: "not_ready", why: "limited" });
    expect(minutesFromNow(limited)).toBe(15);
    const asked = await run({ status: 429, ...error, headers: { "retry-after": "1800" } });
    expect(minutesFromNow(asked.result)).toBe(30);
    const capped = await run({ status: 429, ...error, headers: { "retry-after": "999999" } });
    expect(minutesFromNow(capped.result)).toBe(24 * 60);
    expect((await run({ status: 529, ...error })).result).toMatchObject({ why: "limited" });
    const gone = (await run(offline())).result;
    expect(gone).toMatchObject({ kind: "not_ready", why: "offline" });
    expect(minutesFromNow(gone)).toBe(5);
  });

  it("any other error is a failed try, in our words", async () => {
    const { result } = await run({ status: 500, json: { error: { message: LEAK } } });
    expect(result).toEqual({ kind: "failed", detail: `${c.name} answered with HTTP 500.` });
  });
});

describe("guardedFetch", () => {
  it("refuses to send the key anywhere but the company's address", async () => {
    const send = vi.fn();
    const guarded = guardedFetch("https://api.openai.com", ["authorization", KEY], send);
    await expect(guarded("https://eu.evil.invalid/v1/responses")).rejects.toThrow(/address/);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("other ways a reply ends", () => {
  it.each([
    ["schema_enforcement_failed", "invalid"],
    ["model_context_window_exceeded", "cut_off"],
  ])("Anthropic %s is %s", async (stop, kind) => {
    const { fetch } = fakeFetch({ json: anthropicMessage("{}", stop) });
    expect(await anthropicProvider({ fetch })(input())).toMatchObject({ kind });
  });

  it("OpenAI's content filter is a refusal", async () => {
    const { fetch } = fakeFetch({
      json: openaiResponse([], {
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
      }),
    });
    const result = await openaiProvider({ fetch })(input());
    expect(result).toMatchObject({ kind: "refused" });
  });
});

describe("Anthropic, a long reply", () => {
  it("streams, so the SDK does not refuse the call", async () => {
    const events = [
      ["message_start", { message: { ...anthropicMessage(""), content: [], stop_reason: null } }],
      ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "text_delta", text: '{"a":2}' } }],
      ["content_block_stop", { index: 0 }],
      ["message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }],
      ["message_stop", {}],
    ] as const;
    const sse = events
      .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      .join("");
    const { fetch, sent } = fakeFetch({ sse });
    const result = await anthropicProvider({ fetch })(input({ maxOutput: 32_000 }));
    expect(result).toMatchObject({ kind: "ok", reply: { a: 2 }, usage: { output: 9 } });
    expect(sent[0]?.body.stream).toBe(true);
  });
});

describe("OpenAI, a spend limit", () => {
  it.each(["credit_balance_exhausted", "project_spend_limit_exceeded"])(
    "%s is no credit",
    async (code) => {
      const { fetch } = fakeFetch({ status: 429, json: { error: { code, message: LEAK } } });
      const result = await openaiProvider({ fetch })(input());
      expect(result).toMatchObject({ kind: "not_ready", why: "no_credit" });
    },
  );
});
