// Which model writes the session summaries, as Settings → Summaries shows and changes it.
// App-only (the MCP server never imports this folder): Claude does not pick its own summarizer.
import { z } from "zod";
import { readConfig, writeSummarizerModel } from "../config.js";
import type { Store } from "../db/open.js";

/** The models Settings offers. A different `summarizer.model` written by hand is kept as it is. */
export const SUMMARY_MODELS = ["haiku", "sonnet"] as const;
export type SummaryModelChoice = (typeof SUMMARY_MODELS)[number];

export interface SummaryModel {
  /** `summarizer.model` as the summarizer will use it: one of `choices`, or a value set by hand. */
  model: string;
  choices: readonly SummaryModelChoice[];
}

// The value becomes `claude -p --model <model>`: only the offered names are ever written.
export const summaryModelInput = z.object({ model: z.enum(SUMMARY_MODELS) });
export type SummaryModelInput = z.input<typeof summaryModelInput>;

export function summaryModel(store: Pick<Store, "dataDir">): SummaryModel {
  return { model: readConfig(store.dataDir).summarizer.model, choices: SUMMARY_MODELS };
}

/** Writes `summarizer.model` in config.json and keeps every other key. */
export function setSummaryModel(
  store: Pick<Store, "dataDir">,
  raw: SummaryModelInput,
): SummaryModel {
  const { model } = summaryModelInput.parse(raw);
  writeSummarizerModel(store.dataDir, model);
  return summaryModel(store);
}
