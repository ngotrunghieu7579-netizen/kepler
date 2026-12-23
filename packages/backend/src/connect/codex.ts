// What `kepler connect codex` changes: Kepler's `[mcp_servers.kepler]` table in Codex's config.toml.
//
// Codex rewrites config.toml itself (trusted hooks, plugins, projects), so it is edited as text:
// Kepler's own tables are cut out and written again with the options and variables the user added to
// them, every other line stays byte for byte.
//
// Codex also reads Claude Code's plugin marketplaces, so with Claude Code connected it may already
// run Kepler through `kepler@kepler`. Connect turns that copy off (`enabled = false`), so Codex has one
// Kepler server, its own, which says it is Codex (KEPLER_CLIENT=codex).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codexHome } from "../claude-paths.js";
import type { FileChange } from "./apply.js";
import { RUN_AS_NODE } from "./claude-code.js";
import { ConnectFailure } from "./errors.js";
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
  handoffKey?: string;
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

/** `[mcp_servers.kepler]` itself. */
function isKeplerServer(line: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("kepler"|kepler)\s*\]/.test(line);
}

/** `[mcp_servers.kepler]` itself or its `.env`: what connect writes. Other sub-tables (per-tool settings) are the user's and stay. */
function isKeplerServerOrEnv(line: string): boolean {
  return /^\s*\[\s*mcp_servers\s*\.\s*("kepler"|kepler)\s*(\.\s*("env"|env)\s*)?\]/.test(line);
}

interface Split {
  eol: "\n" | "\r\n";
  /** Each line without its "\n". A "\r" before it stays on the line, so mixed line ends survive. */
  lines: string[];
}

function splitText(text: string): Split {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else if (eol === "\r\n") lines.push(`${lines.pop()}\r`); // the last line had no line end: it gets one
  return { eol, lines };
}

/** Where the TOML string that opens at `i` ends (just past its closing quotes), or -1 when a multi-line one never does. */
function stringEnd(text: string, i: number): number {
  const quote = text[i] as string;
  const triple = quote.repeat(3);
  const multi = text.startsWith(triple, i);
  for (let at = i + (multi ? 3 : 1); at < text.length; at++) {
    if (quote === '"' && text[at] === "\\") at++;
    else if (multi && text.startsWith(triple, at)) {
      at += 3;
      while (text[at] === quote) at++; // the value may itself end in a quote or two
      return at;
    } else if (!multi && text[at] === quote) return at + 1;
    else if (!multi && text[at] === "\n") return at;
  }
  return multi ? -1 : text.length;
}

interface Scan {
  /** Per line: it starts a statement of its own, so it isn't inside a multi-line string or array. */
  top: boolean[];
  /** Per line: it is a table header. */
  header: boolean[];
  /** False when a multi-line value never ends: the file isn't valid TOML. */
  closed: boolean;
}

function scan(lines: string[]): Scan {
  const text = lines.join("\n");
  const top = lines.length > 0 ? [true] : [];
  let depth = 0;
  let closed = true;
  let lineStart = true;
  for (let i = 0; i < text.length; ) {
    const c = text[i] as string;
    const header = lineStart && depth === 0 && /^[^\S\n]*\[/.test(lines[top.length - 1] as string);
    lineStart = false;
    if (c === "\n") {
      top.push(depth === 0);
      lineStart = true;
      i++;
    } else if (header || c === "#") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (c === '"' || c === "'") {
      const end = stringEnd(text, i);
      if (end === -1) closed = false;
      const stop = end === -1 ? text.length : end;
      for (const ch of text.slice(i, stop)) if (ch === "\n") top.push(false);
      i = stop;
    } else {
      if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") depth = Math.max(0, depth - 1);
      i++;
    }
  }
  return {
    top,
    header: lines.map((line, i) => top[i] === true && /^\s*\[/.test(line)),
    closed: closed && depth === 0,
  };
}

interface Table {
  header: string;
  body: string[];
}

/**
 * Cuts out every table whose header `drop` matches: its header up to the next header, blank lines
 * included. Comments right before the next table that stays (or the end) belong to that one, and stay.
 */
function cutTables(
  lines: string[],
  drop: (header: string) => boolean,
): { kept: string[]; cut: Table[] } {
  const { header } = scan(lines);
  const kept: string[] = [];
  const cut: Table[] = [];
  for (let i = 0; i < lines.length; ) {
    let end = i + 1;
    while (end < lines.length && !header[end]) end++;
    const line = lines[i] as string;
    const section = lines.slice(i, end);
    if (!header[i] || !drop(line)) kept.push(...section);
    else {
      let body = section.slice(1);
      if (end === lines.length || !drop(lines[end] as string)) {
        const last = body.findLastIndex((l) => !/^\s*(#|$)/.test(l));
        const comment = body.findIndex((l, n) => n > last && l.trim() !== "");
        if (comment !== -1) {
          kept.push(...body.slice(comment));
          body = body.slice(0, comment);
        }
      }
      cut.push({ header: line, body });
    }
    i = end;
  }
  return { kept, cut };
}

/** The body lines of the first table whose header matches, or null when there is none. */
function tableBody(lines: string[], matches: (header: string) => boolean): string[] | null {
  const { header } = scan(lines);
  const start = lines.findIndex((l, i) => header[i] && matches(l));
  if (start === -1) return null;
  const end = header.indexOf(true, start + 1);
  return lines.slice(start + 1, end === -1 ? lines.length : end);
}

/** True when Codex has Kepler's Claude Code plugin turned on. */
export function codexPluginEnabled(text: string): boolean {
  const body = tableBody(splitText(text).lines, (l) => l.trim() === PLUGIN_HEADER);
  return body?.some((l) => /^\s*enabled\s*=\s*true\b/.test(l)) ?? false;
}

/** Sets `enabled = false` in Kepler's plugin table, when Codex has that table turned on. */
function turnPluginOff(lines: string[], pluginHeader: string = PLUGIN_HEADER): string[] {
  const { header, top } = scan(lines);
  let inside = false;
  return lines.map((line, i) => {
    if (header[i]) inside = line.trim() === pluginHeader;
    return inside && top[i] ? line.replace(/^(\s*enabled\s*=\s*)true\b/, "$1false") : line;
  });
}

/**
 * Drops the old-name server tables, but only when they are the app's own (they run the old script or set
 * its variables). The old name's plugin table is turned off like Kepler's is, since it would start the old server.
 */
function withoutLegacy(lines: string[]): string[] {
  // Any spelling of the header counts (`[mcp_servers.loom]`, `[mcp_servers."loom"]`).
  const { kept, cut } = cutTables(lines, isLegacyServerOrEnvHeader);
  const own = isLegacyMcpEntry(cut.flatMap((t) => t.body).join("\n"));
  return turnPluginOff(own ? kept : lines, LEGACY_CODEX_PLUGIN_HEADER);
}

/** The first part of a statement's key, and what follows it: `.` (a dotted key) or `=`. */
function keyOf(statement: string): { key: string; dotted: boolean; rest: string } | null {
  const m = /^\s*(?:"([^"]*)"|'([^']*)'|([\w-]+))\s*([.=])\s*/.exec(statement);
  if (!m) return null;
  return {
    key: (m[1] ?? m[2] ?? m[3]) as string,
    dotted: m[4] === ".",
    rest: statement.slice(m[0].length),
  };
}

/** The `key = value` parts of an inline table, `{ a = 1, b = "x, y" }`. */
function inlineParts(table: string): string[] {
  if (!table.startsWith("{")) return [];
  const parts: string[] = [];
  let depth = 0;
  let from = 1;
  for (let i = 0; i < table.length; ) {
    const c = table[i] as string;
    if (c === '"' || c === "'") {
      const end = stringEnd(table, i);
      if (end === -1) break;
      i = end;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    if (depth === 0 || (depth === 1 && c === ",")) {
      parts.push(table.slice(from, i).trim());
      from = i + 1;
    }
    if (depth === 0) break;
    i++;
  }
  return parts.filter((p) => p !== "");
}

/** What connect decides in `[mcp_servers.kepler]`: how Kepler is started, and that it is on. The rest is the user's. */
const OWN_KEYS = new Set([
  "command",
  "args",
  "enabled",
  // A server reached over HTTP: Codex refuses these beside `command`.
  "url",
  "bearer_token_env_var",
  "http_headers",
  "env_http_headers",
]);
const OWN_ENV = new Set([RUN_AS_NODE, "KEPLER_DATA_DIR", "KEPLER_CLIENT", "KEPLER_HANDOFF_KEY"]);

/** What the user added to Kepler's own tables: options, variables (however they are written) and comments. */
function userAdditions(tables: Table[]): { options: string[]; env: string[] } {
  const options: string[] = [];
  const env: string[] = [];
  const loose: string[] = []; // comments with nothing of the user's below them
  const addEnv = (statement: string, comments: string[] = []) => {
    if (OWN_ENV.has(keyOf(statement)?.key ?? "")) loose.push(...comments);
    else env.push(...comments, ...statement.split("\n"));
  };
  for (const { header, body } of tables) {
    const isEnv = !isKeplerServer(header);
    const { top } = scan(body);
    let comments: string[] = [];
    for (let i = 0; i < body.length; ) {
      let end = i + 1;
      while (end < body.length && !top[end]) end++;
      const statement = body.slice(i, end).join("\n");
      i = end;
      if (statement.trim() === "") continue;
      if (/^\s*#/.test(statement)) {
        comments.push(statement);
        continue;
      }
      const key = keyOf(statement);
      if (isEnv) addEnv(statement, comments);
      else if (key?.key === "env" && key.dotted) addEnv(key.rest, comments);
      else if (key?.key === "env") {
        loose.push(...comments);
        for (const part of inlineParts(key.rest)) addEnv(part);
      } else if (OWN_KEYS.has(key?.key ?? "")) loose.push(...comments);
      else options.push(...comments, ...statement.split("\n"));
      comments = [];
    }
    loose.push(...comments);
  }
  return { options: [...options, ...loose], env };
}

function read(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function codexHandoffKey(path: string): string | undefined {
  const body = tableBody(
    splitText(read(path) ?? "").lines,
    (l) => l.trim() === "[mcp_servers.kepler.env]",
  );
  return body?.join("\n").match(/^\s*KEPLER_HANDOFF_KEY\s*=\s*"([^"]+)"/m)?.[1];
}

function change(path: string, before: string | null, after: string): TextFileChange[] {
  if (before === after) return [];
  return [{ kind: "file", path, label: LABEL, before, after, text: after, raw: true }];
}

const joinLines = (lines: string[]): string => lines.map((l) => `${l}\n`).join("");

/** The file's lines. Throws `config_invalid` when a value never ends, since its tables can't be told apart then. */
function splitConfig(path: string, text: string): Split {
  const split = splitText(text);
  if (!scan(split.lines).closed)
    throw new ConnectFailure("config_invalid", `${path} is not valid TOML. Nothing was changed.`, {
      path,
    });
  return split;
}

/** Writes `[mcp_servers.kepler]` (and its env), keeping what the user added to them, and turns off Codex's copy of the Claude Code plugin. */
export function planCodex({
  configPath,
  nodeExe,
  electronAsNode,
  keplerJs,
  dataDir,
  handoffKey,
}: CodexPlanInput): TextFileChange[] {
  const before = read(configPath);
  const { eol, lines: original } = splitConfig(configPath, before?.replace(/^﻿/, "") ?? "");
  const { kept, cut } = cutTables(original, isKeplerServerOrEnv);
  const added = userAdditions(cut);
  const lines = withoutLegacy(turnPluginOff(kept));
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  const env: [string, string][] = [
    ...(electronAsNode ? [[RUN_AS_NODE, "1"] as [string, string]] : []),
    ["KEPLER_DATA_DIR", dataDir],
    ["KEPLER_CLIENT", "codex"],
  ];
  if (handoffKey) env.push(["KEPLER_HANDOFF_KEY", handoffKey]);
  const block = [
    "[mcp_servers.kepler]",
    `command = ${tomlString(nodeExe)}`,
    `args = [${tomlString(keplerJs)}, "mcp"]`,
    ...added.options,
    "",
    "[mcp_servers.kepler.env]",
    ...env.map(([k, v]) => `${k} = ${tomlString(v)}`),
    ...added.env,
  ].map((line) => (eol === "\r\n" && !line.endsWith("\r") ? `${line}\r` : line));
  if (lines.length > 0) lines.push(eol === "\r\n" ? "\r" : "");
  lines.push(...block);
  const bom = before?.startsWith("﻿") ? "﻿" : "";
  return change(configPath, before, `${bom}${joinLines(lines)}`);
}

/** Removes `[mcp_servers.kepler]` and its sub-tables (Codex refuses one left without its server), and the old-name server. Codex's copy of the Claude Code plugin stays as it is, except the old name's, which is turned off. */
export function planCodexDisconnect({
  configPath,
}: Pick<CodexPlanInput, "configPath">): TextFileChange[] {
  const before = read(configPath);
  if (before === null) return [];
  const bom = before.startsWith("﻿") ? "﻿" : "";
  const { lines: original } = splitConfig(configPath, before.slice(bom.length));
  const lines = cutTables(withoutLegacy(original), isKeplerServerHeader).kept;
  if (joinLines(lines) === joinLines(original)) return [];
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  return change(configPath, before, `${bom}${joinLines(lines)}`);
}

/** The first string in `args = [...]` of `[mcp_servers.kepler]`, null when the table is missing. */
export function codexKeplerScript(text: string): string | null {
  const lines = splitText(text.replace(/^﻿/, "")).lines;
  const body = tableBody(lines, isKeplerServer);
  if (body === null) return null;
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
