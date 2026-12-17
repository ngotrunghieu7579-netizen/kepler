// Whether a commit exists in any of the given local checkouts (spec Builder call): read-only
// `git cat-file --batch-check`, never a fetch. Every sha asked about together goes to one git per
// checkout (checkCommits), so a trace showing many commits spawns git once per folder. Each answer
// is per checkout: found, absent (git read the checkout and has no such commit) or unreadable (no
// git, a timeout, or a checkout git cannot read: not a repository, dubious ownership, corrupt).
// A found commit is kept for the process lifetime, since a commit's existence never goes away by
// itself; absent and unreadable are asked again after a minute. A malformed sha, or no checkout,
// is unavailable.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RefState } from "./states.js";

const SHA = /^[0-9a-f]{4,64}$/i;
const FOUND_LINE = /^[0-9a-f]{40,64} commit \d+$/;
const ABSENT_LINE = / (?:missing|ambiguous)$/;

const KEPT_MS = 60_000;
/** Memory bounds, not time limits: the oldest answer goes first. */
const FOUND_KEPT = 8192;
const OTHERS_KEPT = 512;

type Answer = "found" | "absent" | "unreadable";
const found = new Set<string>();
const others = new Map<string, { at: number; answer: Exclude<Answer, "found"> }>();

const keyOf = (dir: string, sha: string) => `${dir}\u0000${sha.toLowerCase()}`;
const isCheckout = (dir: string) => existsSync(join(dir, ".git"));

function cached(dir: string, sha: string, at: number): Answer | undefined {
  const key = keyOf(dir, sha);
  if (found.has(key)) return "found";
  const hit = others.get(key);
  return hit && at - hit.at < KEPT_MS ? hit.answer : undefined;
}

function remember(dir: string, sha: string, answer: Answer, at: number): void {
  const key = keyOf(dir, sha);
  others.delete(key);
  if (answer === "found") {
    found.delete(key);
    found.add(key);
    if (found.size > FOUND_KEPT) found.delete(found.values().next().value as string);
    return;
  }
  others.set(key, { at, answer });
  if (others.size > OTHERS_KEPT) others.delete(others.keys().next().value as string);
}

/** One git for one checkout: each sha's answer, read from its line of output by position. */
function ask(dir: string, shas: string[], at: number): void {
  const r = spawnSync("git", ["-C", dir, "cat-file", "--batch-check"], {
    input: shas.map((sha) => `${sha}^{commit}\n`).join(""),
    encoding: "utf8",
    timeout: 3000,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = !r.error && r.status === 0 ? (r.stdout ?? "").split(/\r?\n/) : [];
  shas.forEach((sha, i) => {
    const line = lines[i] ?? "";
    const answer = FOUND_LINE.test(line)
      ? "found"
      : ABSENT_LINE.test(line)
        ? "absent"
        : "unreadable";
    remember(dir, sha, answer, at);
  });
}

export interface CommitCheck {
  sha: string;
  checkouts: string[];
}

/**
 * Asks about every commit not answered yet, with one git per checkout, so the commitState calls
 * that follow read the answers kept here. A commit already found in one of its checkouts is not
 * asked about again anywhere.
 */
export function checkCommits(checks: readonly CommitCheck[]): void {
  askUnanswered(checks, Date.now());
}

function askUnanswered(checks: readonly CommitCheck[], at: number): void {
  const byDir = new Map<string, Set<string>>();
  for (const { sha, checkouts } of checks) {
    if (!SHA.test(sha)) continue;
    const dirs = checkouts.filter(isCheckout);
    if (dirs.some((dir) => cached(dir, sha, at) === "found")) continue;
    for (const dir of dirs) {
      if (cached(dir, sha, at) !== undefined) continue;
      const shas = byDir.get(dir) ?? new Set<string>();
      shas.add(sha.toLowerCase());
      byDir.set(dir, shas);
    }
  }
  for (const [dir, shas] of byDir) ask(dir, [...shas], at);
}

export function commitState(sha: string, checkouts: string[]): RefState {
  if (!SHA.test(sha)) return "unavailable";
  const dirs = checkouts.filter(isCheckout);
  if (dirs.length === 0) return "unavailable";
  const at = Date.now();
  askUnanswered([{ sha, checkouts: dirs }], at);
  let checked = false;
  for (const dir of dirs) {
    const answer = cached(dir, sha, at);
    if (answer === "found") return "current";
    if (answer === "absent") checked = true;
  }
  return checked ? "missing" : "unavailable";
}
