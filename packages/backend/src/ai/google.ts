// Google with the user's own key (Interactions API). The SDK is loaded on first use.
import {
  count,
  DEFAULT_TIMEOUT_MS,
  fromError,
  guardedFetch,
  notReady,
  type ProviderOptions,
  parseReply,
  type SdkError,
} from "./shared.js";
import type { AskProvider, Usage } from "./types.js";

/** Google answers a bad key with 400, not 401. */
const badKey = (e: SdkError): boolean =>
  e.status === 400 &&
  /API_KEY_INVALID|API key not valid|API key expired/i.test(
    `${String(e.message)} ${JSON.stringify(e.error)}`,
  );

export function googleProvider(options: ProviderOptions = {}): AskProvider {
  return async (input) => {
    try {
      // With this set, the SDK prints every request, key and prompt included. There is no option
      // that turns it off, so the variable goes, from this process only.
      delete process.env.GOOGLE_GENAI_DEBUG;
      const { GoogleGenAI } = await import("@google/genai");
      const key = input.key as string;
      // Everything the SDK would otherwise read from the environment is set here; guardedFetch
      // drops what it still adds (x-goog-user-project, an access token).
      const client = new GoogleGenAI({
        apiKey: key,
        vertexai: false,
        apiVersion: "v1beta",
        httpOptions: {
          baseUrl: "https://generativelanguage.googleapis.com/",
          fetch: guardedFetch(
            "https://generativelanguage.googleapis.com",
            ["x-goog-api-key", key],
            options.fetch,
          ),
        },
      });
      const interaction = await client.interactions.create(
        {
          model: input.model,
          input: input.prompt,
          system_instruction: input.system,
          store: false,
          response_format: { type: "text", mime_type: "application/json", schema: input.schema },
          generation_config: { thinking_level: "minimal", max_output_tokens: input.maxOutput },
        },
        { timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxRetries: 0 },
      );
      const u = interaction.usage;
      // Cached tokens are part of the input count; thoughts are billed as output.
      const usage: Usage = {
        input: count(u?.total_input_tokens) + count(u?.total_tool_use_tokens),
        output: count(u?.total_output_tokens) + count(u?.total_thought_tokens),
      };
      const status: string = interaction.status;
      const stepErrors = (interaction.steps ?? []).flatMap((s) =>
        s.type === "model_output" && s.error ? [s.error] : [],
      );
      if (/safety|prohibited|blocked|blocklist|recitation/i.test(JSON.stringify(stepErrors)))
        return { kind: "refused", detail: "Google declined to answer.", usage };
      if (status === "incomplete" || status === "budget_exceeded")
        return { kind: "cut_off", detail: "Google's reply was cut off.", usage };
      if (status !== "completed")
        return { kind: "failed", detail: "Google could not complete the reply." };
      return parseReply("Google", interaction.output_text ?? "", usage);
    } catch (error) {
      if (badKey((error ?? {}) as SdkError)) return notReady("key_rejected");
      return fromError("Google", error);
    }
  };
}

export const google: AskProvider = googleProvider();
