// Handoff authorization lives beside the database, so restoring an old database cannot
// reinstate a revoked credential or grant. Only the connection planner changes bindings.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { KeplerError } from "../errors.js";
import { macSystemPath } from "../references/canonical.js";

/** Reject URLs, network shares, traversal, Windows device names and alternate streams
 * before doing any file system lookup. The approved canonical path must also be local. */
export function isLocalGrantPath(path: string): boolean {
  if (
    !isAbsolute(path) ||
    /^[\\/]{2}/.test(path) ||
    path.includes("\0") ||
    path.split(/[\\/]/).includes("..")
  )
    return false;
  return (
    process.platform !== "win32" ||
    (/^[a-z]:[\\/]/i.test(path) &&
      !path.slice(2).includes(":") &&
      !/(?:^|[\\/])(?:nul|aux|con|prn|com\d|lpt\d)(?:\.|$)/i.test(path))
  );
}

const project = z.string().trim().min(1).max(256);
const grant = z.strictObject({
  project: project.nullable(),
  path: z.string().refine(isLocalGrantPath),
  folder: z.boolean(),
});
const connection = z.strictObject({
  manual: z.literal(true).optional(),
  id: z.uuid(),
  name: z.string().min(1),
  all: z.boolean(),
  projects: z.array(project),
  general: z.boolean(),
  grants: z.array(grant),
});
const policy = z.strictObject({
  github: z.boolean().optional(),
  hours: z.int().min(1).max(8760),
  connections: z.array(connection),
  restricted: z.boolean(),
});
type Connection = Policy["connections"][number];
export type Grant = Connection["grants"][number];

function below(folder: string, file: string) {
  const diff = relative(folder, file);
  return !!diff && diff !== ".." && !diff.startsWith(`..${sep}`) && !isAbsolute(diff);
}

/** Whether a grant of this connection covers the path for that project (null: General). */
export function pathGranted(grants: Grant[], projectId: string | null, path: string): boolean {
  const candidate = macSystemPath(path);
  return grants.some((g) => {
    if (g.project !== projectId) return false;
    const approved = macSystemPath(g.path);
    return g.folder ? below(approved, candidate) : relative(approved, candidate) === "";
  });
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const snapshot = policy.extend({ revision: hash });
export type Policy = z.infer<typeof snapshot>;
const stored = policy
  .extend({
    connections: z.array(connection.extend({ endpoint: hash, digest: hash })),
  })
  .refine(
    ({ connections, restricted }) =>
      (restricted || connections.every((c) => c.all)) &&
      new Set(connections.map((c) => c.id)).size === connections.length &&
      new Set(connections.map((c) => c.endpoint)).size === connections.length &&
      new Set(connections.map((c) => c.digest)).size === connections.length,
  );
type Stored = z.infer<typeof stored>;

const pathOf = (dataDir: string) => join(dataDir, "handoff-access.json");

function read(dataDir: string, onPending?: (file: string) => void): Stored {
  const path = pathOf(dataDir);
  try {
    const parsed = stored.parse(JSON.parse(readFileSync(path, "utf8")));
    if (parsed.restricted) return parsed;
    if (!lockedDown(path)) return parsed;
    // A failed first restriction may leave the old file beside a fully written
    // replacement. Only desktop settings can load the pending selection for retry.
    if (onPending) {
      const digest = hash.parse(readFileSync(`${path}.restricted`, "utf8"));
      const file = `${path}.${digest}`;
      const text = readFileSync(file, "utf8");
      const pending = stored.parse(JSON.parse(text));
      if (sha(text) === digest && pending.restricted) {
        onPending(file);
        return pending;
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" && !lockedDown(path)) {
      return { hours: 24, connections: [], restricted: false };
    }
  }
  // Never expose a parse error containing a grant path or credential material.
  throw new KeplerError(
    "denied",
    "Memento can't read Handoff permissions. Access is blocked until the settings are repaired.",
  );
}

// Once restrictions have been used, a missing policy must not look like a new install.
function lockedDown(path: string): boolean {
  try {
    statSync(`${path}.restricted`);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

// Serialize short read-modify-write operations across the desktop host and CLI.
// MCP readers see the old file or the new one, never a partial write.
function update(dataDir: string, edit: (current: Stored) => void, desktop = false): Policy {
  const path = pathOf(dataDir);
  const lock = `${path}.lock`;
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(lock);
  let temp: string | undefined;
  try {
    let retry: string | undefined;
    const state = read(
      dataDir,
      desktop
        ? (file) => {
            retry = file;
          }
        : undefined,
    );
    edit(state);
    const text = JSON.stringify(state);
    temp = `${path}.${randomUUID()}`;
    writeFileSync(temp, text, { flag: "wx", mode: 0o600, flush: true });
    if (state.restricted && !lockedDown(path)) {
      const digest = sha(text);
      const pending = `${path}.${digest}`;
      renameSync(temp, pending);
      temp = pending;
      writeFileSync(`${path}.restricted`, digest, { flag: "wx", mode: 0o600, flush: true });
      // Keep the pending file available for desktop retry if replacement fails.
      temp = undefined;
      try {
        renameSync(pending, path);
      } catch {
        throw new KeplerError(
          "in_use",
          "Handoff access is paused. Reopen permissions and save again to finish applying the restriction.",
        );
      }
    } else {
      renameSync(temp, path);
      if (retry) {
        try {
          unlinkSync(retry);
        } catch {
          /* A successful replacement takes precedence over the pending file. */
        }
      }
    }
    return visible(state);
  } finally {
    try {
      if (temp) unlinkSync(temp);
    } catch {
      /* renamed or never written */
    }
    rmdirSync(lock);
  }
}

function visible(state: Stored): Policy {
  const { connections, ...rest } = state;
  return {
    ...rest,
    revision: sha(JSON.stringify(state)),
    connections: connections.map(({ digest: _, endpoint: _endpoint, ...c }) => c),
  };
}

export function getPolicy(dataDir: string): Policy {
  return visible(read(dataDir, () => {}));
}

function approve(g: Grant, old: Grant[]): Grant {
  // An existing grant can be kept or removed even when the target is offline.
  if (old.some((x) => x.project === g.project && x.path === g.path && x.folder === g.folder))
    return g;
  try {
    const path = realpathSync.native(g.path);
    if (!isLocalGrantPath(path)) throw new Error();
    const target = statSync(path);
    if (g.folder ? target.isDirectory() : target.isFile()) return { ...g, path };
  } catch {
    /* Do not include paths or OS errors in the response. */
  }
  throw new KeplerError("invalid", "Select an available local file or folder.");
}

/** Desktop only. Credentials, names and the legacy-access switch are never assigned from input. */
export function savePolicy(dataDir: string, input: unknown): Policy {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success)
    throw new KeplerError("invalid", "Check the Handoff permissions and inactivity period.");
  const { hours, connections } = parsed.data;
  return update(
    dataDir,
    (state) => {
      const byId = new Map(connections.map((c) => [c.id, c]));
      const stale = new KeplerError(
        "config_changed",
        "Handoff permissions changed. Reload them and try again.",
      );
      if (
        parsed.data.revision !== sha(JSON.stringify(state)) ||
        byId.size !== connections.length ||
        connections.length !== state.connections.length
      )
        throw stale;
      state.hours = hours;
      if (parsed.data.github !== undefined) state.github = parsed.data.github;
      for (const c of state.connections) {
        const next = byId.get(c.id);
        if (!next || next.name !== c.name) throw stale;
        c.all = next.all;
        c.projects = [...new Set(next.projects)];
        c.general = next.all || next.general;
        c.grants = next.grants.map((g) => approve(g, c.grants));
        if (!c.all) state.restricted = true;
      }
    },
    true,
  );
}

function defaults(id: string, name: string): Connection {
  return { id, name, all: true, projects: [], general: true, grants: [] };
}

/** Call on each MCP operation. Neither the claimed client name nor tool arguments are identity. */
export function accessFor(dataDir: string, env: Record<string, string | undefined>): Connection {
  const state = read(dataDir);
  const key = env.KEPLER_HANDOFF_KEY;
  if (key === undefined && !state.restricted) return defaults("legacy", "Unbound connection");
  if (key) {
    const digest = sha(key);
    const match = state.connections.findIndex((c) => c.digest === digest);
    if (match >= 0) return visible(state).connections[match] as Connection;
  }
  throw new KeplerError("denied", "Reconnect this client in Memento to use Handoffs.");
}

/** Config previews, command output and logs may include a whole JSON or TOML entry. */
export function redactHandoffKeys(text: string): string {
  return text
    .replace(/kh1_[a-f0-9]+/gi, "[redacted]")
    .replace(/(KEPLER_HANDOFF_KEY["']?\s*[:=]\s*["'])([^"'\r\n]*)/gi, "$1[redacted]");
}

export interface BindingChange {
  dataDir: string;
  endpoint: string;
  name: string;
  expected: string | undefined;
  digest: string | null;
  needsReconnect: boolean;
}

// Resolve the actual directory even when the client has not created its
// configuration yet. Reading through a directory junction must hit the same policy.
function canonicalDirectory(path: string): string {
  const missing: string[] = [];
  let dir = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(dir), ...missing.reverse());
    } catch (e) {
      const parent = dirname(dir);
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || parent === dir) throw e;
      missing.push(basename(dir));
      dir = parent;
    }
  }
}

/** Planning is read-only. A damaged or missing key rotates in place, retaining the user's policy. */
export function planBinding(
  dataDir: string,
  client: string,
  config: string,
  name: string,
  action: "connect" | "disconnect",
  existing: unknown,
) {
  const path =
    client === "claude-code"
      ? canonicalDirectory(config)
      : join(canonicalDirectory(dirname(config)), basename(config));
  const endpoint = sha(
    JSON.stringify([client, process.platform === "win32" ? path.toLowerCase() : path]),
  );
  const state = read(dataDir);
  const current = state.connections.find((c) => c.endpoint === endpoint);
  const expected = current?.digest;
  if (action === "connect" && typeof existing === "string" && sha(existing) === expected) {
    return { key: existing };
  }
  if (action === "disconnect" && !current) return {};
  const key = action === "connect" ? `kh1_${randomBytes(32).toString("hex")}` : undefined;
  const change: BindingChange = {
    dataDir,
    endpoint,
    name,
    expected,
    digest: key ? sha(key) : null,
    needsReconnect: !current && (state.restricted || existing !== undefined),
  };
  return { key, change };
}

export function commitBinding(
  { dataDir, endpoint, name, expected, digest, needsReconnect }: BindingChange,
  silentRepair = false,
): void {
  update(dataDir, (state) => {
    const current = state.connections.find((c) => c.endpoint === endpoint);
    if (
      current?.digest !== expected ||
      (silentRepair && !current && (state.restricted || needsReconnect))
    )
      throw new KeplerError("config_changed", "This connection changed. Try again.");
    if (!digest) state.connections = state.connections.filter((c) => c.endpoint !== endpoint);
    else if (current) current.digest = digest;
    else state.connections.push({ ...defaults(randomUUID(), name), endpoint, digest });
  });
}

// Desktop-only registration for an MCP client without a Kepler configuration writer.
// The plaintext launch key leaves this call once, never via a policy read.
const manualInput = z.union([
  z.strictObject({ name: z.string().trim().min(1).max(80) }),
  z.strictObject({ revoke: z.uuid() }),
]);
export type ManualInput = z.input<typeof manualInput>;
export function manualConnection(dataDir: string, raw: ManualInput): { key?: string; id: string } {
  const input = manualInput.parse(raw);
  if ("revoke" in input) {
    update(dataDir, (s) => {
      const index = s.connections.findIndex((c) => c.manual && c.id === input.revoke);
      if (index < 0) throw new KeplerError("not_found", "Manual connection unavailable.");
      s.connections.splice(index, 1);
    });
    return { id: input.revoke };
  }
  const key = `kh1_${randomBytes(32).toString("hex")}`;
  const id = randomUUID();
  update(dataDir, (s) => {
    s.connections.push({
      ...defaults(id, input.name),
      manual: true,
      endpoint: sha(id),
      digest: sha(key),
    });
  });
  return { key, id };
}
