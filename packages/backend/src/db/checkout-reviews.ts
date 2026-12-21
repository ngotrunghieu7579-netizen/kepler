import { randomUUID } from "node:crypto";
import type { Db } from "./connection.js";
import { revision } from "./reviews.js";

type Claim = { id: string; project_id: string | null; title: string; body: string; kind: string };

// Only compare explicit instructions about a working copy. A build artifact, data directory,
// historical mention or example path by itself says nothing about where development belongs.
function checkout(claim: Claim) {
  const text = `${claim.title}\n${claim.body}`;
  if (
    !/\b(?:checkout|working copy|worktree|workspace|repo(?:sitory)?|project root|development folder)\b/i.test(
      text,
    )
  )
    return;
  // Match a quoted path literally. For bare paths keep spaces in folder names, but
  // stop at sentence boundaries, a new absolute path or a transition ("moved X to Y").
  // In particular, never reduce "Memory app dev" and "Memory archive" to "Memory".
  const paths = text.matchAll(
    /(?:^|[\s(=])(?:\x60([^\x60\n]*[\\/][^\x60\n]+)\x60|"([^"\n]*[\\/][^"\n]+)"|'([^'\n]*[\\/][^'\n]+)'|((?:[a-z]:[\\/]|\\\\|\/|[\w.-]+[\\/])[\p{L}\p{N}._/\\-]+(?:(?<!\.)[ \t]+(?!(?:to|from|for|and|or|on|in|at|as|is|was|were|has|with|instead|only|must|should|when|where|before|after|because|so|then|but|not|during|until)\b|[a-z]:[\\/])[\p{L}\p{N}_.-][\p{L}\p{N}._/\\-]*)*))/gimu,
  );
  let current = "",
    old = "",
    explicit = false;
  for (const match of paths) {
    const path = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "")
      .replace(/[.\\/]+$/, "")
      .replaceAll("\\", "/")
      .toLowerCase();
    if (!path?.includes("/")) continue;
    const before =
      text
        .slice(Math.max(0, match.index - 125), match.index)
        .split(/[\n.!?;]/)
        .at(-1)
        ?.trim() ?? "";
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 60);
    if (
      /\b(?:moved|renamed|relocated)(?:\s+the\s+(?:checkout|repo|folder))?\s+from$/i.test(before) ||
      /^\s+(?:was\s+)?(?:renamed|moved|relocated)\s+to\b/i.test(after)
    ) {
      old = path;
      continue;
    }
    if (
      /\b(?:never|not|previously|used to|formerly|example|old|avoid)\b/i.test(before) &&
      !(old && /\bto$/i.test(before))
    )
      continue;
    const destination = !!old && /\bto$/i.test(before);
    const working =
      /\b(?:work|develop|build|checkout|repo(?:sitory)?|workspace|branches|project root|working copy|development folder)\b/i;
    const named =
      /\b(?:repo(?:sitory)?|checkout|workspace|working copy|project root|development folder)(?:\s+(?:now|is|lives|in|at|path|located|under)){0,4}\s*[:=]?$/i.test(
        before,
      );
    const directive =
      (working.test(before) || working.test(claim.title)) &&
      (/\b(?:only|canonical|must|always|exclusively|sole)\b(?:\s+[\w-]+){0,7}\s*[:=]?$/i.test(
        before,
      ) ||
        /^\s+is the (?:only|canonical|current)\b/i.test(after));
    if (!destination && !named && !directive) continue;
    if (
      !/^(?:\w:)?\//.test(path) &&
      !match[0].includes("\\") &&
      !/\b(?:checkout|working copy|workspace|folder|root)\b/i.test(before)
    )
      continue;
    if (path.includes("://") || /\.(?:js|ts|json|md|exe|png|mjs|css)$/i.test(path)) continue;
    if (!current || destination || directive) {
      current = path;
      explicit = directive;
    }
  }
  return current ? { current, old, explicit } : undefined;
}

const same = (a: string, b: string) => a === b || (!/^(?:\w:)?\//.test(b) && a.endsWith(`/${b}`));

// Reuse revision-bound decisions, stale-review triggers and cross-client dispute protection.
// A rule-based review does not require the optional NLI model. No winner is inferred.
export function checkCheckoutClaims(db: Db, changed?: Claim) {
  if (changed && (changed.kind === "session_summary" || !checkout(changed))) return;
  const query = db.prepare(String.raw`select m.id,m.title,m.body,m.kind,m.project_id from memory m
    where m.archived=0 and m.kind!='session_summary' and (instr(m.body,'\') or instr(m.body,'/') or instr(m.title,'\') or instr(m.title,'/'))
    and (? is null or m.project_id is ?)`);
  const byProject = new Map<
    string | null,
    { id: string; current: string; old: string; explicit: boolean }[]
  >();
  for (const row of query.all(changed?.id ?? null, changed?.project_id ?? null) as Claim[]) {
    const match = checkout(row);
    if (!match) continue;
    const list = byProject.get(row.project_id) ?? [];
    list.push({ id: row.id, ...match });
    byProject.set(row.project_id, list);
  }
  const insert =
    db.prepare(`insert or ignore into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
    select ?,x.id,y.id,${revision("x")},${revision("y")},'checkout',0,0,1,?
    from memory x join memory y where x.id=? and y.id=? and x.project_id is y.project_id
    and not exists(select 1 from link where from_id=x.id and to_id=y.id and kind='conflicts_with')`);
  for (const list of byProject.values()) {
    for (const a of list) {
      if (changed && changed.id !== a.id) continue;
      for (const b of list) {
        if (changed ? a === b : a.id >= b.id) continue;
        if (same(a.current, b.current) || same(b.current, a.current)) continue;
        if (
          !(a.old && same(b.current, a.old)) &&
          !(b.old && same(a.current, b.old)) &&
          !(a.explicit && b.explicit)
        )
          continue;
        insert.run(randomUUID(), new Date().toISOString(), ...[a.id, b.id].sort());
      }
    }
  }
}
