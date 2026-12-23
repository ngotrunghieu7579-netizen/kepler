// What differs between the operating systems Kepler runs on: Windows (win32) and macOS (darwin).
// Every function takes the platform (and the environment and home folder where they matter) as
// arguments, so tests exercise both from any host, and paths are built with that platform's own
// separator (path.win32 or path.posix), never the host's. Linux is not supported yet; a third
// platform is one more branch in each function here.
import { homedir } from "node:os";
import path from "node:path";

export type Env = Record<string, string | undefined>;

/** The machine a function answers for. */
export interface PlatformContext {
  platform: NodeJS.Platform;
  env: Env;
  /** The user's home folder (os.homedir() on the host). */
  home: string;
}

/** This machine. */
export function hostContext(env: Env = process.env): PlatformContext {
  return { platform: process.platform, env, home: homeDir() };
}

/** The path functions of `platform`: backslashes on Windows, slashes elsewhere. */
export function pathsFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/**
 * The user's home folder. os.homedir() reads USERPROFILE on Windows and HOME on macOS, so a test
 * redirects it for a child process by setting both.
 */
export function homeDir(): string {
  return homedir();
}

/** Paths compare without case on Windows (NTFS) and with case elsewhere. */
export function pathKey(platform: NodeJS.Platform, p: string): string {
  return platform === "win32" ? p.toLowerCase() : p;
}

/**
 * The installed app's own executable, when this process is it: `Kepler.exe` on Windows,
 * `Kepler.app/Contents/MacOS/Kepler` on a Mac. Only meaningful under Electron's runtime
 * (`process.versions.electron`); under plain Node it is Node.
 */
export function appExecutable(execPath: string = process.execPath): string {
  return execPath;
}

/**
 * The folder beside the app's executable that holds `app.asar` and `kepler/`:
 *   Windows: <install>\Kepler.exe            → <install>\resources
 *   macOS:   Kepler.app/Contents/MacOS/Kepler → Kepler.app/Contents/Resources
 */
export function resourcesDir(platform: NodeJS.Platform, appExe: string): string {
  const p = pathsFor(platform);
  const dir = p.dirname(appExe);
  return platform === "darwin" ? p.join(dir, "..", "Resources") : p.join(dir, "resources");
}

/**
 * The app's executable for the `kepler.js` it ships, `<resources>/kepler/kepler.js` (the inverse of
 * `resourcesDir`). For a kepler.js started with plain Node, where process.execPath is not the app.
 */
export function appExecutableBeside(platform: NodeJS.Platform, keplerJs: string): string {
  const p = pathsFor(platform);
  const resources = p.join(p.dirname(keplerJs), "..");
  return platform === "darwin"
    ? p.join(resources, "..", "MacOS", "Memento")
    : p.join(resources, "..", "Memento.exe");
}

/**
 * Where Claude Code's own program usually is, in order, whether or not it exists (callers filter).
 * A Mac app started from the Dock or Finder gets launchd's PATH, not the shell's, so `which claude`
 * rarely finds it there: these are the places to look.
 *   Windows: the native installer, winget (per user, then machine-wide), the older "local" install
 *            (.exe, then .cmd), npm -g, npm with its prefix in Node's folder. Claude Desktop's own
 *            copy is found by claude-paths.ts, which has to read folders for it.
 *   macOS:   the native installer, the older "local" install, Homebrew (Apple silicon, then Intel).
 */
export function claudeCodeLocations({ platform, env, home }: PlatformContext): string[] {
  const p = pathsFor(platform);
  if (platform === "darwin") {
    return [
      p.join(home, ".local", "bin", "claude"),
      p.join(home, ".claude", "local", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    ];
  }
  if (platform !== "win32") return [];
  const out = [p.join(home, ".local", "bin", "claude.exe")];
  if (env.LOCALAPPDATA)
    out.push(p.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "claude.exe"));
  if (env.ProgramFiles) out.push(p.join(env.ProgramFiles, "WinGet", "Links", "claude.exe"));
  out.push(p.join(home, ".claude", "local", "claude.exe"));
  out.push(p.join(home, ".claude", "local", "claude.cmd"));
  if (env.APPDATA) out.push(p.join(env.APPDATA, "npm", "claude.cmd"));
  if (env.ProgramFiles) out.push(p.join(env.ProgramFiles, "nodejs", "claude.cmd"));
  return out;
}

export const DESKTOP_CONFIG_NAME = "claude_desktop_config.json";

/**
 * Claude Desktop's config file where the platform has one fixed place for it:
 *   macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json
 *   Windows: %APPDATA%\Claude\claude_desktop_config.json (the classic install; the Store build
 *            reads elsewhere, which claude-paths.ts looks for). Null without APPDATA.
 */
export function claudeDesktopConfig({ platform, env, home }: PlatformContext): string | null {
  const p = pathsFor(platform);
  if (platform === "darwin")
    return p.join(home, "Library", "Application Support", "Claude", DESKTOP_CONFIG_NAME);
  if (platform === "win32" && env.APPDATA)
    return p.join(env.APPDATA, "Claude", DESKTOP_CONFIG_NAME);
  return null;
}

/** Where Claude Desktop itself may be installed on a Mac (Finder's two Applications folders). */
export function claudeDesktopApps({ platform, home }: PlatformContext): string[] {
  if (platform !== "darwin") return [];
  return ["/Applications/Claude.app", path.posix.join(home, "Applications", "Claude.app")];
}

/** One argument for a POSIX shell: in single quotes, a quote inside written as '\''. */
export function posixQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export interface HookCommandInput {
  /** The program: Node, or the app's executable acting as Node (`electronAsNode`). */
  nodeExe: string;
  keplerJs: string;
  /** `session-start` or `session-end`. */
  sub: string;
  dataDir: string;
  /** Prefix ELECTRON_RUN_AS_NODE=1, so Electron's executable acts as plain Node. */
  electronAsNode?: boolean;
}

/**
 * The shell command a Claude Code hook runs. Claude Code runs hook commands in a POSIX shell:
 * Git Bash on Windows, sh on macOS. The data folder rides on the command line, as a hook has no
 * other way to learn it.
 *   Windows: ELECTRON_RUN_AS_NODE=1 "<exe>" "<kepler.js>" hook <sub> --data-dir "<dir>"
 *            (double quotes, unchanged since milestone 3: a changed string would make every
 *            connected PC see its plugin as out of date). When a path holds a $ or a backtick,
 *            which the shell would expand inside double quotes: single quotes, as on macOS.
 *   macOS:   ELECTRON_RUN_AS_NODE=1 '<exe>' '<kepler.js>' hook <sub> --data-dir '<dir>'
 *            (single quotes: nothing inside is expanded, and a quote is escaped)
 * A trailing separator is taken off the data folder: on Windows it would escape the closing quote.
 */
export function hookCommand(platform: NodeJS.Platform, input: HookCommandInput): string {
  const prefix = input.electronAsNode ? "ELECTRON_RUN_AS_NODE=1 " : "";
  const dataDir = input.dataDir.replace(/[\\/]+$/, "");
  const expands = [input.nodeExe, input.keplerJs, dataDir].some((v) => /[$`]/.test(v));
  const q = platform === "win32" && !expands ? (v: string) => `"${v}"` : posixQuote;
  return `${prefix}${q(input.nodeExe)} ${q(input.keplerJs)} hook ${input.sub} --data-dir ${q(dataDir)}`;
}

/** Matches Kepler's own hook commands in either quoting: `…kepler.js" hook` or `…kepler.js' hook`. */
export const KEPLER_HOOK_PATTERN = /kepler\.js["'] hook/;

/** The kepler.js a Kepler hook command runs, in either quoting; null when it names none. */
export function hookScriptOf(command: string): string | null {
  const double = /"([^"]*kepler\.js)" hook/i.exec(command);
  if (double) return double[1] as string;
  const single = /'((?:[^']|'\\'')*kepler\.js)' hook/i.exec(command);
  return single ? (single[1] as string).replaceAll("'\\''", "'") : null;
}

/**
 * A shell command line split into words, as sh reads it: '…' is literal, "…" is literal (Kepler
 * never puts $ or ` inside), a backslash outside quotes escapes the next character, and pieces
 * with no space between them make one word (so a POSIX-quoted '…'\''…' is one word).
 */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (c === "'" || c === '"') {
      const end = command.indexOf(c, i + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/**
 * The program and the script a Kepler hook command runs (`[program, kepler.js]`), and its data
 * folder: the words before `hook`, past any VAR=value prefix, and the word after `--data-dir`.
 */
export function hookCommandParts(command: string): { files: string[]; dataDir: string | null } {
  const words = shellWords(command);
  const at = words.indexOf("hook");
  const head = (at === -1 ? words : words.slice(0, at)).filter(
    (w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w),
  );
  const dir = words.indexOf("--data-dir");
  return { files: head, dataDir: dir === -1 ? null : (words[dir + 1] ?? null) };
}

/** The name of the terminal app a person types commands in. */
export function terminalName(platform: NodeJS.Platform): string {
  return platform === "darwin" ? "Terminal" : "PowerShell";
}
