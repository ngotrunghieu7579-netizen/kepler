// Whether a commit exists in any of the given local checkouts (spec Builder call): read-only
// `git cat-file -e <sha>^{commit}`, never a fetch. No checkout, or no git, means unavailable.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RefState } from "./states.js";

export function commitState(sha: string, checkouts: string[]): RefState {
  const repos = checkouts.filter((dir) => existsSync(join(dir, ".git")));
  if (repos.length === 0) return "unavailable";
  let checked = false;
  for (const dir of repos) {
    const r = spawnSync("git", ["-C", dir, "cat-file", "-e", `${sha}^{commit}`], {
      timeout: 3000,
      windowsHide: true,
      stdio: "ignore",
    });
    if (r.error) continue; // git missing or timed out: this checkout tells us nothing
    checked = true;
    if (r.status === 0) return "current";
  }
  return checked ? "missing" : "unavailable";
}
