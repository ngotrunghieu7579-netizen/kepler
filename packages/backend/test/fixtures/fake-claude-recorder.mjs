// A fake `claude` for the connect tests. It appends its arguments, one JSON line per run, to
// the file in FAKE_CLAUDE_LOG, and keeps user-scope MCP servers in .claude.json next to
// KEPLER_CLAUDE_HOME (where the real one keeps them). Its `plugin` commands keep plugins the way
// Claude Code 2.1 does (checked 2026-12-05): plugins/known_marketplaces.json,
// plugins/installed_plugins.json, a copy under plugins/cache, and enabledPlugins in settings.json.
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
if (process.env.FAKE_CLAUDE_LOG)
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(args)}\n`);

// A slow claude: the caller's loop must keep turning meanwhile.
if (process.env.FAKE_CLAUDE_SLOW_MS)
  Atomics.wait(
    new Int32Array(new SharedArrayBuffer(4)),
    0,
    0,
    Number(process.env.FAKE_CLAUDE_SLOW_MS),
  );

// A Claude Code from before plugins.
if (process.env.FAKE_CLAUDE_OLD && args[0] === "plugin") {
  process.stderr.write("error: unknown command 'plugin'\n");
  process.exit(1);
}

if (process.env.FAKE_CLAUDE_FAIL_PLUGIN && args[0] === "plugin") {
  process.stderr.write("plugins are broken today\n");
  process.exit(1);
}

if (process.env.FAKE_CLAUDE_FAIL && args[0] === "mcp") {
  process.stderr.write("claude is broken today\n");
  process.exit(1);
}

// Like the real one: .claude.json lives inside CLAUDE_CONFIG_DIR when that is set (Kepler sets it to
// KEPLER_CLAUDE_HOME in a sandbox).
const file = join(process.env.CLAUDE_CONFIG_DIR || process.env.KEPLER_CLAUDE_HOME, ".claude.json");
const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});

if (args[0] === "mcp" && args[1] === "add-json") {
  const [name, json] = args
    .slice(2)
    .filter((a, i, all) => a !== "--scope" && all[i - 1] !== "--scope");
  const config = read();
  config.mcpServers ??= {};
  if (name in config.mcpServers) {
    process.stderr.write(`MCP server ${name} already exists in user config\n`);
    process.exit(1);
  }
  config.mcpServers[name] = JSON.parse(json);
  writeFileSync(file, JSON.stringify(config, null, 2));
} else if (args[0] === "mcp" && args[1] === "remove") {
  const name = args.filter((a, i) => i > 1 && a !== "--scope" && args[i - 1] !== "--scope")[0];
  const config = read();
  if (!config.mcpServers || !(name in config.mcpServers)) {
    process.stderr.write(`No MCP server found with name: ${name}\n`);
    process.exit(1);
  }
  delete config.mcpServers[name];
  writeFileSync(file, JSON.stringify(config, null, 2));
}

// --- plugins ---------------------------------------------------------------------------------
const home = process.env.CLAUDE_CONFIG_DIR || process.env.KEPLER_CLAUDE_HOME;
const pluginsDir = join(home, "plugins");
const readJson = (path, fallback) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};
const knownFile = join(pluginsDir, "known_marketplaces.json");
const installedFile = join(pluginsDir, "installed_plugins.json");
const settingsFile = join(home, "settings.json");
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const positional = args.filter(
  (a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--scope"),
);

function setEnabled(id, on) {
  const settings = readJson(settingsFile, {});
  settings.enabledPlugins ??= {};
  if (on === null) delete settings.enabledPlugins[id];
  else settings.enabledPlugins[id] = on;
  writeJson(settingsFile, settings);
}

function copyIn(id) {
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
}

if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "add") {
  const path = positional[3];
  const name = readJson(join(path, ".claude-plugin", "marketplace.json"), {}).name;
  const known = readJson(knownFile, {});
  if (known[name]) fail(`Marketplace ${name} already exists`);
  known[name] = { source: { source: "directory", path }, installLocation: path };
  writeJson(knownFile, known);
} else if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "remove") {
  const known = readJson(knownFile, {});
  if (!known[positional[3]]) fail(`Marketplace ${positional[3]} not found`);
  delete known[positional[3]];
  writeJson(knownFile, known);
  // Like the real one, removing a marketplace uninstalls its plugins.
  const installed = readJson(installedFile, { version: 2, plugins: {} });
  for (const id of Object.keys(installed.plugins)) {
    if (!id.endsWith(`@${positional[3]}`)) continue;
    delete installed.plugins[id];
    setEnabled(id, null);
  }
  writeJson(installedFile, installed);
} else if (args[0] === "plugin" && (args[1] === "install" || args[1] === "update")) {
  const id = positional[2];
  if (args[1] === "update" && !readJson(installedFile, { plugins: {} }).plugins[id])
    fail(`Plugin ${id} is not installed`);
  copyIn(id);
  if (args[1] === "install") setEnabled(id, true);
} else if (args[0] === "plugin" && args[1] === "enable") {
  setEnabled(positional[2], true);
} else if (args[0] === "plugin" && args[1] === "uninstall") {
  const id = positional[2];
  const installed = readJson(installedFile, { version: 2, plugins: {} });
  if (!installed.plugins[id]) fail(`Plugin ${id} is not installed`);
  for (const entry of installed.plugins[id])
    rmSync(entry.installPath, { recursive: true, force: true });
  delete installed.plugins[id];
  writeJson(installedFile, installed);
  setEnabled(id, null);
}
