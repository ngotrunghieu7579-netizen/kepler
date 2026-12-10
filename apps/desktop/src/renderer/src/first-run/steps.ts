// The steps of first-run setup (core functionalities §10). Plain data and two functions, so the
// reducer (state/app-state.ts) and the screen agree on the order.

export type SetupStep = "welcome" | "summaries" | "search" | "claude" | "import" | "done";

const ORDER: readonly SetupStep[] = ["welcome", "summaries", "search", "claude", "import", "done"];

/**
 * The steps this run has. Import history is left out when it already ran (`kepler import`, or
 * `auto_summarize_since` is set): the decision is made once, when setup starts, because Summarize
 * itself sets that value and the step must not vanish under the person who just used it.
 */
export function stepsFor(importStep: boolean): SetupStep[] {
  return ORDER.filter((step) => importStep || step !== "import");
}

/** The step after this one, or null after the last. */
export function nextStep(step: SetupStep, importStep: boolean): SetupStep | null {
  const steps = stepsFor(importStep);
  return steps[steps.indexOf(step) + 1] ?? null;
}

/** What the heading of each step says. */
export const STEP_TITLES: Record<SetupStep, string> = {
  welcome: "Welcome to Kepler",
  summaries: "Summaries",
  search: "Search by meaning",
  claude: "Connect to Claude",
  import: "Import your Claude Code history",
  done: "You're set up",
};
