// What `kepler connect claude-desktop` changes: Kepler's entry in claude_desktop_config.json.
import {
  type Change,
  fileChange,
  isPlainObject,
  type JsonObject,
  readJsonObject,
} from "./apply.js";
import { RUN_AS_NODE } from "./claude-code.js";
import { isLegacyMcpEntry, LEGACY_MCP_NAME } from "./previous-name.js";

export interface DesktopPlanInput {
  configPath: string;
  nodeExe: string;
  /** `nodeExe` is the installed app's Kepler.exe: the entry sets ELECTRON_RUN_AS_NODE so it acts as Node. */
  electronAsNode?: boolean;
  keplerJs: string;
  dataDir: string;
}

function serversOf(config: JsonObject, path: string): JsonObject {
  const servers = config.mcpServers ?? {};
  if (!isPlainObject(servers))
    throw new Error(`"mcpServers" in ${path} is not an object. Nothing was changed.`);
  return servers;
}

/**
 * Sets `mcpServers.kepler`, and takes out the old-name entry when it is the entry the app wrote under
 * its old name. Empty when the config already has exactly that.
 */
export function planDesktop({
  configPath,
  nodeExe,
  electronAsNode,
  keplerJs,
  dataDir,
}: DesktopPlanInput): Change[] {
  const original = readJsonObject(configPath);
  const config: JsonObject = structuredClone(original.value);
  const servers = serversOf(config, configPath);
  servers.kepler = {
    command: nodeExe,
    args: [keplerJs, "mcp"],
    env: {
      ...(electronAsNode ? { [RUN_AS_NODE]: "1" } : {}),
      KEPLER_DATA_DIR: dataDir,
      KEPLER_CLIENT: "claude-desktop",
    },
  };
  if (isLegacyMcpEntry(servers[LEGACY_MCP_NAME])) delete servers[LEGACY_MCP_NAME];
  config.mcpServers = servers;
  const change = fileChange(configPath, "Claude Desktop config", original, config);
  return change ? [change] : [];
}

/** Removes `mcpServers.kepler` and the old-name entry (and `mcpServers` when that leaves it empty). */
export function planDesktopDisconnect({
  configPath,
}: Pick<DesktopPlanInput, "configPath">): Change[] {
  const original = readJsonObject(configPath);
  if (!original.exists) return [];
  const config: JsonObject = structuredClone(original.value);
  const servers = serversOf(config, configPath);
  const legacy = isLegacyMcpEntry(servers[LEGACY_MCP_NAME]);
  if (!("kepler" in servers) && !legacy) return [];
  delete servers.kepler;
  if (legacy) delete servers[LEGACY_MCP_NAME];
  if (Object.keys(servers).length === 0) delete config.mcpServers;
  const change = fileChange(configPath, "Claude Desktop config", original, config);
  return change ? [change] : [];
}
