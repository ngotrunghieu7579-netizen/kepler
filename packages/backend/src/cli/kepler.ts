// The `kepler` command. Each subcommand is a dynamic import, so the bundle is split
// and `kepler hook session-start` never loads the MCP SDK, zod or the embedding model.

import { fileURLToPath } from "node:url";
import { devCheckoutDataDir } from "../db/paths.js";

const [command, subcommand] = process.argv.slice(2);

// A hook command carries the data folder it was connected with (`hook session-start --data-dir <dir>`).
if (command === "hook") {
  const at = process.argv.indexOf("--data-dir");
  const dir = at > 0 ? process.argv[at + 1] : undefined;
  if (dir) process.env.KEPLER_DATA_DIR = dir;
}

// Safety net: a development build never defaults to the real %USERPROFILE%\Kepler.
if (!process.env.KEPLER_DATA_DIR?.trim()) {
  const devDir = devCheckoutDataDir(fileURLToPath(import.meta.url));
  if (devDir) process.env.KEPLER_DATA_DIR = devDir;
}

/**
 * Data from before the app's rename is moved over before anything opens the store. Hooks
 * skip it: they must stay fast and fail soft, and `openStore` refuses to create an empty store while
 * old data waits, so a hook then just gives the short "could not read its store" briefing.
 */
async function moveLegacyData(): Promise<void> {
  const { resolveDataDir } = await import("../db/paths.js");
  const { legacyPending, migrateLegacyDataDir } = await import("../db/previous-name.js");
  const dataDir = resolveDataDir();
  if (!legacyPending({ dataDir })) return;
  const result = await migrateLegacyDataDir({ dataDir });
  if (result.kind === "copy") {
    process.stderr.write(
      `Memento copied its data from ${result.from} (${result.memories} memories). The original folder was left as it was.
`,
    );
  } else if (result.kind === "rename") {
    process.stderr.write(`Memento renamed its database in ${result.from} (old file name to kepler.db).
`);
  }
}

async function main(): Promise<number> {
  // Hooks stay fast; connect and disconnect move the folder they wire themselves (connect/command.ts).
  if (command && command !== "hook" && command !== "connect" && command !== "disconnect") {
    await moveLegacyData();
  }
  switch (command) {
    case "migrate-data":
      return 0; // moveLegacyData above did it (and does nothing when there is nothing to move)
    case "mcp": {
      const { serveStdio } = await import("../mcp/stdio.js");
      await serveStdio();
      return 0;
    }
    case "hook": {
      if (subcommand === "session-start") {
        const { parseHookInput, sessionStart } = await import("../hook/session-start.js");
        const briefing = sessionStart(parseHookInput(await readStdin()), {
          keplerScript: process.argv[1],
        });
        if (briefing) process.stdout.write(`${briefing}\n`);
        return 0;
      }
      if (subcommand === "session-end") {
        const { parseSessionEndInput, sessionEnd } = await import("../hook/session-end.js");
        sessionEnd(parseSessionEndInput(await readStdin()), process.argv[1] as string);
        return 0;
      }
      if (subcommand === "stop" || subcommand === "progress") {
        const { parseHookInput } = await import("../hook/session-start.js");
        const { hookOutput, progressReminder, stopReminder } = await import(
          "../hook/handoff-reminder.js"
        );
        const input = parseHookInput(await readStdin());
        const out =
          subcommand === "stop"
            ? hookOutput("Stop", stopReminder(input))
            : hookOutput("PostToolUse", progressReminder(input));
        if (out) process.stdout.write(`${out}\n`);
        return 0;
      }
      break;
    }
    case "worker": {
      if (subcommand === "--drain") {
        const { runWorkerCli } = await import("../jobs/worker.js");
        await runWorkerCli();
        return 0;
      }
      break;
    }
    case "model": {
      if (subcommand === "install") {
        const { runModelInstall } = await import("../embed/cli.js");
        return await runModelInstall();
      }
      if (subcommand === "download" || subcommand === "status") {
        const { runModelCommand } = await import("../embed/cli.js");
        return await runModelCommand(subcommand, process.argv.slice(4));
      }
      break;
    }
    case "connect":
    case "disconnect": {
      const { runConnectCommand } = await import("../connect/command.js");
      return await runConnectCommand(command, process.argv.slice(3));
    }
    case "import": {
      const { runImportCommand } = await import("../cli/import.js");
      return await runImportCommand(process.argv.slice(3), {
        keplerScript: process.argv[1] as string,
      });
    }
    case "skills": {
      const { runSkillsCommand } = await import("../skills/cli.js");
      return await runSkillsCommand(process.argv.slice(3));
    }
    case "doctor": {
      const { runDoctor, formatDoctor } = await import("../doctor.js");
      process.stdout.write(`${formatDoctor(await runDoctor())}\n`);
      return 0;
    }
  }
  process.stderr.write(
    "Usage: kepler <mcp | migrate-data | hook session-start | hook session-end | hook stop | hook progress | worker --drain | model <download [--yes] [--force] | status | install> | connect|disconnect <claude-code | claude-desktop | codex> | import [--yes] | skills <sync | list [--json]> | doctor>\n",
  );
  return command ? 1 : 0;
}

/** Hook input arrives as JSON on stdin. Run by hand in a terminal, there is none. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const stdin = process.stdin;
  return await new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    const finish = () => {
      clearTimeout(timer);
      stdin.removeAllListeners("data");
      stdin.removeAllListeners("end");
      stdin.removeAllListeners("error");
      stdin.destroy(); // an open pipe would keep the process alive
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    // Claude Code closes the pipe after writing. If it never does, the hook still has to return:
    // whatever arrived so far is the input (unparseable partial JSON counts as none).
    const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    stdin.on("end", finish);
    stdin.on("error", finish);
  });
}

const STDIN_TIMEOUT_MS = 500;

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`kepler ${command ?? ""} failed: ${(error as Error).stack ?? error}\n`);
    process.exitCode = 1;
  },
);
