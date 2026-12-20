import { join } from "node:path";
import type { z } from "zod";
import type { Store } from "../db/open.js";
import { readFileIfExists, writeFileAtomic } from "../docs/files.js";
import { getPolicy } from "../handoffs/access.js";
import { appendLog } from "../logs.js";
import {
  PULL_CACHE_FILE,
  type Pull,
  pullCacheSnapshot,
  pullKey,
  validRepo,
} from "../references/pull-cache.js";

export type { Pull } from "../references/pull-cache.js";
export { githubPulls } from "../references/pull-cache.js";
export type PullStatus =
  | {
      state: "open" | "merged" | "closed" | "draft";
      title: string;
      /** The head commit when checked (40 lowercase hex characters), when GitHub gave one. */
      head?: string;
      staleAt?: number;
    }
  | { state: "unknown" | "limited" | "off" };

const snapshot = pullCacheSnapshot;
type Cache = z.infer<typeof snapshot> & { pending: Map<string, Promise<PullStatus>> };
const caches = new WeakMap<Store, Cache>();
function cacheFor(store: Store) {
  let cache = caches.get(store);
  if (cache) return cache;
  const path = join(store.dataDir, PULL_CACHE_FILE);
  let data: z.infer<typeof snapshot> = { cooldown: 0, entries: [] };
  try {
    const raw = readFileIfExists(path);
    if (raw) data = snapshot.parse(JSON.parse(raw));
  } catch {
    /* Disposable cache. */
  }
  cache = { ...data, pending: new Map() };
  caches.set(store, cache);
  return cache;
}
function save(store: Store, { entries, cooldown }: Cache) {
  try {
    writeFileAtomic(join(store.dataDir, PULL_CACHE_FILE), JSON.stringify({ entries, cooldown }));
  } catch {
    /* The in-memory cache still works. */
  }
}

let inFlight = 0;
const waiting: (() => void)[] = [];
export async function pullStatus(
  store: Store,
  input: Pick<Pull, "repo" | "number">,
): Promise<PullStatus> {
  if (getPolicy(store.dataDir).github === false) return { state: "off" };
  const { repo, number } = input;
  if (
    typeof repo !== "string" ||
    !validRepo(repo) ||
    typeof number !== "string" ||
    !/^[1-9]\d{0,9}$/.test(number)
  )
    return { state: "unknown" };
  const key = pullKey(repo, number);
  const cache = cacheFor(store);
  const old = cache.entries.find((e) => e.key === key);
  const age = old ? Date.now() - old.checked : Infinity;
  if (old && age >= 0 && age < (old.state === "merged" ? 86400000 : 900000))
    return { state: old.state, title: old.title, ...(old.head ? { head: old.head } : {}) };
  const pending = cache.pending.get(key);
  if (pending) return pending;
  const task = refresh(store, input, cache)
    .then((result): PullStatus => {
      if (getPolicy(store.dataDir).github === false) return { state: "off" };
      if ("title" in result) {
        cache.entries = [
          { key, ...result, checked: Date.now() },
          ...cache.entries.filter((e) => e.key !== key),
        ].slice(0, 500);
        save(store, cache);
      } else if (old && result.state !== "off") {
        return {
          state: old.state,
          title: old.title,
          ...(old.head ? { head: old.head } : {}),
          staleAt: old.checked,
        };
      }
      return result;
    })
    .finally(() => cache.pending.delete(key));
  cache.pending.set(key, task);
  return task;
}
async function refresh(
  store: Store,
  { repo, number }: Pick<Pull, "repo" | "number">,
  cache: Cache,
): Promise<PullStatus> {
  if (waiting.length >= 32 || Date.now() < cache.cooldown) return { state: "limited" };
  if (inFlight >= 4) await new Promise<void>((resume) => waiting.push(resume));
  else inFlight++;
  try {
    if (Date.now() < cache.cooldown) return { state: "limited" };
    if (getPolicy(store.dataDir).github === false) return { state: "off" };
    appendLog(store.dataDir, "network.log", "Public GitHub pull request status for Handoffs");
    const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Memento-Desktop" },
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || response.status === 403) {
        const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
        const retry = Number(response.headers.get("retry-after")) * 1000;
        cache.cooldown = Math.max(
          cache.cooldown,
          Date.now() + 60000,
          Math.min(Math.max(reset || 0, Date.now() + (retry || 0)), Date.now() + 3600000),
        );
        save(store, cache);
        return { state: "limited" };
      }
      return { state: "unknown" };
    }
    const info = (await response.json()) as {
      merged?: boolean;
      state?: string;
      draft?: boolean;
      title?: string;
      head?: { sha?: unknown };
    };
    if (
      typeof info.title !== "string" ||
      typeof info.merged !== "boolean" ||
      !["open", "closed"].includes(info.state ?? "")
    )
      return { state: "unknown" };
    const state = info.merged
      ? "merged"
      : info.state === "closed"
        ? "closed"
        : info.draft
          ? "draft"
          : "open";
    const head =
      typeof info.head?.sha === "string" && /^[0-9a-f]{40}$/.test(info.head.sha)
        ? info.head.sha
        : undefined;
    return { state, title: info.title.slice(0, 256), ...(head ? { head } : {}) };
  } catch {
    return { state: "unknown" };
  } finally {
    const next = waiting.shift();
    if (next) next();
    else inFlight--;
  }
}
