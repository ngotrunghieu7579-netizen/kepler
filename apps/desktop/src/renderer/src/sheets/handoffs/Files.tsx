import type { HandoffDetail, HandoffInputs, HandoffResults } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import {
  ClearIcon,
  ExportIcon,
  FolderIcon,
  Icon,
  LinkIcon,
  PlusIcon,
} from "../../components/icons";
import { AttachmentViewer, canPreview, Thumbnail } from "./AttachmentPreview";
import { claims, date, message, request, useHandoffs } from "./api";
import files from "./Files.module.css";
import s from "./Handoffs.module.css";
import { Clip } from "./Marks";

type FileInfo = HandoffResults["attachment_get"];
function bytes(n: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)));
  return `${(n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[i]}`;
}
function FileMark({ file }: { file: FileInfo }) {
  if (file.kind === "url")
    return (
      <span className={`${files.fileMark} ${s.neutral}`}>
        <LinkIcon />
      </span>
    );
  const ext = file.filename.split(".").pop()?.toLowerCase() ?? "";
  const type = file.mime?.split("/")[0];
  const code = /^(ts|tsx|py|html|css|js|jsx|go|rs|json|sh|java|sql|xml|c|cpp)$/.test(ext);
  const media = type === "video" || type === "audio" || /^(mp4|webm|mov|mkv|mp3|wav)$/.test(ext);
  const image = type === "image" || /^(png|jpe?g|webp|gif|svg)$/.test(ext);
  const pdf = ext === "pdf";
  const tone = pdf
    ? s.red
    : code
      ? s.purple
      : media || image
        ? s.green
        : ext === "log"
          ? s.quiet
          : s.neutral;
  return (
    <span className={`${files.fileMark} ${tone}`}>
      <Icon size={28}>
        <path
          fill="currentColor"
          fillOpacity=".13"
          d="M4 4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"
        />
        <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        {code ? (
          <path d="m10 12-3 3 3 3m4-6 3 3-3 3" />
        ) : media ? (
          <path d="M10 11v7l6-3.5Z" fill="currentColor" />
        ) : image ? (
          <>
            <circle cx="9" cy="12" r="1.2" />
            <path d="m6 19 4-3 2 1 3-4 4 5" />
          </>
        ) : ext === "log" ? (
          <path d="m7 12 3 3-3 3m5 0h5" />
        ) : pdf ? (
          <path d="M7 18c7-3 6-9 4-8s2 7 6 6q-5-2-10 2" />
        ) : (
          <path d="M8 12h8m-8 3h8m-8 3h5" />
        )}
      </Icon>
    </span>
  );
}
const storageName = { managed: "Local copy", local: "Linked file", url: "Web link" };

type Props = { d: HandoffDetail; editable: boolean; historical?: boolean };
function Evidence({
  d,
  editable,
  historical,
  id,
  detach,
  thumbnail,
  compact,
}: { compact?: boolean; thumbnail: boolean; id: string; detach?: () => void } & Props) {
  const label = useId();
  const [open, setOpen] = useState(false);
  const revision = historical ? d.revision : undefined;
  const q = useHandoffs("attachment_get", { id: d.id, attachment_id: id, revision });
  const f = q.data;
  const previewable = !q.error && !!f && canPreview(f);
  useEffect(() => {
    if (!previewable) setOpen(false);
  }, [previewable]);
  if (q.error) return <p role="alert">{compact ? "Attachment unavailable" : message(q.error)}</p>;
  if (!f) return <p>Checking attachment…</p>;
  const info = (
    <>
      {thumbnail ? (
        <Thumbnail
          key={JSON.stringify([f.state, f.kind, f.sha256, f.size, f.filename, f.mime])}
          file={f}
          handoffId={d.id}
          fallback={<FileMark file={f} />}
        />
      ) : (
        <FileMark file={f} />
      )}
      <span className={files.fileName}>
        <strong id={label} title={f.filename}>
          {f.filename}
        </strong>
        <small title={`${f.mime} / ${date(f.created_at)}`}>
          {storageName[f.kind]}
          {typeof f.size === "number" && <span>{bytes(f.size)}</span>}
          <span>
            {Number.isFinite(Date.parse(f.created_at)) &&
              new Date(f.created_at).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
          </span>
        </small>
      </span>
    </>
  );
  return (
    <div className={files.evidence}>
      <div className={files.fileRow}>
        {previewable ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-describedby={compact ? undefined : label}
            title={`Preview ${f.filename}`}
            aria-label={compact ? `Preview ${f.filename}` : "Preview"}
            className={files.openFile}
            onClick={() => setOpen(true)}
          >
            {info}
            <span className={files.eye}>
              <Icon>
                <path d="M2 12Q12-3 22 12 12 27 2 12Z" />
                <circle cx="12" cy="12" r="3" />
              </Icon>
              <span>Preview</span>
            </span>
          </button>
        ) : (
          info
        )}
        {editable && detach && (
          <button
            className={controls.icon}
            type="button"
            title="Detach"
            aria-label={`Detach ${f.filename}`}
            onClick={detach}
          >
            <ClearIcon />
          </button>
        )}
      </div>
      {f.state === "external" ? (
        !compact && <p>{f.url}</p>
      ) : f.state === "approval" ? (
        <p>Needs approval in Handoff permissions.</p>
      ) : f.state !== "available" ? (
        <p>
          File {f.state}.{" "}
          {f.state !== "purged" && (
            <button className={controls.button} type="button" onClick={() => q.refetch()}>
              Check again
            </button>
          )}
        </p>
      ) : !previewable ? (
        <small>Preview unavailable for this format.</small>
      ) : (
        open && (
          <AttachmentViewer
            file={f}
            handoffId={d.id}
            revision={revision}
            close={() => setOpen(false)}
            size={f.size === null ? undefined : bytes(f.size)}
          />
        )
      )}
    </div>
  );
}
const overviewLimit = 3;
export function OverviewFiles({ d, viewAll }: { d: HandoffDetail; viewAll: () => void }) {
  const section = useRef<HTMLElement>(null);
  const [visible, show] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (visible || !section.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) show(true);
    });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <section ref={section} className={files.compact} aria-label="Supporting evidence">
      <div className={files.filesHead}>
        <h3>
          <Clip />
          Attachments <small>{d.attachment_ids.length}</small>
        </h3>
        <button
          type="button"
          className={controls.button}
          onFocus={() => show(true)}
          onClick={viewAll}
        >
          {d.attachment_ids.length > overviewLimit
            ? `View all ${d.attachment_ids.length} attachments`
            : "View attachments"}
        </button>
      </div>
      {visible &&
        d.attachment_ids
          .slice(0, overviewLimit)
          .map((id) => <Evidence key={id} id={id} thumbnail compact d={d} editable={false} />)}
    </section>
  );
}
function base64(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => fail(Error("The selected file could not be read."));
    reader.readAsDataURL(file);
  });
}
export function Files(props: Props) {
  const { d, editable } = props;
  const [confirm, setConfirm] = useState<{ id: string; revision: number }>(),
    [error, setError] = useState(""),
    [progress, setProgress] = useState("");
  const [reference, toggleReference] = useState(false);
  const [dragging, drag] = useState(false);
  const [kind, setKind] = useState<"url" | "local">("url"),
    [source, setSource] = useState("");
  const client = useQueryClient();
  const current = { id: d.id, expected_version: d.revision, claim_token: claims.get(d.id) };
  async function run(task: () => Promise<unknown>) {
    setProgress("Saving…");
    setError("");
    try {
      await task();
      await client.invalidateQueries({ queryKey: ["handoffs"] });
    } catch (e) {
      setError(message(e));
    } finally {
      setProgress("");
      setConfirm(undefined);
    }
  }
  async function upload(file: File) {
    const step = 1024 * 1024;
    let state: Partial<HandoffInputs["attachment_add"]> = {};
    for (let offset = 0; offset === 0 || offset < file.size; offset += step) {
      const data = await base64(file.slice(offset, offset + step));
      setProgress(
        `Saving ${Math.min(file.size, offset + step).toLocaleString()} of ${file.size.toLocaleString()} bytes…`,
      );
      const result = await request("attachment_add", {
        ...current,
        ...state,
        kind: "managed",
        filename: file.name,
        mime: file.type,
        data,
        final: offset + step >= file.size,
      });
      if ("upload_id" in result) state = result;
    }
  }
  return (
    <>
      <div className={files.filesHead}>
        <h3>
          <Clip />
          Files and links
        </h3>
        {editable && (
          <button
            type="button"
            className={controls.secondary}
            onClick={() => toggleReference(!reference)}
            aria-expanded={reference}
          >
            {reference ? <ClearIcon /> : <LinkIcon />}
            {reference ? "Cancel" : "Link a file or URL"}
          </button>
        )}
      </div>
      {editable &&
        (!reference ? (
          <label
            className={files.drop}
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              if (!progress) drag(true);
            }}
            onDragLeave={() => drag(false)}
            onDrop={(e) => {
              e.preventDefault();
              drag(false);
              if (progress) return;
              const files = e.dataTransfer.files;
              if (files.length !== 1) {
                setError("Drop one file at a time.");
                return;
              }
              const file = files[0];
              if (file) void run(() => upload(file));
            }}
          >
            <ExportIcon />
            <span>
              <strong>Choose a file</strong> or drop it here
              <small>Anyone with access to this handoff can read the local copy.</small>
            </span>
            <input
              aria-label="Upload attachment"
              type="file"
              disabled={!!progress}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run(() => upload(file));
              }}
            />
          </label>
        ) : (
          <div className={`${files.reference} ${s.reveal}`}>
            <div className={s.filters}>
              <select
                value={kind}
                aria-label="Reference type"
                onChange={(e) => {
                  setKind(e.target.value === "local" ? "local" : "url");
                  setSource("");
                }}
              >
                <option value="url">External link</option>
                <option value="local">Local file</option>
              </select>
            </div>
            <label className={s.field}>
              {kind === "local" ? "File path" : "Web address"}
              <input value={source} onChange={(e) => setSource(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={!!progress || !source.trim()}
              className={controls.secondary}
              onClick={() =>
                void run(async () => {
                  await request("attachment_add", {
                    ...current,
                    kind,
                    ...(kind === "local"
                      ? { path: source }
                      : { url: source, filename: new URL(source).hostname }),
                  });
                  setSource("");
                  toggleReference(false);
                })
              }
            >
              {kind === "local" ? <FolderIcon /> : <PlusIcon />}Add reference
            </button>
            <p className={s.sub}>
              {kind === "local"
                ? "The file stays in place. Each connection needs approval to read it."
                : "Memento stores the address without visiting it."}
            </p>
          </div>
        ))}
      {progress && <p role="status">{progress}</p>}
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}

      {d.attachment_ids?.length
        ? d.attachment_ids.map((id, index) => (
            <Evidence
              key={id}
              id={id}
              thumbnail={!props.historical && index < 4}
              {...props}
              detach={() => setConfirm({ id, revision: d.revision })}
            />
          ))
        : !editable && (
            <div className={s.blank}>
              <Clip />
              No attachments
            </div>
          )}
      {confirm && (
        <ConfirmDialog
          title="Detach this attachment?"
          destructive
          confirmLabel="Detach"
          busy={!!progress}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() =>
            void run(() =>
              request("attachment_remove", {
                ...current,
                expected_version: confirm.revision,
                attachment_id: confirm.id,
              }),
            )
          }
        >
          Earlier revisions keep this evidence. The original file stays untouched.
        </ConfirmDialog>
      )}
    </>
  );
}
