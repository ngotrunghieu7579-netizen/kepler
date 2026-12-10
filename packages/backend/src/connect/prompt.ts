// The y/N question of `kepler connect`. Nothing is written without a yes.
import { createInterface } from "node:readline/promises";

export interface ConfirmOptions {
  /** `--yes`: do not ask. */
  yes?: boolean;
  /** Whether a person can answer. Default: stdin is a terminal. Without one, the answer is no. */
  interactive?: boolean;
  /** Reads one answer. Default: a line from stdin. */
  ask?: (question: string) => Promise<string>;
}

async function askStdin(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** True for `--yes` or an answer of y/yes. Not interactive and no `--yes`: false, without asking. */
export async function confirm(
  question: string,
  { yes = false, interactive = Boolean(process.stdin.isTTY), ask = askStdin }: ConfirmOptions = {},
): Promise<boolean> {
  if (yes) return true;
  if (!interactive) return false;
  const answer = await ask(`${question} (y/N) `);
  return /^y(es)?$/i.test(answer.trim());
}
