// The one contract between Memento's features and whichever AI model the user chose. A feature
// builds a prompt and a schema and gets parsed JSON back; it never learns which provider answered.
// Type-only imports: config.ts (hooks load it) may import this file.
import type { Store } from "../db/open.js";

export const PROVIDERS = ["claude-code", "anthropic", "openai", "google"] as const;
export type Provider = (typeof PROVIDERS)[number];
/** The providers that need the user's own key. */
export type KeyProvider = Exclude<Provider, "claude-code">;

export const DEFAULT_MODEL: Record<Provider, string> = {
  "claude-code": "haiku",
  anthropic: "claude-haiku-5-5",
  openai: "gpt-6-luna",
  google: "gemini-3.5-flash-lite",
};

/** The models Settings offers. `price`: US dollars per million tokens in and out, as of 2026-12. */
export const MODELS: Record<
  Provider,
  readonly { id: string; label: string; price: readonly [number, number] | null }[]
> = {
  "claude-code": [
    { id: "haiku", label: "Haiku", price: null },
    { id: "sonnet", label: "Sonnet", price: null },
  ],
  anthropic: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", price: [0.1, 0.5] },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", price: [2, 10] },
  ],
  openai: [{ id: "gpt-6-luna", label: "GPT-6 Luna", price: [0.1, 0.5] }],
  google: [{ id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", price: [0.3, 2.5] }],
};

export const PROVIDER_NAME: Record<Provider, string> = {
  "claude-code": "Claude Code",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

/**
 * What a call is for. `summary`, `memories` and `test` (Settings' connection test, which the user
 * starts) are outside the daily limit.
 */
export type AiTask = "summary" | "memories" | "conflicts" | "sorting" | "skills" | "test";

/** Plain JSON Schema. Every object lists every property in `required` and sets additionalProperties false. */
export type JsonSchema = Record<string, unknown>;

export interface AskInput {
  task: AiTask;
  system: string;
  /** Untrusted text must already be quoted inside it. */
  prompt: string;
  schema: JsonSchema;
  /** The most the model may write, thinking included. 4,000 suits a batch of verdicts, 16,000 a summary. */
  maxOutput: number;
  /** For network.log: what was sent, never its text. "conflict check (8 memories)". */
  label: string;
  timeoutMs?: number;
}

export interface Usage {
  input: number;
  output: number;
}

export type AskResult =
  /** `reply` is parsed JSON, not yet checked: the feature validates it. */
  | { kind: "ok"; reply: unknown; usage: Usage }
  /** The model answered, but unusably. Counts as a run. */
  | { kind: "invalid" | "cut_off" | "refused"; detail: string; usage: Usage }
  /** Not a failed try: the work waits. */
  | { kind: "not_ready"; why: NotReady; retryAt: Date }
  | { kind: "failed"; detail: string };

export type NotReady =
  | "not_installed"
  | "signed_out"
  | "no_key"
  | "key_rejected"
  | "no_credit"
  | "limited"
  | "offline"
  | "daily_limit"
  /** AI upkeep was not agreed to for this provider: nothing is sent. Not a global mark. */
  | "upkeep_off"
  /** config.json is there but can't be read, so which company to send to is unknown. */
  | "settings_unreadable";

/** What a feature calls (ask.ts). Handlers take it as a parameter, so tests pass test/fake-ask.ts. */
export type Ask = (store: Store, input: AskInput) => Promise<AskResult>;

/** One provider. Never throws. `key` is absent for Claude Code. */
export type AskProvider = (
  input: AskInput & { model: string; key?: string; dataDir: string },
) => Promise<AskResult>;
