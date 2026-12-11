// A fake `claude -p` for the summarizer tests. FAKE_CLAUDE_MODE chooses what it does:
//   save       starts the server from --mcp-config, logs its tool list, calls the tools
//   noop       exits 0 and saves nothing
//   limited    usage-limit JSON, exit 1 (FAKE_CLAUDE_RESETS_AT: epoch seconds, optional)
//   logged_out "Not logged in" JSON, exit 1
//   error      a model error JSON, exit 1
//   offline    a connection-error JSON, exit 1; offline_stderr: "fetch failed" on stderr, no JSON
//   hang       never exits
//   hang_auth  like hang, for `auth status` only
// `auth status` (the sign-in check) prints {"loggedIn": ...} and exits at once: false in logged_out mode,
// otherwise true with an email and an org, which Kepler must never pass on.
// In save mode FAKE_CLAUDE_SUMMARY sets the summary text (a second run needs new text to count as an update).
// Each line it appends to FAKE_CLAUDE_LOG is JSON: first {argv, cwd, stdin, summarizerEnv},
// then in save mode {tools}, {call, ...}. The output is shaped like the real CLI's
// `--output-format json`. Like the real one, it writes a transcript .jsonl under
// KEPLER_CLAUDE_HOME unless --no-session-persistence is given.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE ?? "noop";
const log = (entry) => {
  if (process.env.FAKE_CLAUDE_LOG)
    appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`);
};
const valueAfter = (flag) => argv[argv.indexOf(flag) + 1];

let stdin = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) stdin += chunk;

const readJson = (flag) => {
  try {
    return JSON.parse(readFileSync(valueAfter(flag), "utf8"));
  } catch {
    return null;
  }
};
log({
  argv,
  mcpConfig: readJson("--mcp-config"),
  settings: readJson("--settings"),
  cwd: process.cwd(),
  stdin,
  summarizerEnv: process.env.KEPLER_SUMMARIZER,
  // The API-credential variables that would move billing off the subscription (none should arrive).
  credentialEnv: Object.fromEntries(
    [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
    ]
      .filter((k) => process.env[k] !== undefined)
      .map((k) => [k, process.env[k]]),
  ),
  otherVar: process.env.OTHER_VAR_KEPT,
});

if (argv[0] === "auth" && argv[1] === "status") {
  if (mode === "hang_auth") await new Promise(() => setInterval(() => {}, 1_000));
  const loggedIn = mode !== "logged_out";
  process.stdout.write(
    `${JSON.stringify(
      loggedIn
        ? { loggedIn, authMethod: "claude.ai", email: "someone@example.com", orgName: "Some Org" }
        : { loggedIn },
    )}\n`,
  );
  process.exit(loggedIn ? 0 : 1);
}

if (!argv.includes("--no-session-persistence") && process.env.KEPLER_CLAUDE_HOME) {
  const dir = join(process.env.KEPLER_CLAUDE_HOME, "projects", "fake-cwd");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "fake-session.jsonl"), `${JSON.stringify({ type: "user" })}\n`);
}

function finish(result, { isError = false, exit = 0, extra = {} } = {}) {
  process.stdout.write(
    `${JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: isError,
      result,
      session_id: "fake-run",
      num_turns: 1,
      total_cost_usd: 0,
      usage: {},
      permission_denials: [],
      terminal_reason: isError ? "api_error" : "completed",
      ...extra,
    })}\n`,
  );
  process.exit(exit);
}

if (mode === "hang") {
  setInterval(() => {}, 1_000);
} else if (mode === "limited") {
  const resetsAt = process.env.FAKE_CLAUDE_RESETS_AT;
  finish("You have reached your usage limit.", {
    isError: true,
    exit: 1,
    extra: resetsAt ? { rate_limit_info: { resetsAt: Number(resetsAt) } } : {},
  });
} else if (mode === "logged_out") {
  finish("Not logged in · Please run /login", {
    isError: true,
    exit: 1,
    extra: { api_error: "no_credential", api_error_status: null },
  });
} else if (mode === "offline") {
  // The real CLI's offline output is not verified; this is the shape of a connection error.
  finish("API Error: Connection error. (getaddrinfo ENOTFOUND api.anthropic.com)", {
    isError: true,
    exit: 1,
  });
} else if (mode === "offline_stderr") {
  process.stderr.write("TypeError: fetch failed\n");
  process.exit(1);
} else if (mode === "error") {
  finish(
    "There's an issue with the selected model (not-a-model). It may not exist or you may not have access to it.",
    { isError: true, exit: 1, extra: { api_error_status: 404 } },
  );
} else if (mode === "save") {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const config = JSON.parse(readFileSync(valueAfter("--mcp-config"), "utf8"));
  const server = config.mcpServers.kepler;
  const client = new Client({ name: "claude-code", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...process.env, ...server.env },
      stderr: "ignore",
    }),
  );
  const tools = (await client.listTools()).tools.map((t) => t.name);
  log({ tools });
  const call = async (name, args) => {
    if (!tools.includes(name)) return log({ call: name, skipped: true });
    const r = await client.callTool({ name, arguments: args });
    log({ call: name, isError: Boolean(r.isError) });
  };
  await call("session_write_summary", {
    title: "Fake summary",
    summary: process.env.FAKE_CLAUDE_SUMMARY ?? "Did a thing.\nDecided another.\nOpen: nothing.",
  });
  await call("memory_save", { title: "A fake fact", body: "The fake claude saved this." });
  await client.close();
  finish("Saved.");
} else {
  finish("Nothing to save.");
}
