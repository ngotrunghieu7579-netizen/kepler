// OpenAI with the user's own key (Responses API). The SDK is loaded on first use.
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

/** A 429 that waiting a few minutes will not fix. */
const NO_CREDIT = /^(insufficient_quota|credit_balance_exhausted)$|_spend_limit_exceeded$/;
const noCredit = (e: SdkError): boolean =>
  [e.code, e.type].some((v) => typeof v === "string" && NO_CREDIT.test(v));

export function openaiProvider(options: ProviderOptions = {}): AskProvider {
  return async (input) => {
    try {
      const { default: OpenAI } = await import("openai");
      const key = input.key as string;
      // Everything the SDK would otherwise read from the environment is set here.
      const client = new OpenAI({
        apiKey: key,
        adminAPIKey: null,
        organization: null,
        project: null,
        webhookSecret: null,
        baseURL: "https://api.openai.com/v1",
        logLevel: "off",
        fetch: guardedFetch(
          "https://api.openai.com",
          ["authorization", `Bearer ${key}`],
          options.fetch,
        ),
        maxRetries: 0,
      });
      const response = await client.responses.create(
        {
          model: input.model,
          instructions: input.system,
          input: input.prompt,
          max_output_tokens: input.maxOutput,
          store: false,
          reasoning: { effort: "low" },
          text: {
            format: { type: "json_schema", name: "reply", schema: input.schema, strict: true },
          },
        },
        { timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS },
      );
      // Both counts already include cached and reasoning tokens.
      const usage: Usage = {
        input: count(response.usage?.input_tokens),
        output: count(response.usage?.output_tokens),
      };
      if (response.status === "incomplete") {
        return response.incomplete_details?.reason === "content_filter"
          ? { kind: "refused", detail: "OpenAI's filter stopped the reply.", usage }
          : { kind: "cut_off", detail: "OpenAI's reply was cut off.", usage };
      }
      if (response.status === "failed" || response.status === "cancelled") {
        const code: string = response.error?.code ?? "";
        if (noCredit({ code })) return notReady("no_credit");
        if (code === "rate_limit_exceeded") return notReady("limited");
        return { kind: "failed", detail: "OpenAI could not complete the reply." };
      }
      const refused = response.output?.some(
        (item) => item.type === "message" && item.content.some((c) => c.type === "refusal"),
      );
      if (refused) return { kind: "refused", detail: "OpenAI declined to answer.", usage };
      return parseReply("OpenAI", response.output_text, usage);
    } catch (error) {
      const e = (error ?? {}) as SdkError;
      if (e.status === 429 && noCredit(e)) return notReady("no_credit");
      return fromError("OpenAI", error);
    }
  };
}

export const openai: AskProvider = openaiProvider();
