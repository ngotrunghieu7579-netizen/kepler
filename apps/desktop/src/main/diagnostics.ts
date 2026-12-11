// Copy diagnostics: what a person can paste into a bug report. The app's version, Windows', the
// back end's state, what the window adds (each client's connection, the job counts), and the last
// 50 log lines. Never memory text or titles; every path in the log lines is replaced, because a
// document's path carries its project and its title.
import { homedir, release } from "node:os";
import type { HostState } from "./host";

export const LOG_LINES = 50;

export interface KnownRoots {
  /** Kepler's data folder, shown as <data>. */
  dataDir?: string;
  /** The user's home folder (it carries their name), shown as <home>. */
  home?: string;
}

/** A root written either way round (\ or /), in any case. */
function rootPattern(root: string): RegExp {
  const parts = root
    .replace(/[\\/]+$/, "")
    .split(/[\\/]+/)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(parts.join("[\\\\/]+"), "gi");
}

// Where a path starts: a drive (C:\ or C:/), a UNC share (\\server), a root already replaced and
// followed by a separator, or a POSIX-looking absolute path (/a/…, not a fraction or a URL's host).
const START = String.raw`(?:[A-Za-z]:[\\/]|\\\\|<(?:data|home)>[\\/]|(?<![\w.<>])\/[\w.-]+\/)`;
// A "-quoted path runs to its closing quote (no path holds a "). Any other path runs to the end of
// the line, since its names may hold spaces (a user name, a project, a document's title), and a
// '-quoted one (Node's ENOENT and EPERM messages) may hold an apostrophe: John's plan.md.
const QUOTED = new RegExp(String.raw`(")${START}[^"\r\n]*"`, "g");
const UNQUOTED = new RegExp(String.raw`${START}[^\r\n]*`, "g");

/**
 * Replaces paths with <path> (G-13). The data and home folders are replaced first, literally, with
 * <data> and <home>, so a user name never survives; then every path to its closing quote, or to the
 * end of the line when it isn't quoted.
 */
export function redactPaths(line: string, roots: KnownRoots = {}): string {
  const known: [string, string][] = [];
  if (roots.dataDir) known.push([roots.dataDir, "<data>"]);
  for (const home of [roots.home, homedir(), process.env.USERPROFILE]) {
    if (home) known.push([home, "<home>"]);
  }
  // Longest first: the data folder usually sits inside the home folder.
  known.sort((a, b) => b[0].length - a[0].length);
  let out = line;
  for (const [root, label] of known) {
    if (root.replace(/[\\/]+$/, "").length > 3) out = out.replace(rootPattern(root), label);
  }
  return out.replace(QUOTED, "$1<path>$1").replace(UNQUOTED, "<path>");
}

export interface DiagnosticsInput {
  version: string;
  packaged: boolean;
  host: HostState;
  /** Lines the window adds: client connections and job counts, never memory text. */
  extra?: string;
  logLines: string[];
  osRelease?: string;
  /** Kepler's data folder, replaced wherever it appears. */
  dataDir?: string;
}

export function diagnosticsText(input: DiagnosticsInput): string {
  const roots: KnownRoots = { dataDir: input.dataDir };
  const redact = (line: string) => redactPaths(line, roots);
  const host =
    input.host.status === "failed"
      ? `failed (${input.host.problem.kind})${input.host.problem.detail ? `: ${redact(input.host.problem.detail)}` : ""}`
      : input.host.status;
  const lines = [
    "Kepler diagnostics",
    `Kepler version: ${input.version}${input.packaged ? "" : " (development build)"}`,
    `Windows version: ${input.osRelease ?? release()}`,
    `Back end: ${host}`,
  ];
  const extra = input.extra?.trim();
  if (extra) lines.push(...extra.split(/\r?\n/).map(redact));
  lines.push("", `Last ${LOG_LINES} log lines:`);
  const log = input.logLines.slice(-LOG_LINES).map(redact);
  lines.push(...(log.length > 0 ? log : ["(none)"]));
  return `${lines.join("\n")}\n`;
}
