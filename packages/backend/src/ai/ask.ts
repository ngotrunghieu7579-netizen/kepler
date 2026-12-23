// The one way Memento reaches an AI model. It reads the user's single choice, applies the daily
// limit, and records what left the PC: one network.log line and one ai_run row, never any text.
import { randomUUID } from "node:crypto";
import { readAiChoice } from "../config.js";
import { type Store, writeTx } from "../db/open.js";
import { clearClaudeNotReady, markNotReady } from "../jobs/state.js";
import { appendLog } from "../logs.js";
import { anthropic } from "./anthropic.js";
import { claudeCode } from "./claude-code.js";
import { google } from "./google.js";
import { readKey } from "./keys.js";
import { localDay, overDailyLimit } from "./limits.js";
import { openai } from "./openai.js";
import {
  type AiTask,
  type AskInput,
  type AskProvider,
  type AskResult,
  PROVIDER_NAME,
  type Provider,
} from "./types.js";
import { syncUpkeep } from "./upkeep.js";

const PROVIDER: Record<Provider, AskProvider> = {
  "claude-code": claudeCode,
  anthropic,
  openai,
  google,
};
/** After a missing key the user has to act: settings clear the mark, so this is only a fallback. */
const NO_KEY_RETRY_MS = 60 * 60_000;
/** A broken config.json is usually being edited: look again soon. */
const UNREADABLE_RETRY_MS = 5 * 60_000;
/**
 * The mirror is off after the re-sync, so the job is not claimed again. If the re-sync failed, this
 * is longer than a worker lingers (10 minutes), so it skips the kind instead of asking every minute.
 */
const UPKEEP_OFF_RETRY_MS = 60 * 60_000;
/** After a change during the call, the job asks again with the new settings. */
const CHANGED_RETRY_MS = 5_000;
/** These send saved memories for upkeep, which the user agrees to per company. */
const UPKEEP_TASKS: readonly AiTask[] = ["conflicts", "sorting", "memories"];

const inMs = (ms: number): Date => new Date(Date.now() + ms);

/** Asks the chosen model once. Never throws, and never falls back to another provider. */
export async function ask(
  store: Store,
  input: AskInput,
  providers: Record<Provider, AskProvider> = PROVIDER,
): Promise<AskResult> {
  // One read decides both the company and whether it may have saved memories.
  const { ai, unreadable } = readAiChoice(store.dataDir);
  if (unreadable) {
    const retryAt = inMs(UNREADABLE_RETRY_MS);
    writeTx(store, () => markNotReady(store.db, retryAt, "settings_unreadable"));
    return { kind: "not_ready", why: "settings_unreadable", retryAt };
  }
  const { provider, model } = ai;
  if (
    UPKEEP_TASKS.includes(input.task) &&
    (ai.upkeep !== provider || (input.task === "sorting" && ai.sorting === false))
  ) {
    try {
      // The database still said on (a restored backup, a file edited by hand).
      syncUpkeep(store);
    } catch {
      // Nothing is sent either way.
    }
    return { kind: "not_ready", why: "upkeep_off", retryAt: inMs(UPKEEP_OFF_RETRY_MS) };
  }
  const counted = !["summary", "test"].includes(input.task);
  if (counted && overDailyLimit(store)) {
    return { kind: "not_ready", why: "daily_limit", retryAt: localDay(new Date(), 1) };
  }
  let key: string | undefined;
  if (provider !== "claude-code") {
    key = readKey(provider) ?? undefined;
    if (!key) {
      const retryAt = new Date(Date.now() + NO_KEY_RETRY_MS);
      writeTx(store, () => markNotReady(store.db, retryAt, "no_key"));
      return { kind: "not_ready", why: "no_key", retryAt };
    }
  }
  // Hold a slot across the asynchronous send. A crashed request costs a slot until midnight.
  const ticket = randomUUID();
  // Keep the reservation and its completed usage on the same local day.
  let started = new Date();
  if (
    counted &&
    !writeTx(store, () => {
      started = new Date();
      if (overDailyLimit(store, started)) return false;
      store.db
        .prepare("delete from maintenance_reservation where at < ?")
        .run(localDay(started).toISOString());
      store.db
        .prepare("insert into maintenance_reservation(id,at) values(?,?)")
        .run(ticket, started.toISOString());
      return true;
    })
  )
    return { kind: "not_ready", why: "daily_limit", retryAt: localDay(new Date(), 1) };
  appendLog(
    store.dataDir,
    "network.log",
    `${input.label} via ${PROVIDER_NAME[provider]} (${model})`,
  );
  let result: AskResult;
  try {
    result = await providers[provider]({ ...input, model, key, dataDir: store.dataDir });
  } catch {
    // A provider must not throw. If one does, its message could quote the request: never keep it.
    result = { kind: "failed", detail: `${PROVIDER_NAME[provider]} failed unexpectedly.` };
  }
  // An answer about settings that are no longer in use says nothing about the ones that are.
  const now = readAiChoice(store.dataDir);
  const changed =
    now.unreadable ||
    now.ai.provider !== provider ||
    now.ai.model !== model ||
    (UPKEEP_TASKS.includes(input.task) &&
      (now.ai.upkeep !== provider ||
        now.ai.consentId !== ai.consentId ||
        now.ai.sorting !== ai.sorting ||
        now.ai.autonomous !== ai.autonomous)) ||
    (provider !== "claude-code" && readKey(provider) !== key);
  if (changed && result.kind === "not_ready")
    result = { ...result, retryAt: inMs(CHANGED_RETRY_MS) };
  writeTx(store, () => {
    if (counted) store.db.prepare("delete from maintenance_reservation where id=?").run(ticket);
    if (result.kind === "not_ready") {
      if (!changed) markNotReady(store.db, result.retryAt, result.why);
      return;
    }
    if (!changed) clearClaudeNotReady(store.db);
    const usage = "usage" in result ? result.usage : { input: 0, output: 0 };
    store.db
      .prepare(
        "insert into ai_run(task,provider,model,outcome,input_tokens,output_tokens,at,duration_ms) values(?,?,?,?,?,?,?,?)",
      )
      .run(
        input.task,
        provider,
        model,
        result.kind,
        usage.input,
        usage.output,
        started.toISOString(),
        Math.max(0, Date.now() - started.getTime()),
      );
  });
  if (changed && UPKEEP_TASKS.includes(input.task))
    return { kind: "not_ready", why: "upkeep_off", retryAt: inMs(CHANGED_RETRY_MS) };
  return result;
}
