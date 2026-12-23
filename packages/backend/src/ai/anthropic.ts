// Anthropic with the user's own key (Messages API). The SDK is loaded on first use, so hooks and
// the worker don't pay for it.
import {
  count,
  DEFAULT_TIMEOUT_MS,
  fromError,
  guardedFetch,
  type ProviderOptions,
  parseReply,
} from "./shared.js";
import type { AskProvider, Usage } from "./types.js";

/** Above this the SDK refuses a long call that doesn't stream. */
const STREAM_ABOVE_TOKENS = 8_000;

export function anthropicProvider(options: ProviderOptions = {}): AskProvider {
  return async (input) => {
    try {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      const key = input.key as string;
      // Everything the SDK would otherwise read from the environment is set here.
      const client = new Anthropic({
        apiKey: key,
        baseURL: "https://api.anthropic.com",
        webhookKey: null,
        logLevel: "off",
        fetch: guardedFetch("https://api.anthropic.com", ["x-api-key", key], options.fetch),
        // Set, so the SDK's tracing variables (which can carry content) are not read.
        openTelemetry: false,
        maxRetries: 0,
      });
      const params = {
        model: input.model,
        max_tokens: input.maxOutput,
        system: input.system,
        messages: [{ role: "user" as const, content: input.prompt }],
        output_config: {
          effort:
            input.task === "conflicts" || input.task === "memories"
              ? ("medium" as const)
              : ("low" as const),
          format: { type: "json_schema" as const, schema: input.schema },
        },
      };
      const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const message =
        input.maxOutput > STREAM_ABOVE_TOKENS
          ? await client.messages
              // A stream's `timeout` covers only its start: the signal bounds the whole reply.
              .stream(params, { timeout, signal: AbortSignal.timeout(timeout) })
              .finalMessage()
          : await client.messages.create(params, { timeout });
      const u = message.usage;
      const usage: Usage = {
        input:
          count(u?.input_tokens) +
          count(u?.cache_creation_input_tokens) +
          count(u?.cache_read_input_tokens),
        output: count(u?.output_tokens),
      };
      // As a string: the API may send reasons newer than the SDK's types.
      const stop = message.stop_reason as string | null;
      if (stop === "refusal")
        return { kind: "refused", detail: "Anthropic declined to answer.", usage };
      if (stop === "max_tokens" || stop === "model_context_window_exceeded")
        return { kind: "cut_off", detail: "Anthropic's reply was cut off.", usage };
      if (stop === "schema_enforcement_failed")
        return {
          kind: "invalid",
          detail: "Anthropic's reply was not the JSON asked for.",
          usage,
        };
      const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return parseReply("Anthropic", text, usage);
    } catch (error) {
      return fromError("Anthropic", error);
    }
  };
}

export const anthropic: AskProvider = anthropicProvider();
