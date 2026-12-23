// Settings → AI: the one provider and model, its key, and AI upkeep. App-only: the MCP server never
// imports this folder, so no agent can read or change any of it.
import { z } from "zod";
import { ask } from "../ai/ask.js";
import { deleteKey, hasKey, writeKey } from "../ai/keys.js";
import { callsToday, localDay } from "../ai/limits.js";
import {
  type Ask,
  DEFAULT_MODEL,
  MODELS,
  type NotReady,
  PROVIDER_NAME,
  PROVIDERS,
  type Provider,
} from "../ai/types.js";
import { syncUpkeep } from "../ai/upkeep.js";
import { CALLS_PER_DAY, readAiChoice, readConfig, writeAiConfig } from "../config.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { notReadyWhy, releaseAiWait } from "../jobs/state.js";

const provider = z.enum(PROVIDERS);
const keyProvider = provider.exclude(["claude-code"]);
export const setAiInput = z.object({ provider, model: z.string().min(1) });
export const setAiKeyInput = z.object({
  provider: keyProvider,
  key: z.string().trim().min(1).max(500),
});
export const aiKeyInput = z.object({ provider: keyProvider });
export const setUpkeepInput = z.object({
  on: z.boolean(),
  expectedProvider: provider.optional(),
  autonomous: z.boolean().optional(),
  sorting: z.boolean().optional(),
});
export const setCallsPerDayInput = z.object({
  calls: z.number().int().min(CALLS_PER_DAY.min).max(CALLS_PER_DAY.max).nullable(),
});
export type SetAiInput = z.input<typeof setAiInput>;
export type SetAiKeyInput = z.input<typeof setAiKeyInput>;
export type AiKeyInput = z.input<typeof aiKeyInput>;

export interface AiSettings {
  provider: Provider;
  model: string;
  providers: {
    id: Provider;
    name: string;
    models: { id: string; label: string; price: readonly [number, number] | null }[];
    defaultModel: string;
    needsKey: boolean;
    /** Whether a key is saved. The key itself never leaves the host. */
    hasKey: boolean;
  }[];
  upkeep: boolean;
  autonomous?: boolean;
  sorting?: boolean;
  usage?: { calls: number; input: number; output: number; estimate: number | null };
  callsPerDay: number | null;
  callsToday: number;
  /** ISO time. Null when the AI is ready as far as Memento knows. */
  notReady: { why: NotReady; until: string } | null;
  queued: { conflicts: number; sorting: number };
}
/** The result of one tiny test call. */
export type AiTest =
  | { ok: true }
  /** `until`: ISO time the wait ends, when the reason is a wait. */
  | { ok: false; why: NotReady | "failed"; detail: string; until?: string };

function maintenanceUsage(store: Store) {
  const rows = store.db
    .prepare(
      "select provider,model,count(*) calls,sum(input_tokens) input,sum(output_tokens) output,min(input_tokens+output_tokens) minimum from ai_run where task in ('conflicts','memories','sorting') and at>=? group by provider,model",
    )
    .all(localDay(new Date()).toISOString()) as {
    provider: Provider;
    model: string;
    calls: number;
    input: number;
    output: number;
    minimum: number;
  }[];
  let estimate: number | null = 0;
  let calls = 0,
    input = 0,
    output = 0;
  for (const row of rows) {
    const price = MODELS[row.provider]?.find((model) => model.id === row.model)?.price;
    if (!price || !row.minimum) estimate = null;
    else if (estimate !== null)
      estimate += (price[0] * row.input + price[1] * row.output) / 1_000_000;
    calls += row.calls;
    input += row.input;
    output += row.output;
  }
  return { calls, input, output, estimate };
}
export function aiSettings(store: Store): AiSettings {
  const { ai, unreadable } = readAiChoice(store.dataDir);
  const marked = notReadyWhy(store.db);
  // The file says it, not the mark: shown as soon as it breaks, gone as soon as it is fixed.
  const waiting = unreadable
    ? { why: "settings_unreadable" as const, until: new Date(Date.now() + 5 * 60_000) }
    : marked?.why === "settings_unreadable"
      ? null
      : marked;
  const queued = (kind: string) =>
    store.db
      .prepare("select count(*) from job where kind=? and status in ('queued','running')")
      .pluck()
      .get(kind) as number;
  return {
    provider: ai.provider,
    model: ai.model,
    providers: PROVIDERS.map((id) => ({
      id,
      name: PROVIDER_NAME[id],
      models: [...MODELS[id]],
      defaultModel: DEFAULT_MODEL[id],
      needsKey: id !== "claude-code",
      hasKey: id !== "claude-code" && hasKey(id),
    })),
    // The file, not the database's copy: after a restore the two differ until a worker starts.
    upkeep: ai.upkeep !== null,
    autonomous: !!ai.autonomous,
    sorting: !!ai.sorting,
    usage: maintenanceUsage(store),
    callsPerDay: ai.callsPerDay,
    callsToday: callsToday(store.db),
    notReady: waiting && { why: waiting.why, until: waiting.until.toISOString() },
    queued: { conflicts: queued("check_conflicts"), sorting: queued("sort_memories") },
  };
}

/** A setting changed: whatever made the AI wait may be gone, so waiting work runs at once. */
function retryNow(store: Store): void {
  writeTx(store, () => releaseAiWait(store.db));
}

export function setAi(store: Store, raw: SetAiInput): AiSettings {
  const { provider, model } = setAiInput.parse(raw);
  const before = readConfig(store.dataDir).ai;
  // A model written into config.json by hand stays usable while it is the one in use.
  const inUse = provider === before.provider && model === before.model;
  if (!inUse && !MODELS[provider].some((m) => m.id === model)) {
    throw new KeplerError("invalid", "Memento doesn't offer that model for this provider.");
  }
  writeAiConfig(store.dataDir, { provider, model });
  syncUpkeep(store);
  retryNow(store);
  return aiSettings(store);
}

export function setAiKey(store: Store, raw: SetAiKeyInput): AiSettings {
  const { provider: id, key } = setAiKeyInput.parse(raw);
  // Anything else can't go in a header, and the SDK's error for it would quote the key.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new KeplerError(
      "invalid",
      "That doesn't look like an API key: it has spaces or unusual characters in it.",
    );
  }
  writeKey(id, key);
  retryNow(store);
  return aiSettings(store);
}

export function removeAiKey(store: Store, raw: AiKeyInput): AiSettings {
  deleteKey(aiKeyInput.parse(raw).provider);
  retryNow(store);
  return aiSettings(store);
}

export function setCallsPerDay(store: Store, raw: { calls: number | null }): AiSettings {
  const { calls } = setCallsPerDayInput.parse(raw);
  const before = readConfig(store.dataDir).ai.callsPerDay;
  writeAiConfig(store.dataDir, { callsPerDay: calls });
  if (before !== null && (calls === null || calls > before)) retryNow(store);
  return aiSettings(store);
}

const WHY: Record<NotReady, string> = {
  not_installed: "Claude Code wasn't found on this computer.",
  signed_out: "Claude Code isn't signed in with a Claude plan.",
  no_key: "No key is saved for this provider.",
  key_rejected: "The provider didn't accept the key.",
  no_credit: "The provider says the account has no credit left.",
  limited: "The provider is limiting requests right now. Try again later.",
  offline: "The provider couldn't be reached. Check your connection.",
  daily_limit: "The daily limit of calls is reached.",
  upkeep_off: "AI upkeep is off for this provider.",
  settings_unreadable: "Memento can't read its settings file, config.json, so nothing is sent.",
};

/** One tiny call to the chosen model, outside the daily limit: the user asked for it. */
export async function testAi(store: Store, run: Ask = ask): Promise<AiTest> {
  const result = await run(store, {
    task: "test",
    system: "This is a connection test. Reply with JSON.",
    prompt: 'Reply with {"ok": true}.',
    schema: {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
      additionalProperties: false,
    },
    maxOutput: 2_000,
    label: "connection test",
    timeoutMs: 60_000,
  });
  if (result.kind === "ok") return { ok: true };
  if (result.kind === "not_ready") {
    const { why, retryAt } = result;
    return { ok: false, why, detail: WHY[why], until: retryAt.toISOString() };
  }
  return { ok: false, why: "failed", detail: result.detail };
}
