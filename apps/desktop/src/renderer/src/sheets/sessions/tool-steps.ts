// A run of tool calls from the condensed transcript (transcript-model.ts), read into steps the
// Sessions sheet draws: one summary sentence ("Read 2 files and searched once") that opens into a
// timeline. The condensed text has each call as "→ Name(args)" and its result as "← text" or
// "← error: text"; it carries no times, so there are no durations.

export interface ToolStep {
  /** The tool's name as the agent called it, an MCP prefix removed ("memory_save"). */
  name: string;
  /** What it was called on, as the condenser kept it (one line, clipped). */
  args: string;
  /** Its result's first line as kept, or "" when none came back. */
  result: string;
  failed: boolean;
}

/** What a tool is called in the sentence and in its step. */
export interface ToolWords {
  /** The step's verb: "Read", "Edited", "Ran". */
  verb: string;
  /** The sentence's part for `count` uses: "read 2 files", "searched once". */
  phrase(count: number): string;
  /** Which small icon the step shows. */
  icon: ToolIcon;
}

export type ToolIcon = "file" | "edit" | "search" | "terminal" | "web" | "memory" | "plan" | "step";

const CALL = /^→ ([^(\s]+)\((.*)\)\s*$/s;

/**
 * The steps of a run, each call paired with its result. Calls made together come first and their
 * results after, in the same order, so each result goes to the oldest call still waiting for one.
 */
export function parseSteps(lines: readonly string[]): ToolStep[] {
  const steps: ToolStep[] = [];
  /** Steps still waiting for their result, oldest first. */
  const waiting: ToolStep[] = [];
  for (const line of lines) {
    if (line.startsWith("→ ")) {
      const match = CALL.exec(line);
      const step = {
        name: baseName(match?.[1] ?? line.slice(2).trim()),
        args: match?.[2]?.trim() ?? "",
        result: "",
        failed: false,
      };
      steps.push(step);
      waiting.push(step);
    } else if (line.startsWith("← ")) {
      const text = line.slice(2);
      const failed = text.startsWith("error:");
      // A result with no call before it (the page began mid-run) is a step of its own.
      let target = waiting.shift();
      if (!target) {
        target = { name: "", args: "", result: "", failed: false };
        steps.push(target);
      }
      target.failed = failed;
      target.result = (failed ? text.slice(6) : text).trim();
    }
  }
  return steps;
}

/** "mcp__kepler__memory_save" and "mcp__plugin_kepler_kepler__memory_save" are "memory_save". */
export function baseName(name: string): string {
  const parts = name.split("__");
  return parts.length >= 3 && parts[0] === "mcp" ? parts.slice(2).join("__") : name;
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const WORDS: Record<string, ToolWords> = {};
const define = (names: string[], words: ToolWords) => {
  for (const n of names) WORDS[n] = words;
};
define(["Read", "NotebookRead", "view"], {
  verb: "Read",
  phrase: (n) => `read ${counted(n, "file", "files")}`,
  icon: "file",
});
define(["Edit", "MultiEdit", "NotebookEdit", "apply_patch", "str_replace_based_edit_tool"], {
  verb: "Edited",
  phrase: (n) => `edited ${counted(n, "file", "files")}`,
  icon: "edit",
});
define(["Write"], {
  verb: "Wrote",
  phrase: (n) => `wrote ${counted(n, "file", "files")}`,
  icon: "file",
});
define(["Grep", "search"], {
  verb: "Searched",
  phrase: (n) => `searched ${times(n)}`,
  icon: "search",
});
define(["Glob", "LS"], {
  verb: "Looked for files",
  phrase: (n) => `looked for files ${times(n)}`,
  icon: "search",
});
define(["Bash", "PowerShell", "shell", "local_shell", "exec_command", "BashOutput"], {
  verb: "Ran",
  phrase: (n) => `ran ${counted(n, "command", "commands")}`,
  icon: "terminal",
});
define(["WebFetch", "web_fetch"], {
  verb: "Fetched",
  phrase: (n) => `fetched ${counted(n, "page", "pages")}`,
  icon: "web",
});
define(["WebSearch", "web_search"], {
  verb: "Searched the web",
  phrase: (n) => `searched the web ${times(n)}`,
  icon: "web",
});
define(["Task", "Agent"], {
  verb: "Handed off",
  phrase: (n) => `handed off ${counted(n, "task", "tasks")}`,
  icon: "step",
});
define(["TodoWrite", "update_plan"], {
  verb: "Updated the plan",
  phrase: (n) => `updated the plan ${times(n)}`,
  icon: "plan",
});
define(["memory_save"], {
  verb: "Saved to Memento",
  phrase: (n) => (n === 1 ? "saved a memory to Memento" : `saved ${n} memories to Memento`),
  icon: "memory",
});
define(["memory_search", "memory_list", "memory_get", "memory_briefing", "session_get"], {
  verb: "Looked in Memento",
  phrase: (n) => `looked in Memento ${times(n)}`,
  icon: "memory",
});

/** The words for a tool; one Kepler doesn't know is named as it is. */
export function toolWords(name: string): ToolWords {
  return (
    WORDS[name] ?? {
      verb: name || "Result",
      phrase: (n) => (name ? `used ${name} ${times(n)}` : counted(n, "result", "results")),
      icon: "step",
    }
  );
}

/** "Read 2 files, edited a file and ran 3 commands": each tool once, in the order first used. */
export function stepsSentence(steps: readonly ToolStep[]): string {
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  const parts = [...counts].map(([name, n]) => toolWords(name).phrase(n));
  if (parts.length === 0) return "";
  const sentence =
    parts.length === 1
      ? (parts[0] as string)
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/**
 * A step's target cut in two so the name stays whole when the line is short of room: a path's
 * folder (cut from the left) and its file name; a search's pattern and where it looked.
 */
export function splitTarget(step: ToolStep): { lead: string; main: string } {
  const words = toolWords(step.name);
  if (words.icon === "file" || words.icon === "edit") {
    const at = Math.max(step.args.lastIndexOf("/"), step.args.lastIndexOf("\\"));
    if (at >= 0) return { lead: step.args.slice(0, at + 1), main: step.args.slice(at + 1) };
  }
  return { lead: "", main: step.args };
}
