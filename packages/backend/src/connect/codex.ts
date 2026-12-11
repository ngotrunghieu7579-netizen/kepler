// What `kepler connect codex` changes: Kepler's `[mcp_servers.kepler]` table in Codex's config.toml.
//
// Codex rewrites config.toml itself (trusted hooks, plugins, projects), so it is edited as text:
// Kepler's own tables are cut out and written again, every other line stays byte for byte.
//
// Codex also reads Claude Code's plugin marketplaces, so with Claude Code connected it may already
// run Kepler through `kepler@kepler`. Connect turns that copy off (`enabled = false`), so Codex has one
// Kepler server, its own, which says it is Codex (KEPLER_CLIENT=codex).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codexHome } from "../claude-paths.js";
import type { FileChange } from "./apply.js";
import { RUN_AS_NODE } from "./claude-code.js";
import {
  isLegacyMcpEntry,
  isLegacyServerOrEnvHeader,
  LEGACY_CODEX_PLUGIN_HEADER,
} from "./previous-name.js";

type Env = Record<string, string | undefined>;

/** A whole-file change of config.toml: `before`, `after` and `text` are the file's own text. */
export type TextFileChange = FileChange & { raw: true };

export interface CodexPlanInput {
  configPath: string;
  nodeExe: string;
  electronAsNode?: boolean;
  keplerJs: string;
  dataDir: string;
}

const LABEL = "Codex config";
const PLUGIN_HEADER = '[plugins."kepler@kepler"]';

export function codexConfigPath(env: Env = process.env, home?: string): string {
  return join(codexHome(env, home), "config.toml");
}

/** A TOML basic string. JSON's escapes are valid TOML. */
const tomlString = (s: string): string => JSON.stringify(s);

/** True for a table header line of Kepler's server: `[mcp_servers.kepler]` or one of its sub-tables. */
function isKeplerServerHeader(line: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("kepler"|kepler)\s*(\.|\])/.test(line);
}

const isHeader = (line: string): boolean => /^\s*\[/.test(line);

/** `[mcp_servers.kepler]` itself or its `.env`: what connect writes. Other sub-tables (per-tool settings) are the user's and stay. */
function isKeplerServerOrEnv(line: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("kepler"|kepler)\s*(\.\s*("env"|env)\s*)?\]/.test(line);
}

interface Split {
  eol: "\n" | "\r\n";
  lines: string[];
}

function splitText(text: string): Split {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return { eol, lines };
}

/** The lines with every table `drop` matches cut out: its header up to the next header, blank lines included. */
function withoutTables(lines: string[], drop: (header: string) => boolean): string[] {
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (isHeader(line)) skipping = drop(line);
    if (!skipping) out.push(line);
  }
  return out;
}

/** The body lines of the first table whose header is exactly `header`, or null when there is none. */
function tableBody(lines: string[], header: string): string[] | null {
  const start = lines.findIndex((l) => l.trim() === header);
  if (start === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (isHeader(line)) break;
    body.push(line);
  }
  return body;
}

/** True when Codex has Kepler's Claude Code plugin turned on. */
export function codexPluginEnabled(text: string): boolean {
  const body = tableBody(splitText(text).lines, PLUGIN_HEADER);
  return body?.some((l) => /^\s*enabled\s*=\s*true\b/.test(l)) ?? false;
}

/** Sets `enabled = false` in Kepler's plugin table, when Codex has that table turned on. */
function turnPluginOff(lines: string[], header: string = PLUGIN_HEADER): string[] {
  const start = lines.findIndex((l) => l.trim() === header);
  if (start === -1) return lines;
  return lines.map((line, i) => {
    if (i <= start) return line;
    const inTable = !lines.slice(start + 1, i + 1).some(isHeader);
    return inTable ? line.replace(/^(\s*enabled\s*=\s*)true\b/, "$1false") : line;
  });
}

/**
 * Drops the old-name server tables, but only when they are the app's own (they run the old script or set
 * its variables). The old name's plugin table is turned off like Kepler's is, since it would start the old server.
 */
function withoutLegacy(lines: string[]): string[] {
  // Any spelling of the header counts (`[mcp_servers.loom]`, `[mcp_servers."loom"]`).
  const body: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (isHeader(line)) inside = isLegacyServerOrEnvHeader(line);
    else if (inside) body.push(line);
  }
  const kept = isLegacyMcpEntry(body.join("\n"))
    ? withoutTables(lines, isLegacyServerOrEnvHeader)
    : lines;
  return turnPluginOff(kept, LEGACY_CODEX_PLUGIN_HEADER);
}

function read(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function change(path: string, before: string | null, after: string): TextFileChange[] {
  if (before === after) return [];
  return [{ kind: "file", path, label: LABEL, before, after, text: after, raw: true }];
}

function join_(split: Split, lines: string[]): string {
  return lines.length === 0 ? "" : `${lines.join(split.eol)}${split.eol}`;
}

/** Writes `[mcp_servers.kepler]` (and its env) and turns off Codex's copy of the Claude Code plugin. */
export function planCodex({
  configPath,
  nodeExe,
  electronAsNode,
  keplerJs,
  dataDir,
}: CodexPlanInput): TextFileChange[] {
  const before = read(configPath);
  const split = splitText(before?.replace(/^﻿/, "") ?? "");
  let lines = withoutLegacy(turnPluginOff(withoutTables(split.lines, isKeplerServerOrEnv)));
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  const env: [string, string][] = [
    ...(electronAsNode ? [[RUN_AS_NODE, "1"] as [string, string]] : []),
    ["KEPLER_DATA_DIR", dataDir],
    ["KEPLER_CLIENT", "codex"],
  ];
  const block = [
    "[mcp_servers.kepler]",
    `command = ${tomlString(nodeExe)}`,
    `args = [${tomlString(keplerJs)}, "mcp"]`,
    "",
    "[mcp_servers.kepler.env]",
    ...env.map(([k, v]) => `${k} = ${tomlString(v)}`),
  ];
  lines = [...lines, ...(lines.length > 0 ? [""] : []), ...block];
  const bom = before?.startsWith("﻿") ? "﻿" : "";
  return change(configPath, before, `${bom}${join_(split, lines)}`);
}

/** Removes `[mcp_servers.kepler]` and its sub-tables, and the old-name server. Codex's copy of the Claude Code plugin stays as it is, except the old name's, which is turned off. */
export function planCodexDisconnect({
  configPath,
}: Pick<CodexPlanInput, "configPath">): TextFileChange[] {
  const before = read(configPath);
  if (before === null) return [];
  const bom = before.startsWith("﻿") ? "﻿" : "";
  const split = splitText(before.slice(bom.length));
  const lines = withoutTables(withoutLegacy(split.lines), isKeplerServerHeader);
  if (lines.join("\n") === split.lines.join("\n")) return [];
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  return change(configPath, before, `${bom}${join_(split, lines)}`);
}

/** The first string in `args = [...]` of `[mcp_servers.kepler]`, null when the table is missing. */
export function codexKeplerScript(text: string): string | null {
  const lines = splitText(text.replace(/^﻿/, "")).lines;
  const start = lines.findIndex((l) =>
    /^\s*\[\s*mcp_servers\s*\.\s*("kepler"|kepler)\s*\]/.test(l),
  );
  if (start === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (isHeader(line)) break;
    body.push(line);
  }
  const args = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(body.join("\n"))?.[1] ?? "";
  const first = /^\s*(?:'([^']*)'|("(?:[^"\\]|\\.)*"))/.exec(args);
  if (!first) return "";
  if (first[1] !== undefined) return first[1];
  try {
    return JSON.parse(first[2] as string) as string;
  } catch {
    return "";
  }
}
