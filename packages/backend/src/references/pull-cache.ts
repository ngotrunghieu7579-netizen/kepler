// GitHub pull request references and the shared, read-only view of the PR status cache. No network
// and no import from ops-app-only, so the MCP server can read a PR's last known state from the file
// the app host and the worker keep fresh (ops-app-only/handoff-pulls.ts writes it).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Work } from "../handoffs/schema.js";

export const PULL_CACHE_FILE = "github-pr-cache.json";

export type Pull = { repo: string; number: string; href: string; index: number };

export const pullCacheEntry = z.object({
  key: z.string().max(160),
  state: z.enum(["open", "merged", "closed", "draft"]),
  title: z.string().max(256),
  /** The PR's head commit when it was checked. */
  head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  checked: z.number().nonnegative().max(8640000000000000),
});
export const pullCacheSnapshot = z.object({
  cooldown: z.number().nonnegative(),
  entries: z.array(pullCacheEntry).max(500),
});

// Old packages can contain free-form notes. Recognise only complete GitHub
// references. Never send a supplied URL, query, fragment or credential over the wire.
const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
export function validRepo(value: string) {
  return repoPattern.test(value) && !value.endsWith("/.") && !value.endsWith("/..");
}

/** A GitHub PR reference (`https://github.com/o/r/pull/N[/files|commits|checks]` or `[o/r]#N`). */
export function parsePullRef(
  ref: string,
  base?: string,
): { repo: string; number: string; href: string } | null {
  const match =
    /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|commits|checks)?)?(?:[?#][^\s]*)?$/i.exec(
      ref,
    ) ?? /^(?:([^/#]+\/[^/#]+))?#([1-9]\d{0,9})$/.exec(ref);
  if (!match) return null;
  const repo = match[1] ?? base;
  const number = match[2];
  if (!repo || !number || !validRepo(repo)) return null;
  return { repo, number, href: `https://github.com/${repo}/pull/${number}` };
}

export function githubPulls({
  repository,
  pull_requests,
}: Pick<Work, "repository" | "pull_requests">): Pull[] {
  const base = repository
    ?.replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/i, "");
  const pulls: Pull[] = [];
  for (const [index, ref] of (pull_requests ?? []).entries()) {
    const parsed = parsePullRef(ref, base);
    if (parsed) pulls.push({ ...parsed, index });
  }
  return pulls;
}

/** The cache key for a PR. */
export const pullKey = (repo: string, number: string) => `${repo.toLowerCase()}#${number}`;

/** The last known state of a PR from the cache file, without the network. Any error is null. */
export function cachedPull(
  dataDir: string,
  repo: string,
  number: string,
): {
  state: "open" | "merged" | "closed" | "draft";
  title: string;
  head?: string;
  checked: number;
} | null {
  try {
    const raw = readFileSync(join(dataDir, PULL_CACHE_FILE), "utf8");
    const data = pullCacheSnapshot.parse(JSON.parse(raw));
    const e = data.entries.find((x) => x.key === pullKey(repo, number));
    if (!e) return null;
    return {
      state: e.state,
      title: e.title,
      ...(e.head ? { head: e.head } : {}),
      checked: e.checked,
    };
  } catch {
    return null;
  }
}
