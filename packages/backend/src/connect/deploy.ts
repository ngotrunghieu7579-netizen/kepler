// The frozen copy: `kepler connect` runs the clients from <data>\app\<stamp>-<sha>\, a copy of the
// back end made with `pnpm deploy`, so a branch build can't touch real data until connect runs again.
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  type Dirent,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { devCheckoutDataDir } from "../db/paths.js";
import { stampOf } from "./apply.js";

/** The folder of the development checkout `scriptFile` lives in, or null (an installed copy has none). */
export function findRepoRoot(scriptFile: string): string | null {
  const dev = devCheckoutDataDir(scriptFile);
  return dev ? dirname(dev) : null;
}

export function gitSha7(repoRoot: string): string {
  try {
    const out = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
      windowsHide: true,
    }).trim();
    return /^[0-9a-f]{4,}$/.test(out) ? out : "nogit";
  } catch {
    return "nogit";
  }
}

/** `<appRoot>\<yyyyMMdd-HHmmss>-<sha7>`: the folder the next copy goes into. */
export function frozenCopyDir({
  repoRoot,
  appRoot,
  now = new Date(),
}: {
  repoRoot: string;
  appRoot: string;
  now?: Date;
}): string {
  return join(appRoot, `${stampOf(now)}-${gitSha7(repoRoot)}`);
}

const COPY_NAME = /^\d{8}-\d{6}-[0-9a-z]+$/;

export interface DeployInput {
  repoRoot: string;
  appRoot: string;
  /** The data folder the check run uses. Default: a path inside the copy that is never created. */
  dataDir?: string;
  /** Where to put the copy. Default: `frozenCopyDir(...)`. */
  dir?: string;
  now?: Date;
}

export interface FrozenCopy {
  dir: string;
  keplerJs: string;
}

/**
 * Copies packages/backend (production dependencies only) into a new folder and checks that
 * the copy runs: `node <dir>\dist\kepler.js doctor`. Needs `pnpm build` first.
 * Older copies are left alone: call `pruneOldCopies` once the configs point at the new one.
 */
export function deployFrozen({ repoRoot, appRoot, dataDir, dir, now }: DeployInput): FrozenCopy {
  if (!existsSync(join(repoRoot, "packages", "backend", "dist", "kepler.js"))) {
    throw new Error("packages/backend/dist/kepler.js is missing. Run `pnpm build` first.");
  }
  const target = dir ?? frozenCopyDir({ repoRoot, appRoot, now });
  mkdirSync(dirname(target), { recursive: true });
  const keplerJs = join(target, "dist", "kepler.js");

  // pnpm is pnpm.cmd on Windows, which Node won't start without a shell. The one path argument is quoted by hand.
  const deploy = spawnSync(
    `pnpm --filter @kepler/backend deploy --prod --legacy --ignore-scripts "${target}"`,
    { cwd: repoRoot, shell: true, encoding: "utf8", timeout: 600_000, windowsHide: true },
  );
  if (deploy.status !== 0) {
    rmSync(target, { recursive: true, force: true });
    throw new Error(`pnpm deploy failed:\n${`${deploy.stdout}${deploy.stderr}`.trim()}`);
  }
  if (!existsSync(keplerJs)) {
    rmSync(target, { recursive: true, force: true });
    throw new Error(`pnpm deploy finished, but ${keplerJs} is not in the copy.`);
  }

  const doctor = spawnSync(process.execPath, [keplerJs, "doctor"], {
    env: { ...process.env, KEPLER_DATA_DIR: dataDir ?? join(target, ".doctor-data") },
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });
  if (doctor.status !== 0) {
    const output = `${doctor.stdout}${doctor.stderr}`.trim();
    rmSync(target, { recursive: true, force: true });
    throw new Error(`The new copy does not start (kepler doctor failed):\n${output}`);
  }
  return { dir: target, keplerJs };
}

/**
 * True when a `*.node` file under `dir` cannot be opened for writing (a process has it loaded:
 * Windows allows no write access to a mapped image), or when the folder cannot be walked.
 */
function inNodeUse(dir: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (inNodeUse(path)) return true;
    } else if (entry.name.endsWith(".node")) {
      try {
        closeSync(openSync(path, "r+"));
      } catch {
        return true;
      }
    }
  }
  return false;
}

export interface PruneOptions {
  /** Default: now. Copies are aged by the stamp in their name. */
  now?: Date;
  /** The newest copies (by name) that are never deleted. Default 2. */
  keepNewest?: number;
  /** Only copies older than this are deleted. Default 7. */
  minAgeDays?: number;
}

function stampTime(name: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec] = m.map(Number) as number[];
  return new Date(y as number, (mo as number) - 1, d, h, mi, sec).getTime();
}

/**
 * Deletes old copies in `appRoot` without ever half-deleting one a running process uses.
 * Never deleted: `keepDir`, the `keepNewest` newest copies, copies younger than `minAgeDays`,
 * and copies that one of the `referencedIn` config files still mentions (compared without
 * regard to case). Before a copy is deleted, every `*.node` file under it is opened for writing
 * and closed again (`inNodeUse`): Windows refuses that for a native module that a running
 * process has loaded, and the copy is then skipped whole. Then the copy is renamed to
 * `<dir>.deleting`, which Windows refuses while a file inside is open. Both checks are
 * Windows behaviour. A running process that holds only JS files open, or a hook that starts
 * later from a copy, is covered by the referenced-in-config, newest-two and 7-day rules, not by
 * these checks. Leftover `.deleting` folders from an earlier run are finished first.
 * Returns the copies it deleted.
 */
export function pruneOldCopies(
  appRoot: string,
  keepDir: string,
  referencedIn: string[] = [],
  { now = new Date(), keepNewest = 2, minAgeDays = 7 }: PruneOptions = {},
): string[] {
  let entries: string[];
  try {
    entries = readdirSync(appRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
  for (const name of entries) {
    if (!name.endsWith(".deleting") || !COPY_NAME.test(name.slice(0, -".deleting".length)))
      continue;
    try {
      rmSync(join(appRoot, name), { recursive: true, force: true });
    } catch {
      // Still in use: the next run tries again.
    }
  }

  const names = entries
    .filter((n) => COPY_NAME.test(n))
    .sort()
    .reverse(); // newest first
  const texts: string[] = [];
  for (const file of referencedIn) {
    try {
      texts.push(readFileSync(file, "utf8").toLowerCase());
    } catch {
      // A config that can't be read can't be checked: nothing to add.
    }
  }
  const cutoff = now.getTime() - minAgeDays * 24 * 60 * 60 * 1000;
  const removed: string[] = [];
  names.forEach((name, index) => {
    const dir = join(appRoot, name);
    if (index < keepNewest || dir.toLowerCase() === keepDir.toLowerCase()) return;
    const stamped = stampTime(name);
    if (stamped === null || stamped > cutoff) return;
    const needles = [dir, dir.replaceAll("\\", "\\\\"), dir.replaceAll("\\", "/")].map((n) =>
      n.toLowerCase(),
    );
    if (texts.some((t) => needles.some((n) => t.includes(n)))) return;
    if (inNodeUse(dir)) return; // a loaded native module: leave the copy whole
    const doomed = `${dir}.deleting`;
    try {
      renameSync(dir, doomed);
    } catch {
      return; // something inside is open: leave the copy whole
    }
    removed.push(dir);
    try {
      rmSync(doomed, { recursive: true, force: true });
    } catch {
      // Finished by the next run.
    }
  });
  return removed;
}
