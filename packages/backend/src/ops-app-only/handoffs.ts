import { z } from "zod";
import type { Store } from "../db/open.js";
import {
  getPolicy,
  type ManualInput,
  manualConnection,
  type Policy,
  savePolicy,
} from "../handoffs/access.js";
import {
  addFile,
  type FileInfo,
  type FileInputs,
  readFilePart,
  removeFile,
  type UploadResult,
} from "../handoffs/attachments.js";
import {
  type Context,
  change,
  create,
  deleteArchived,
  get,
  history,
  invalid,
  list,
  ownsClaim,
} from "../handoffs/core.js";
import { recheck } from "../handoffs/recheck.js";
import {
  type Detail,
  type EventRow,
  edit,
  type Inputs,
  type Page,
  type Receipt,
  type Recheck,
  type Summary,
} from "../handoffs/schema.js";
import { githubPulls, type Pull, type PullStatus, pullStatus } from "./handoff-pulls.js";
import { purge, type Retained, retained } from "./handoff-storage.js";

export type HandoffInputs = Inputs &
  FileInputs & {
    get: Inputs["get"] & { claim_token?: string };
    pullStatus: Pick<Pull, "repo" | "number">;
    force: Inputs["release"];
    delete: Inputs["archive"];
    retained: Record<string, never>;
    purge: { id: string };
    policy: Record<string, never>;
    manual: ManualInput;
    savePolicy: Policy;
  };
export type HandoffResults = {
  list: Page<Summary & { pulls: Pull[]; attention?: "question" | "blocked" | "failed" }> & {
    counts: { project_id: string | null; status: Summary["status"]; count: number }[];
  };
  pullStatus: PullStatus;
  get: Detail & { ownsClaim: boolean; pulls: Pull[]; recheck?: Recheck };
  history: Page<EventRow> & { snapshot?: Detail };
  attachment_get: FileInfo;
  attachment_add: UploadResult;
  manual: ReturnType<typeof manualConnection>;
  policy: Policy;
  savePolicy: Policy;
  retained: Retained[];
  purge: { id: string };
  delete: { id: string };
} & Record<
  | "create"
  | "claim"
  | "update"
  | "release"
  | "complete"
  | "archive"
  | "attachment_remove"
  | "force",
  Receipt
>;
export type HandoffRequest = {
  [K in keyof HandoffInputs]: { action: K; input: HandoffInputs[K] };
}[keyof HandoffInputs];
function desktopContext(store: Store): Context {
  const policy = getPolicy(store.dataDir);
  return {
    store,
    refresh: () => desktopContext(store),
    hours: policy.hours,
    client: "Memento",
    connection: "desktop",
    desktop: true,
    allows: () => true,
    grants: policy.connections.flatMap((co) =>
      co.grants.filter(
        (g) => co.all || (g.project === null ? co.general : co.projects.includes(g.project)),
      ),
    ),
  };
}
export function handoff(
  store: Store,
  r: HandoffRequest,
): HandoffResults[keyof HandoffResults] | Promise<FileInfo | UploadResult | PullStatus> {
  const c = desktopContext(store);
  switch (r.action) {
    case "policy":
      return getPolicy(store.dataDir);
    case "manual":
      return manualConnection(store.dataDir, r.input);
    case "savePolicy":
      return savePolicy(store.dataDir, r.input);
    case "pullStatus":
      return pullStatus(store, r.input);
    case "list": {
      const page = list(c, r.input);
      // Read just the references for this page, pinned to the returned revisions.
      // MCP summaries and stored history remain unchanged.
      const query = store.db
        .prepare(
          "select json_extract(snapshot,'$.repository','$.pull_requests','$.questions','$.blockers','$.tests') from handoff_revision where handoff_id=? and revision=?",
        )
        .pluck();
      const filter = r.input.query?.trim().toLowerCase() ?? "";
      const counts = store.db
        .prepare(
          "select project_id,status,count(*) count from handoff where (?='' or instr(search_text,?)>0) group by project_id,status",
        )
        .all(filter, filter) as HandoffResults["list"]["counts"];
      return {
        ...page,
        counts,
        items: page.items.map((row) => {
          const json = query.get(row.id, row.revision);
          const [repository, pull_requests, questions, blockers, tests] =
            typeof json === "string" ? JSON.parse(json) : [];
          const attention = questions?.length
            ? "question"
            : blockers?.length
              ? "blocked"
              : tests?.some((t: { result: string }) => t.result === "failed")
                ? "failed"
                : undefined;
          return {
            ...row,
            ...(attention ? { attention: attention as "question" | "blocked" | "failed" } : {}),
            pulls: githubPulls({ repository, pull_requests }).slice(0, 3),
          };
        }),
      };
    }
    case "get": {
      const d = get(c, r.input);
      const stale = recheck(c, d);
      return {
        ...d,
        ...(stale ? { recheck: stale } : {}),
        pulls: githubPulls(d),
        ownsClaim: ownsClaim(c, d, r.input.claim_token),
      };
    }
    case "create":
      return create(c, r.input);
    case "history":
      return history(c, r.input);
    case "force":
      return change(c, "release", r.input, true);
    case "delete":
      return deleteArchived(c, edit.parse(r.input));
    case "attachment_add":
      return addFile(c, r.input);
    case "attachment_get":
      return readFilePart(c, r.input);
    case "attachment_remove":
      return removeFile(c, r.input);
    case "retained":
      return retained(store);
    case "purge":
      return purge(store, z.uuid().parse(r.input.id));
    case "claim":
    case "update":
    case "archive":
    case "release":
    case "complete":
      return change(c, r.action, r.input);
    default:
      return invalid("Unknown handoff action.");
  }
}
