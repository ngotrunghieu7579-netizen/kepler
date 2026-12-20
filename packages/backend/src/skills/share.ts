import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readFileIfExists, writeFileAtomic } from "../docs/files.js";
import { userSkillSources } from "./sources.js";

export type ShareMode = "off" | "manual" | "automatic";
export interface ShareStatus {
  mode: ShareMode;
  running: boolean;
  lastRun?: string;
  copied: number;
  skipped: string[];
  error?: string;
}

type Snapshot = Map<string, { hash: string; mode: number }>;
const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const fingerprint = (files: Snapshot) =>
  digest(JSON.stringify([...files].map(([path, file]) => [path, file.hash])));
async function directory(path: string) {
  const info = await lstat(path).catch((e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (info && !info.isDirectory()) throw Error("Folder is linked or occupied");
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
        throw Error("Private files");
      if (info.isDirectory()) {
        await walk(path);
        continue;
      }
      bytes += info.size;
      if (!info.isFile() || bytes > 32 * 1024 * 1024 || files.size >= 1000)
        throw Error("Unsupported package");
      files.set(path, { hash: digest(await readFile(full)), mode: info.mode });
    }
  }
  await walk("");
  if (!files.has("SKILL.md")) throw Error("Incomplete package");
  return files;
}

async function install(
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

export function createSkillSharing(dataDir: string, env: NodeJS.ProcessEnv) {
  const path = join(dataDir, "skill-sharing.json");
  let status: ShareStatus = { mode: "off", running: false, copied: 0, skipped: [] };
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
  const save = (mode: ShareMode) =>
    writeFileAtomic(path, JSON.stringify({ mode, baseline: [...baseline] }));
  let stopped = false;
  const active = () => !stopped && status.mode !== "off";
  async function run() {
    if (!active() || status.running) return { ...status };
    status = { mode: status.mode, running: true, copied: 0, skipped: [] };
    try {
      const roots = userSkillSources(env).map((s) => s.root);
      const names = new Set<string>();
      for (const root of roots) {
        if (!(await directory(root))) continue;
        for (const entry of await readdir(root, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "synced")
            continue;
          const marker = await lstat(join(root, entry.name, "SKILL.md")).catch((e) => {
            if (e.code !== "ENOENT") throw e;
          });
          if (marker?.isFile()) names.add(entry.name);
        }
      }
      let changed = false;
      for (const name of names) {
        if (!active()) break;
        try {
          const paths = roots.map((root) => join(root, name));
          const copies = await Promise.all(paths.map(snapshot));
          const previous = baseline.get(name);
          const hashes = copies.map((c) => c && fingerprint(c));
          const edits = new Set(hashes.filter((h) => h && h !== previous));
          if (edits.size > 1) throw Error("Conflicting edits");
          const hash = edits.values().next().value ?? previous;
          if (!hash) continue;
          const index = hashes.indexOf(hash);
          const files = copies[index];
          const source = paths[index];
          if (!files || !source) continue;
          // Never propagate deletions or silently reintroduce files removed from a package.
          for (const copy of copies)
            if (copy)
              for (const key of copy.keys()) if (!files.has(key)) throw Error("Removed file");
          for (const [i, target] of paths.entries()) {
            if (hashes[i] === hash) continue;
            await install(source, target, files, copies[i] ?? null, active);
            status.copied++;
          }
          if (previous !== hash) {
            baseline.set(name, hash);
            changed = true;
          }
        } catch {
          status.skipped.push(name);
        }
      }
      if (changed) save(status.mode);
      status.lastRun = new Date().toISOString();
    } catch {
      status.error = "Could not sync all folders. Check file access and try again.";
    } finally {
      status.running = false;
    }
    return { ...status };
  }
  return {
    stop() {
      stopped = true;
    },
    auto() {
      if (status.mode === "automatic") return run();
    },
    async request(action: ShareMode | "status" | "sync") {
      if (action === "sync") return run();
      if (action === "off" || action === "manual" || action === "automatic") {
        save(action);
        status.mode = action;
        if (action === "automatic") return run();
      }
      return { ...status };
    },
  };
}
