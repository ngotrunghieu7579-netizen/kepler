// The steps of first-run setup (core functionalities §10): four at most. Plain data and a few
// functions, so the reducer (state/app-state.ts) and the screen agree on the order.

export type SetupStep = "claude" | "search" | "import" | "done";

const ORDER: readonly SetupStep[] = ["claude", "search", "import", "done"];

/** What decides which steps this run has. */
export interface StepsInput {
  /**
   * The import hasn't run (`auto_summarize_since` isn't set). Decided once, when setup starts,
   * because Summarize itself sets that value and the step must not vanish under the person.
   */
  importStep: boolean;
  /** Claude Code is on this PC: true, false, or null while nobody knows yet (counted as there). */
  claudeCode: boolean | null;
}

/** The steps this run has: Import history only when the import hasn't run and Claude Code is here. */
export function stepsFor({ importStep, claudeCode }: StepsInput): SetupStep[] {
  return ORDER.filter((step) => step !== "import" || (importStep && claudeCode !== false));
}

/** The step after this one, or null after the last. */
export function nextStep(step: SetupStep, input: StepsInput): SetupStep | null {
  const steps = stepsFor(input);
  return steps[steps.indexOf(step) + 1] ?? null;
}

/** The step before this one, or null on the first. */
export function previousStep(step: SetupStep, input: StepsInput): SetupStep | null {
  const steps = stepsFor(input);
  const at = steps.indexOf(step);
  return at > 0 ? (steps[at - 1] ?? null) : null;
}

/** What the heading of each step says. */
export const STEP_TITLES: Record<SetupStep, string> = {
  claude: "Connect to Claude",
  search: "Search by meaning",
  import: "Import your Claude Code history",
  done: "You're set up",
};
