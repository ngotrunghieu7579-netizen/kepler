// Whether a commit exists in any of the given local checkouts (spec Builder call): read-only
// `git rev-parse -q --verify <sha>^{commit}`, never a fetch. It exits 0 when the commit is there,
// 1 when the checkout was read and it is not, and 128 when git can't read the checkout at all (not
// a repository, dubious ownership, corrupt): only 0 and 1 count as checked. No checkout, no git or
// a malformed sha means unavailable.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RefState } from "./states.js";

const SHA = /^[0-9a-f]{4,64}$/i;

export function commitState(sha: string, checkouts: string[]): RefState {
  if (!SHA.test(sha)) return "unavailable";
  const repos = checkouts.filter((dir) => existsSync(join(dir, ".git")));
  if (repos.length === 0) return "unavailable";
  let checked = false;
  for (const dir of repos) {
    const r = spawnSync("git", ["-C", dir, "rev-parse", "-q", "--verify", `${sha}^{commit}`], {
      timeout: 3000,
      windowsHide: true,
      stdio: "ignore",
    });
    if (r.error) continue; // git missing or timed out: this checkout tells us nothing
    if (r.status === 0) return "current";
    if (r.status === 1) checked = true;
  }
  return checked ? "missing" : "unavailable";
}
