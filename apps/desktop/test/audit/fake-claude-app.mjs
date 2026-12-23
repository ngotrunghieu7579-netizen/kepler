// A fake `claude` for audit runs of the app: the sign-in check, `--version`, and the `plugin` and
// `mcp` commands Connect runs, kept the way Claude Code 2.1 keeps them (see the back end's
// test/fixtures/fake-claude-recorder.mjs). FAKE_CLAUDE_MODE chooses what goes wrong:
//   ok            everything works
//   logged_out    `auth status` says not signed in
//   auth_garbage  `auth status` prints something that isn't JSON
//   auth_hang     `auth status` never answers
//   plugin_fail   every `plugin` command fails
//   plugin_slow   every `plugin` command takes 4 s
//   plugin_hang   every `plugin` command doesn't answer (it gives up after 5 minutes, so a
//                 run the app left behind never stays for good)
//   old           a Claude Code from before plugins: `plugin` is an unknown command
// Any `-p` run (a summary) answers "Nothing to save." Each run appends its arguments to FAKE_CLAUDE_LOG.
// `mcp` keeps its servers in <home>\.claude.json, as Claude Code does with CLAUDE_CONFIG_DIR set
// (the back end's claudeJsonFile reads the same file).
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE ?? "ok";
if (process.env.FAKE_CLAUDE_LOG)
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hang = async () => {
  await sleep(5 * 60_000);
  process.exit(1);
};
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

if (args[0] === "--version") {
  process.stdout.write(mode === "old" ? "1.0.30 (Claude Code)\n" : "2.1.336 (Claude Code)\n");
  process.exit(0);
}

if (args.at(-2) === "auth" && args.at(-1) === "status") {
  if (mode === "auth_hang") await hang();
  if (mode === "auth_garbage") {
    process.stdout.write("Welcome to Claude Code!\n");
    process.exit(0);
  }
  const loggedIn = mode !== "logged_out";
  process.stdout.write(
    `${JSON.stringify(loggedIn ? { loggedIn, authMethod: "claude.ai" } : { loggedIn })}\n`,
  );
  process.exit(loggedIn ? 0 : 1);
}

const home = process.env.CLAUDE_CONFIG_DIR || process.env.KEPLER_CLAUDE_HOME;
if (!home) fail("fake claude: no KEPLER_CLAUDE_HOME");
const readJson = (path, fallback) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};

if (args[0] === "mcp") {
  const file = join(home, ".claude.json");
  const config = readJson(file, {});
  const rest = args.slice(2).filter((a, i, all) => a !== "--scope" && all[i - 1] !== "--scope");
  if (args[1] === "add-json") {
    config.mcpServers ??= {};
    if (rest[0] in config.mcpServers) fail(`MCP server ${rest[0]} already exists in user config`);
    config.mcpServers[rest[0]] = JSON.parse(rest[1]);
    writeJson(file, config);
  } else if (args[1] === "remove") {
    if (!config.mcpServers || !(rest[0] in config.mcpServers))
      fail(`No MCP server found with name: ${rest[0]}`);
    delete config.mcpServers[rest[0]];
    writeJson(file, config);
  }
  process.exit(0);
}

if (args[0] === "plugin") {
  if (mode === "old") fail("error: unknown command 'plugin'");
  if (mode === "plugin_fail") fail("plugins are broken today");
  if (mode === "plugin_hang") await hang();
  if (mode === "plugin_slow") await sleep(4_000);
  const pluginsDir = join(home, "plugins");
  const knownFile = join(pluginsDir, "known_marketplaces.json");
  const installedFile = join(pluginsDir, "installed_plugins.json");
  const settingsFile = join(home, "settings.json");
  const positional = args.filter(
    (a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--scope"),
  );
  const setEnabled = (id, on) => {
    const settings = readJson(settingsFile, {});
    settings.enabledPlugins ??= {};
    if (on === null) delete settings.enabledPlugins[id];
    else settings.enabledPlugins[id] = on;
    writeJson(settingsFile, settings);
  };
  const copyIn = (id) => {
    const [name, market] = id.split("@");
    const known = readJson(knownFile, {})[market];
    if (!known) fail(`Marketplace ${market} not found`);
    const source = join(known.source.path, "plugins", name);
    const version = readJson(join(source, ".claude-plugin", "plugin.json"), {}).version;
    const installPath = join(pluginsDir, "cache", market, name, version);
    cpSync(source, installPath, { recursive: true });
    const installed = readJson(installedFile, { version: 2, plugins: {} });
    installed.plugins[id] = [{ scope: "user", installPath, version }];
    writeJson(installedFile, installed);
  };
  if (args[1] === "marketplace" && args[2] === "add") {
    const path = positional[3];
    const name = readJson(join(path, ".claude-plugin", "marketplace.json"), {}).name;
    const known = readJson(knownFile, {});
    if (known[name]) fail(`Marketplace ${name} already exists`);
    known[name] = { source: { source: "directory", path }, installLocation: path };
    writeJson(knownFile, known);
  } else if (args[1] === "marketplace" && args[2] === "remove") {
    const known = readJson(knownFile, {});
    if (!known[positional[3]]) fail(`Marketplace ${positional[3]} not found`);
    delete known[positional[3]];
    writeJson(knownFile, known);
    const installed = readJson(installedFile, { version: 2, plugins: {} });
    for (const id of Object.keys(installed.plugins)) {
      if (!id.endsWith(`@${positional[3]}`)) continue;
      delete installed.plugins[id];
      setEnabled(id, null);
    }
    writeJson(installedFile, installed);
  } else if (args[1] === "install" || args[1] === "update") {
    const id = positional[2];
    if (args[1] === "update" && !readJson(installedFile, { plugins: {} }).plugins[id])
      fail(`Plugin ${id} is not installed`);
    copyIn(id);
    if (args[1] === "install") setEnabled(id, true);
  } else if (args[1] === "enable") {
    setEnabled(positional[2], true);
  } else if (args[1] === "uninstall") {
    const id = positional[2];
    const installed = readJson(installedFile, { version: 2, plugins: {} });
    if (!installed.plugins[id]) fail(`Plugin ${id} is not installed`);
    for (const entry of installed.plugins[id])
      rmSync(entry.installPath, { recursive: true, force: true });
    delete installed.plugins[id];
    writeJson(installedFile, installed);
    setEnabled(id, null);
  }
  process.exit(0);
}

// A summary run: it saves nothing.
process.stdout.write(
  `${JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Nothing to save.",
    session_id: "fake-run",
    num_turns: 1,
    total_cost_usd: 0,
    usage: {},
    permission_denials: [],
    terminal_reason: "completed",
  })}\n`,
);
process.exit(0);
