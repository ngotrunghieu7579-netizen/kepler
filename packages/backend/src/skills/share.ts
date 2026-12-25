import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { readFileIfExists, writeFileAtomic } from "../docs/files.js";
import { macSystemPath } from "../references/canonical.js";
import { parseSkillFile } from "./frontmatter.js";
import { MAX_SKILL_BYTES } from "./scan.js";
import { userSkillSources } from "./sources.js";

export type ShareMode = "off" | "manual" | "automatic";
export interface SharedSkill {
  folder: string;
  names: string[];
  present: string[];
  matching: string[];
  state: "synced" | "pending" | "conflict" | "skipped";
  reason?: string;
}
export interface ShareStatus {
  skills: SharedSkill[];
  mode: ShareMode;
  running: boolean;
  lastRun?: string;
  copied: number;
  skipped: string[];
  error?: string;
}

type Snapshot = Map<string, { hash: string; mode: number; skillName?: string }>;
const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const fingerprint = (files: Snapshot) =>
  digest(JSON.stringify([...files].map(([path, file]) => [path, file.hash])));
class PackageError extends Error {}

async function directory(path: string) {
  const info = await lstat(path).catch((e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (info && !info.isDirectory()) throw new PackageError("Linked or occupied folder");
  return !!info;
}

// Only plain personal packages. Never traverse links or distribute local credentials.
async function snapshot(root: string) {
  if (!(await directory(root))) return null;
  const files: Snapshot = new Map();
  let bytes = 0;
  async function walk(relative: string) {
    for (const name of (await readdir(join(root, relative))).sort()) {
      const path = join(relative, name);
      const full = join(root, path);
      const info = await lstat(full);
      if (name.startsWith(".") || name === "node_modules" || /\.(pem|key|pfx)$/i.test(name))
        throw new PackageError("Contains private files or dependencies");
      if (info.isDirectory()) {
        await walk(path);
        continue;
      }
      bytes += info.size;
      if (!info.isFile() || bytes > 32 * 1024 * 1024 || files.size >= 1000)
        throw new PackageError("Contains links or exceeds the size limit");
      const data = await readFile(full);
      const skillName =
        path === "SKILL.md" ? parseSkillFile(data.toString("utf8")).name : undefined;
      files.set(path, { hash: digest(data), mode: info.mode, skillName });
    }
  }
  await walk("");
  if (!files.has("SKILL.md")) throw new PackageError("Missing SKILL.md");
  return files;
}

// A failed first copy must never leave a half-installed package blocking every later retry.
async function install(
  source: string,
  target: string,
  files: Snapshot,
  old: Snapshot | null,
  active: () => boolean,
) {
  const root = dirname(target);
  if (!(await directory(root))) await mkdir(root, { recursive: true });
  if (old) {
    const current = await snapshot(target);
    if (!current || fingerprint(current) !== fingerprint(old)) throw Error("Destination changed");
    return writePackage(source, target, files, old, active);
  }
  const staging = join(root, ".staging");
  if (!(await directory(staging))) await mkdir(staging, { recursive: true });
  const temp = await mkdtemp(join(staging, "memento-"));
  try {
    await writePackage(source, temp, files, null, active);
    if ((await directory(target)) || !active()) throw Error("Destination changed");
    await rename(temp, target);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function writePackage(
  source: string,
  target: string,
  files: Snapshot,
  old: Snapshot | null,
  active: () => boolean,
) {
  // Publish the entry point last. New files use exclusive creation, edits use a sibling temporary file.
  for (const path of [...files.keys()].sort(
    (a, b) => Number(a === "SKILL.md") - Number(b === "SKILL.md"),
  )) {
    const file = files.get(path);
    const before = old?.get(path);
    if (!file || before?.hash === file.hash) continue;
    const data = await readFile(join(source, path));
    if (digest(data) !== file.hash) throw Error("Source changed");
    const dest = join(target, path);
    await mkdir(dirname(dest), { recursive: true });
    if (!active()) throw Error("Stopped");
    if (!before) {
      await writeFile(dest, data, { flag: "wx", mode: file.mode });
      continue;
    }
    const tmp = `${dest}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, data, { flag: "wx", mode: before.mode });
      if (
        !(await lstat(dest)).isFile() ||
        digest(await readFile(dest)) !== before.hash ||
        !active()
      )
        throw Error("Destination changed");
      await rename(tmp, dest);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
}

type Root = { root: string; agent: string };

// A linked install can represent the same skill in another personal root. Resolve
// it only to an existing plain peer, and always read and write through that peer.
async function packagePath(path: string, peers: string[]) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info?.isSymbolicLink()) return path;
  const target = await realpath(path).catch(() => undefined);
  if (target) {
    for (const peer of peers) {
      if (relative(macSystemPath(peer), target) !== "") continue;
      if ((await lstat(peer)).isDirectory()) return peer;
    }
  }
  throw new PackageError("Linked folder points outside this skill's personal copies");
}

// The library groups by front matter name. Sharing uses the actual folder name, so
// keep both identities and never create a second installation under a different alias.
async function discover(roots: Root[]) {
  const groups = new Map<string, SharedSkill>();
  const byName = new Map<string, SharedSkill>();
  for (const { root, agent } of roots) {
    if (!(await directory(root))) continue;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const folder = entry.name;
      if (
        folder.startsWith(".") ||
        ["synced", "node_modules"].includes(folder.toLowerCase()) ||
        (!entry.isDirectory() && !entry.isSymbolicLink())
      )
        continue;
      let name = folder;
      let reason: string | undefined;
      try {
        const path = join(root, folder);
        const source = entry.isSymbolicLink()
          ? await packagePath(
              path,
              roots.map((peer) => join(peer.root, folder)),
            )
          : path;
        const marker = join(source, "SKILL.md");
        const info = await lstat(marker);
        if (!info.isFile() || info.size > MAX_SKILL_BYTES) reason = "Linked or oversized SKILL.md";
        else name = parseSkillFile(await readFile(marker, "utf8")).name ?? folder;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        reason = error instanceof PackageError ? error.message : "Cannot read SKILL.md";
      }
      const item: SharedSkill = groups.get(folder) ?? {
        folder,
        names: [],
        present: [],
        matching: [],
        state: "pending",
      };
      groups.set(folder, item);
      item.present.push(agent);
      if (!item.names.includes(name)) item.names.push(name);
      if (reason) item.reason = reason;
      const other = byName.get(name);
      if (other && other !== item) {
        other.reason = item.reason = "Same skill name in multiple folders";
      }
      byName.set(name, item);
    }
  }
  return [...groups.values()];
}

async function reconcile(
  roots: Root[],
  item: SharedSkill,
  previous: string | undefined,
  copy: boolean,
  active: () => boolean,
  copied: () => void,
) {
  if (item.reason) throw new PackageError(item.reason);
  const locations = roots.map(({ root }) => join(root, item.folder));
  const resolvePackages = () => Promise.all(locations.map((path) => packagePath(path, locations)));
  const paths = await resolvePackages();
  const copies = await Promise.all(paths.map(snapshot));
  const hashes = copies.map((c) => c && fingerprint(c));
  const edits = new Set(hashes.filter((h) => h && h !== previous));
  if (edits.size > 1) {
    item.state = "conflict";
    item.reason = "Different edits in multiple folders";
    return;
  }
  const hash = edits.values().next().value ?? previous;
  if (!hash) throw Error("Source disappeared");
  const index = hashes.indexOf(hash);
  const files = copies[index];
  const source = paths[index];
  if (!files || !source) throw Error("Source disappeared");
  // A deleted support file may be an interrupted save. Never erase another agent's copy.
  for (const other of copies)
    if (other)
      for (const key of other.keys())
        if (!files.has(key)) throw new PackageError("A file was removed from one copy");
  item.matching = roots.filter((_, i) => hashes[i] === hash).map((r) => r.agent);
  if (item.matching.length < roots.length) {
    if (!copy) return;
    const updated = new Set<string>();
    for (const [i, target] of paths.entries()) {
      if (hashes[i] === hash || updated.has(target)) continue;
      await install(source, target, files, copies[i] ?? null, active);
      updated.add(target);
      copied();
    }
    // Include the source in the final check. An edit during copying must never earn a check mark.
    const verified = await Promise.all((await resolvePackages()).map(snapshot));
    if (verified.some((c) => !c || fingerprint(c) !== hash)) throw Error("Changed during sync");
  }
  item.names = [files.get("SKILL.md")?.skillName ?? item.folder];
  item.present = item.matching = roots.map((r) => r.agent);
  item.state = "synced";
  return hash;
}

export function createSkillSharing(dataDir: string, env: NodeJS.ProcessEnv) {
  const path = join(dataDir, "skill-sharing.json");
  const empty = (mode: ShareMode): ShareStatus => ({
    mode,
    running: false,
    copied: 0,
    skipped: [],
    skills: [],
  });
  let status = empty("off");
  let baseline = new Map<string, string>();
  try {
    const saved = JSON.parse(readFileIfExists(path) ?? "null");
    if (saved) {
      baseline = new Map(saved.baseline);
      if (saved.mode === "automatic" || saved.mode === "manual") status.mode = saved.mode;
    }
  } catch {
    status.error = "Could not read sync settings. Sync is off.";
  }
  const save = (mode: ShareMode, hashes = baseline) =>
    writeFileAtomic(path, JSON.stringify({ mode, baseline: [...hashes] }));
  let stopped = false;
  let generation = 0;
  let running: Promise<ShareStatus> | undefined;
  async function run(copy: boolean, token: number) {
    const active = () => !stopped && token === generation && status.mode !== "off";
    if (!active()) return status;
    const result = empty(status.mode);
    if (!copy) {
      result.lastRun = status.lastRun;
      result.copied = status.copied;
    }
    status = { ...status, running: true };
    try {
      const roots = userSkillSources(env);
      const next = new Map(baseline);
      let changed = false;
      result.skills = await discover(roots);
      for (const item of result.skills) {
        if (!active()) break;
        try {
          const previous = baseline.get(item.folder);
          const hash = await reconcile(roots, item, previous, copy, active, () => result.copied++);
          if (copy && hash && hash !== previous) {
            next.set(item.folder, hash);
            changed = true;
          }
        } catch (error) {
          item.state = "skipped";
          item.matching = [];
          item.reason =
            error instanceof PackageError
              ? error.message
              : "Folder changed or could not be accessed";
        }
        if (item.reason) result.skipped.push(item.folder);
      }
      if (!active()) return status;
      if (changed) {
        save(status.mode, next);
        baseline = next;
      }
      if (copy) result.lastRun = new Date().toISOString();
    } catch {
      result.error = "Could not sync all folders. Check file access and try again.";
    }
    if (active()) status = result;
    return status;
  }

  // A manual request during a background check waits for its own pass. Changing
  // modes invalidates queued work and prevents the old pass publishing more files.
  function schedule(copy: boolean) {
    const token = generation;
    const task = (running ?? Promise.resolve()).then(() => run(copy, token));
    running = task;
    return task.finally(() => {
      if (running === task) running = undefined;
    });
  }
  return {
    stop() {
      stopped = true;
    },
    auto() {
      if (status.mode !== "off" && !running) return schedule(status.mode === "automatic");
    },
    async request(action: ShareMode | "status" | "sync") {
      if (action === "sync") return schedule(true);
      if (action === "off" || action === "manual" || action === "automatic") {
        save(action);
        generation++;
        status = empty(action);
        if (action !== "off") return schedule(action === "automatic");
      }
      return status;
    },
  };
}
