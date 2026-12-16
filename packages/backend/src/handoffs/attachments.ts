import { createHash, randomUUID } from "node:crypto";
import {
  type BigIntStats,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { z } from "zod";
import { assertWritable, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { isLocalGrantPath, pathGranted } from "./access.js";
import { actor, type Context, check, get, invalid, missing, record } from "./core.js";
import { edit, type Receipt, target } from "./schema.js";

const uuid = z.uuid();
const range = z.int().nonnegative();
const chunkSize = 1024 * 1024;
const locator = z.string().trim().min(1).max(4096);
export const attachmentSchemas = {
  attachment_add: edit.extend({
    kind: z.enum(["managed", "local", "url"]),
    filename: z.string().trim().min(1).max(255).optional(),
    mime: z.string().max(150).optional(),
    path: locator.optional(),
    url: z.httpUrl().max(4096).optional(),
    data: z.base64().max(1400000).optional(),
    upload_id: uuid.optional(),
    offset: range.optional(),
    final: z.boolean().optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  attachment_get: target.extend({
    attachment_id: uuid,
    revision: z.int().positive().optional(),
    offset: range.optional(),
    length: z.int().positive().max(chunkSize).optional(),
  }),
  attachment_remove: edit.extend({ attachment_id: uuid }),
};
export type FileInputs = {
  [K in keyof typeof attachmentSchemas]: z.input<(typeof attachmentSchemas)[K]>;
};
export type FileInfo = {
  id: string;
  kind: "managed" | "local" | "url";
  filename: string;
  mime: string;
  size: number | null;
  sha256: string | null;
  created_at: string;
  state: "available" | "missing" | "purged" | "approval" | "changed" | "external";
  url?: string;
  data?: string;
  offset?: number;
};
type Stored = Omit<FileInfo, "state"> & { locator: string };
type Upload = FileInputs["attachment_add"];
type Write = Upload | FileInputs["attachment_remove"];
export type UploadResult =
  | (Receipt & { attachment_id: string })
  | { upload_id: string; offset: number };

export function storage(dir: string) {
  const root = join(dir, "attachments");
  if (!existsSync(root)) mkdirSync(root, { recursive: true, mode: 0o700 });
  if (lstatSync(root).isSymbolicLink() || !statSync(root).isDirectory()) missing();
  return root;
}
function localPath(path: string) {
  if (!isLocalGrantPath(path)) invalid("Choose a local absolute path without traversal.");
  return resolve(path);
}
function allowed(c: Context, scope: string | null, path: string) {
  return pathGranted(c.grants, scope, path);
}
// macOS exposes temporary files through /var and /tmp. Accept only the
// exact system mapping, never a further redirect within an approved path.
function canonicalFile(path: string) {
  const actual = realpathSync.native(path);
  return (
    relative(path, actual) === "" ||
    (process.platform === "darwin" && /^\/(var|tmp)\//.test(path) && actual === `/private${path}`)
  );
}
async function openRegular(path: string): Promise<FileHandle> {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !canonicalFile(path)) missing();
  const file = await open(path, "r");
  try {
    const now = await file.stat({ bigint: true });
    const live = lstatSync(path, { bigint: true });
    if (
      !now.isFile() ||
      now.ino !== live.ino ||
      now.dev !== live.dev ||
      now.nlink !== 1n ||
      !canonicalFile(path)
    )
      missing();
    return file;
  } catch (e) {
    await file.close();
    throw e;
  }
}
function editable(c: Context, i: Write) {
  const d = check(c, i);
  if (d.status !== "draft" && d.status !== "in_progress")
    invalid("Attach to a draft or claim this handoff first.");
  return d;
}
async function hashFile(file: FileHandle) {
  const hash = createHash("sha256");
  for await (const bytes of file.createReadStream({ autoClose: false, start: 0 }))
    hash.update(bytes);
  return hash.digest("hex");
}
function writeLink(initial: Context, i: Upload, a: Stored) {
  const c = initial.refresh?.() ?? initial;
  return writeTx(c.store, () => {
    const d = editable(c, i);
    if (d.attachment_ids.length >= 500) invalid("Too many attachments.");
    c.store.db
      .prepare(
        "insert into attachment(id,kind,filename,mime,size,sha256,created_at,locator) values(@id,@kind,@filename,@mime,@size,@sha256,@created_at,@locator)",
      )
      .run(a);
    c.store.db
      .prepare("insert into handoff_attachment(handoff_id,attachment_id,added) values(?,?,?)")
      .run(i.id, a.id, d.revision + 1);
    d.attachment_ids.push(a.id);
    return { ...record(c, d, actor(c, i), "attached", i.claim_token), attachment_id: a.id };
  });
}
export async function addFile(c: Context, raw: Upload): Promise<UploadResult> {
  const i = attachmentSchemas.attachment_add.parse(raw);
  const d = editable(c, i);
  assertWritable(c.store);
  const id = randomUUID(),
    filename = i.filename ?? (i.path ? basename(i.path) : "Attachment");
  if (!filename || filename === "." || filename === ".." || /[\\/\0]/.test(filename))
    invalid("Supply a filename without a directory.");
  const a: Stored = {
    id,
    filename,
    kind: i.kind,
    created_at: new Date().toISOString(),
    mime: i.mime || "application/octet-stream",
    size: null,
    sha256: null,
    locator: "",
  };
  if (i.kind === "url") {
    if (!i.url) invalid("Supply an http or https URL.");
    a.locator = i.url;
    return writeLink(c, i, a);
  }
  if (i.kind === "local") {
    if (!i.path) invalid("Supply a local reference path.");
    a.locator = localPath(i.path);
    if (allowed(c, d.project_id, a.locator)) {
      const file = await openRegular(a.locator).catch(() => undefined);
      if (file)
        try {
          a.size = (await file.stat()).size;
        } finally {
          await file.close();
        }
    }
    return writeLink(c, i, a);
  }
  if (i.data === undefined || !i.filename) invalid("Supply a filename and base64 data.");
  const bytes = Buffer.from(i.data, "base64");
  if (bytes.length > chunkSize) invalid("Use chunks of at most 1 MiB.");
  const dir = storage(c.store.dataDir),
    upload = i.upload_id ?? randomUUID();
  // Bind the partial file to this claim, connection and version. An offset mismatch never appends.
  const key = createHash("sha256")
    .update(JSON.stringify([upload, d.id, d.revision, c.connection, i.claim_token, filename]))
    .digest("hex");
  const temp = join(dir, `${key}.part`),
    dest = join(dir, id);
  const lock = `${temp}.lock`;
  try {
    mkdirSync(lock);
  } catch {
    throw new KeplerError("conflict", "Upload is already in progress.");
  }
  try {
    if (
      i.upload_id &&
      (!existsSync(temp) || !lstatSync(temp).isFile() || statSync(temp).nlink !== 1)
    )
      missing();
    const file = await open(temp, i.upload_id ? "r+" : "wx+", 0o600);
    try {
      const { size } = await file.stat();
      if (size !== (i.offset ?? 0)) invalid("Unexpected upload offset.");
      if (bytes.length) {
        const result = await file.write(bytes, 0, bytes.length, size);
        if (result.bytesWritten !== bytes.length) invalid("Incomplete upload. Restart the upload.");
      }
      if (i.final === false) return { upload_id: upload, offset: size + bytes.length };
      await file.sync();
      a.size = size + bytes.length;
      a.sha256 = await hashFile(file);
      if (i.sha256 && i.sha256 !== a.sha256) invalid("Attachment checksum mismatch.");
    } finally {
      await file.close();
    }
    assertWritable(c.store);
    renameSync(temp, dest);
    a.locator = id;
    try {
      return writeLink(c, i, a);
    } catch (e) {
      rmSync(dest, { force: true });
      throw e;
    }
  } catch (e) {
    if (!i.upload_id) rmSync(temp, { force: true });
    if (e instanceof KeplerError) throw e;
    throw new KeplerError("failed", "Could not store the attachment. Check available disk space.");
  } finally {
    rmdirSync(lock);
  }
}
// A large preview reads many ranges. Reuse a verified digest only for the same file version.
const verified = new Map<string, string>();
function fingerprint(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}
async function readRange(file: FileHandle, row: Stored, offset: number, length?: number) {
  const stat = await file.stat({ bigint: true });
  const size = Number(stat.size);
  const changed = row.size !== null && size !== row.size;
  const info: Pick<FileInfo, "state" | "size" | "data" | "offset"> = {
    state: changed ? "changed" : "available",
    size,
  };
  if (!length) return info;
  const version = fingerprint(stat);
  if (row.kind === "managed") {
    if (changed) return info;
    if (verified.get(version) !== row.sha256) {
      const digest = await hashFile(file);
      if (digest !== row.sha256) return { ...info, state: "changed" as const };
      if (verified.size >= 128) verified.clear();
      verified.set(version, digest);
    }
  }
  const buf = Buffer.alloc(length);
  const { bytesRead } = await file.read(buf, 0, length, offset);
  if (row.kind === "managed" && fingerprint(await file.stat({ bigint: true })) !== version)
    return { ...info, state: "changed" as const };
  return { ...info, data: buf.subarray(0, bytesRead).toString("base64"), offset };
}
export async function readFilePart(
  c: Context,
  raw: FileInputs["attachment_get"],
): Promise<FileInfo> {
  const i = attachmentSchemas.attachment_get.parse(raw),
    d = get(c, i, i.revision);
  if (!d.attachment_ids.includes(i.attachment_id)) missing();
  const row = c.store.db
    .prepare(
      "select a.* from attachment a join handoff_attachment l on a.id=l.attachment_id where a.id=? and l.handoff_id=?",
    )
    .get(i.attachment_id, d.id) as Stored | undefined;
  if (!row) missing();
  const { locator, ...meta } = row;
  if (row.kind === "url") return { ...meta, state: "external", url: locator };
  let path: string;
  if (row.kind === "managed") {
    const root = storage(c.store.dataDir);
    if (existsSync(join(root, `${row.id}.purged`))) return { ...meta, state: "purged" };
    path = join(root, i.attachment_id);
  } else {
    path = localPath(locator);
    if (!allowed(c, d.project_id, path))
      return { ...meta, state: "approval", size: null, sha256: null };
  }
  const file = await openRegular(path).catch(() => undefined);
  const info = file
    ? await readRange(file, row, i.offset ?? 0, i.length).finally(() => file.close())
    : { state: "missing" as const };
  // Even a metadata lookup can outlive a revocation, detach or purge.
  const current = c.refresh?.() ?? c;
  if (!current.allows(d.project_id) || !get(current, i, i.revision).attachment_ids.includes(row.id))
    missing();
  if (row.kind === "managed" ? existsSync(`${path}.purged`) : !allowed(current, d.project_id, path))
    missing();
  return { ...meta, ...info };
}
export function removeFile(c: Context, raw: FileInputs["attachment_remove"]) {
  const i = attachmentSchemas.attachment_remove.parse(raw);
  return writeTx(c.store, () => {
    const d = editable(c, i);
    if (!d.attachment_ids.includes(i.attachment_id)) missing();
    d.attachment_ids = d.attachment_ids.filter((id) => id !== i.attachment_id);
    c.store.db
      .prepare("update handoff_attachment set removed=? where handoff_id=? and attachment_id=?")
      .run(d.revision + 1, i.id, i.attachment_id);
    return record(c, d, actor(c, i), "detached", i.claim_token);
  });
}
