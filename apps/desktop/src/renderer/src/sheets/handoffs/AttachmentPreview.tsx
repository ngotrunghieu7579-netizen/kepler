import type { HandoffResults } from "@kepler/backend/protocol";
import type { createLowlight } from "lowlight";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Component, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import controls from "../../components/controls.module.css";
import { ClearIcon, Icon } from "../../components/icons";
import { imageSize, signature } from "../../components/image-header";
import { leaveBehind } from "../../shell/leaveBehind";
import { Markdown } from "../docs/Markdown";
import styles from "./AttachmentPreview.module.css";
import { request } from "./api";

type FileInfo = HandoffResults["attachment_get"];
type Props = { file: FileInfo; handoffId: string; revision?: number };
const MiB = 1024 * 1024;
const textLimit = 64 * 1024;
const pixels = 16_000_000;
const timeout = 15_000;
const unavailable = "This file is no longer available. Check access and try again.";
const damaged = "The file is damaged or its contents don’t match the file type.";
const tooSlow = "The preview took too long to load.";
const mediaError = "This recording is damaged or its codec isn’t supported on this device.";

class PreviewError extends Error {}

const formats = new Map([
  ["png", "image/png"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["pdf", "application/pdf"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["m4a", "audio/mp4"],
  ["mp3", "audio/mpeg"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["wav", "audio/wav"],
  ["flac", "audio/flac"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
]);
const languages = new Map([
  ["js", "javascript"],
  ["jsx", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["py", "python"],
  ["go", "go"],
  ["rs", "rust"],
  ["java", "java"],
  ["kt", "kotlin"],
  ["swift", "swift"],
  ["rb", "ruby"],
  ["php", "php"],
  ["cs", "csharp"],
  ["c", "c"],
  ["h", "c"],
  ["cpp", "cpp"],
  ["hpp", "cpp"],
  ["css", "css"],
  ["html", "xml"],
  ["xml", "xml"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["sql", "sql"],
  ["json", "json"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "ini"],
  ["ini", "ini"],
  ["diff", "diff"],
  ["patch", "diff"],
]);
const textTypes = new Set([
  "txt",
  "text",
  "log",
  "csv",
  "tsv",
  "jsonl",
  "ndjson",
  "env",
  "conf",
  "cfg",
  "ps1",
  "bat",
  "lua",
  "dart",
  "vue",
  "svelte",
  "gradle",
  "scala",
  "r",
  "mdx",
  "properties",
  "gitignore",
  "dockerfile",
  "makefile",
  "readme",
  "license",
]);

function format(file: FileInfo) {
  const ext = file.filename.toLowerCase().split(".").at(-1) ?? "";
  const mime = file.mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (languages.has(ext) || textTypes.has(ext)) return "text/plain";
  if (formats.has(ext)) return formats.get(ext);
  if ([...formats.values()].includes(mime)) return mime;
  if (
    mime.startsWith("text/") ||
    ["application/json", "application/javascript", "application/xml"].includes(mime)
  )
    return "text/plain";
  return undefined;
}
export function canPreview(file: FileInfo) {
  return file.kind !== "url" && file.state === "available" && !!format(file);
}

// Inspect dimensions before Chromium allocates a decoded surface. No SVG or HTML image sources.
function dimensions(bytes: Uint8Array, type: string): [number, number] {
  const size = imageSize(bytes, type);
  if (!size) throw new PreviewError(damaged);
  return size;
}
function matchesMedia(bytes: Uint8Array, type: string) {
  switch (type) {
    case "video/mp4":
    case "video/quicktime":
    case "audio/mp4":
      return signature(bytes, 4, "ftyp");
    case "video/webm":
      return signature(bytes, 0, "\x1a\x45\xdf\xa3");
    case "audio/mpeg":
      return signature(bytes, 0, "ID3") || (bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224);
    case "audio/wav":
      return signature(bytes, 0, "RIFF") && signature(bytes, 8, "WAVE");
    case "audio/flac":
      return signature(bytes, 0, "fLaC");
    case "audio/ogg":
      return signature(bytes, 0, "OggS");
    default:
      return false;
  }
}

type Token = ReturnType<ReturnType<typeof createLowlight>["highlight"]>["children"][number];
// Render only text and spans. Neither the filename nor file contents become DOM attributes.
function tokens(nodes: Token[], parent = ""): ReactNode {
  let start = 0;
  return nodes.map((node) => {
    const key = `${parent}-${start++}`;
    if (node.type === "text") return node.value;
    if (node.type !== "element" || node.tagName !== "span") return null;
    const names = node.properties.className;
    return (
      <span key={key} className={Array.isArray(names) ? names.join(" ") : undefined}>
        {tokens(node.children, key)}
      </span>
    );
  });
}

async function textPreview(file: FileInfo, type: string, bytes: Uint8Array, signal: AbortSignal) {
  const clipped = bytes.length !== file.size;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: clipped });
  if (text.includes("\0")) throw new PreviewError(damaged);
  const language = languages.get(file.filename.toLowerCase().split(".").at(-1) ?? "");
  let body: ReactNode = text;
  // Bound grammar work separately from the plain-text preview. Never guess a language.
  const snippet = text.slice(0, 16384);
  if (language && !snippet.split("\n").some((line) => line.length > 1024)) {
    try {
      const { createLowlight, common } = await import("lowlight");
      signal.throwIfAborted();
      body = (
        <>
          {tokens(createLowlight(common).highlight(language, snippet).children)}
          {text.slice(snippet.length)}
        </>
      );
    } catch {
      signal.throwIfAborted();
    }
  }
  return (
    <>
      {type === "text/markdown" ? (
        <Markdown content={text} resolve={() => null} onOpen={() => {}} />
      ) : (
        <pre className={styles.text}>
          <code>{body}</code>
        </pre>
      )}
      {clipped && <p className={styles.notice}>Preview truncated. Showing the first 64 KiB.</p>}
    </>
  );
}

async function pdfPreview(
  bytes: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
  fail: (reason: string) => void,
) {
  if (!signature(bytes, 0, "%PDF-")) throw new PreviewError(damaged);
  const pdf = await import("pdfjs-dist");
  signal.throwIfAborted();
  // Supply the packaged module directly. Never allow PDF.js to create a blob worker or
  // fall back to parsing on the UI thread. Only rasterize page content, without a viewer.
  const port = new Worker(workerUrl, { type: "module" });
  port.onerror = () => fail("The PDF reader couldn’t start.");
  const worker = pdf.PDFWorker.create({ port });
  let task: PDFDocumentLoadingTask | undefined;
  signal.addEventListener(
    "abort",
    async () => {
      // PDF.js waits for the worker's reply before releasing fonts and filters.
      // Keep the port alive for that handshake, but bound a stalled shutdown.
      let timer: number | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, 2000);
      });
      try {
        await Promise.race([task?.destroy(), deadline]);
      } catch {
        // A worker that has already failed still needs to be disconnected.
      } finally {
        window.clearTimeout(timer);
        worker.destroy();
        port.terminate();
      }
    },
    { once: true },
  );
  task = pdf.getDocument({
    data: bytes,
    worker,
    enableXfa: false,
    useWorkerFetch: false,
    useWasm: false,
    disableWorkerRendering: true,
    disableRange: true,
    disableAutoFetch: true,
    disableStream: true,
    stopAtErrors: true,
    maxImageSize: pixels,
    canvasMaxAreaInBytes: pixels * 4,
  });
  const doc = await task.promise;
  return <Pdf doc={doc} annotationMode={pdf.AnnotationMode.DISABLE} fail={fail} />;
}

function Pdf({
  doc,
  annotationMode,
  fail,
}: {
  doc: PDFDocumentProxy;
  annotationMode: number;
  fail: (reason: string) => void;
}) {
  const [number, setNumber] = useState(1);
  const [ready, setReady] = useState(false);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let closed = false,
      page: PDFPageProxy | undefined,
      render: RenderTask | undefined;
    const timer = setTimeout(() => fail(tooSlow), timeout);
    async function draw(canvas: HTMLCanvasElement) {
      page = await doc.getPage(number);
      if (closed) {
        page.cleanup();
        return;
      }
      const { width, height } = page.getViewport({ scale: 1 });
      if (!(width > 0 && height > 0 && Math.max(width, height) <= 20000))
        throw new PreviewError(damaged);
      const viewport = page.getViewport({ scale: Math.min(2, 2048 / Math.max(width, height)) });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      render = page.render({ canvas, viewport, annotationMode });
      await render.promise;
      if (!closed) setReady(true);
    }
    void draw(canvas)
      .catch(() => {
        if (!closed) fail("This PDF page is too large or damaged.");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      closed = true;
      clearTimeout(timer);
      render?.cancel();
      page?.cleanup();
      canvas.width = canvas.height = 0;
    };
  }, [doc, number, annotationMode, fail]);
  function move(delta: number) {
    setReady(false);
    setNumber(number + delta);
  }
  return (
    <>
      <div className={styles.pages}>
        <button
          type="button"
          className={controls.secondary}
          disabled={!ready || number === 1}
          onClick={() => move(-1)}
        >
          Previous
        </button>
        <output>
          {number} of {doc.numPages}
        </output>
        <button
          type="button"
          className={controls.secondary}
          disabled={!ready || number === doc.numPages}
          onClick={() => move(1)}
        >
          Next
        </button>
      </div>
      {!ready && <p className={styles.notice}>Rendering page…</p>}
      <canvas role="img" aria-label={`PDF page ${number}`} hidden={!ready} ref={ref} />
    </>
  );
}

async function readPreviewBytes(
  { file, handoffId, revision }: Props,
  signal: AbortSignal,
  count: number,
) {
  const size = file.size;
  const bytes = new Uint8Array(count);
  for (let offset = 0; offset < bytes.length; offset += MiB) {
    const length = Math.min(bytes.length - offset, MiB);
    const part = await request("attachment_get", {
      id: handoffId,
      attachment_id: file.id,
      revision,
      offset,
      length,
    }).catch(() => {
      throw new PreviewError(unavailable);
    });
    signal.throwIfAborted();
    if (
      part.id !== file.id ||
      part.state !== "available" ||
      part.size !== size ||
      part.offset !== offset ||
      !part.data
    )
      throw new PreviewError(unavailable);
    const binary = atob(part.data);
    if (binary.length !== length) throw new PreviewError(damaged);
    for (let i = 0; i < length; i++) bytes[offset + i] = binary.charCodeAt(i);
  }

  return bytes;
}

// A small, static first frame, even for animated PNGs. The full preview stays opt-in.
export function Thumbnail({
  file,
  handoffId,
  fallback,
}: {
  file: FileInfo;
  handoffId: string;
  fallback: ReactNode;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const type = format(file);
    if (
      file.kind !== "managed" ||
      file.state !== "available" ||
      !file.size ||
      file.size > 2 * MiB ||
      (type !== "image/png" && type !== "image/jpeg")
    )
      return;
    async function draw(size: number, mime: string) {
      const bytes = await readPreviewBytes({ file, handoffId }, signal, size);
      const [w, h] = dimensions(bytes, mime);
      if (!w || !h || w * h > 8_500_000 || Math.max(w, h) > 4096) return;
      const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
      try {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (signal.aborted || !canvas || !ctx) return;
        const ratio = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        const width = bitmap.width * ratio,
          height = bitmap.height * ratio;
        ctx.drawImage(
          bitmap,
          (canvas.width - width) / 2,
          (canvas.height - height) / 2,
          width,
          height,
        );
        setReady(true);
      } finally {
        bitmap.close();
      }
    }
    void draw(file.size, type).catch(() => {
      /* Keep the file icon on decode or read failure. */
    });
    return () => controller.abort();
  }, [file, handoffId]);
  return (
    <>
      {!ready && fallback}
      <canvas
        role="img"
        aria-label={`Thumbnail of ${file.filename}`}
        ref={ref}
        width={156}
        height={100}
        hidden={!ready}
        className={styles.thumbnail}
      />
    </>
  );
}

async function preview(
  { file, handoffId, revision }: Props,
  signal: AbortSignal,
  fail: (reason: string) => void,
) {
  const type = format(file);
  const size = file.size;
  if (file.state !== "available" || size === null || file.kind === "url")
    throw new PreviewError(unavailable);
  if (!type) throw new PreviewError("This file type has no preview.");
  if (!size) throw new PreviewError("This file is empty.");
  const text = type.startsWith("text/");
  const image = type.startsWith("image/");
  const limit = image ? 8 : type === "application/pdf" ? 16 : 32;
  if (!text && size > limit * MiB)
    throw new PreviewError(`This file exceeds the ${limit} MiB preview limit.`);
  const bytes = await readPreviewBytes(
    { file, handoffId, revision },
    signal,
    text ? Math.min(size, textLimit) : size,
  );
  if (text) return textPreview(file, type, bytes, signal);
  if (type === "application/pdf") return pdfPreview(bytes, signal, fail);
  if (image) {
    const [width, height] = dimensions(bytes, type);
    if (!width || !height) throw new PreviewError(damaged);
    if (width * height > pixels || Math.max(width, height) > 8192)
      throw new PreviewError(
        "Image previews are limited to 16 megapixels and 8,192 pixels per side.",
      );
  } else if (!matchesMedia(bytes, type)) throw new PreviewError(damaged);
  // Small recordings only. Chromium serves seeks from this view's private blob. Revocation
  // drops the URL and unmounts playback. No path or external URL is handed to Chromium.
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const timer = setTimeout(() => fail(tooSlow), timeout);
  const loaded = () => clearTimeout(timer);
  signal.addEventListener(
    "abort",
    () => {
      loaded();
      URL.revokeObjectURL(url);
    },
    { once: true },
  );
  if (image)
    return <img src={url} alt={file.filename} onLoad={loaded} onError={() => fail(damaged)} />;
  const Media = type.startsWith("audio/") ? "audio" : "video";
  return (
    <Media
      src={url}
      controls
      preload="metadata"
      controlsList="nodownload noremoteplayback"
      disableRemotePlayback
      aria-label={file.filename}
      disablePictureInPicture
      onLoadedMetadata={(event) => {
        loaded();
        const media = event.currentTarget;
        signal.addEventListener(
          "abort",
          () => {
            media.pause();
            media.removeAttribute("src");
            media.load();
          },
          { once: true },
        );
      }}
      onError={() => fail(mediaError)}
    />
  );
}

class PreviewBoundary extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p className={styles.notice}>{damaged}</p> : this.props.children;
  }
}

function Contents({ file, handoffId, revision }: Props) {
  const [content, setContent] = useState<ReactNode>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (reason: string) => {
      if (signal.aborted) return;
      controller.abort();
      setContent(<p className={styles.notice}>{reason}</p>);
    };
    const timer = setTimeout(() => fail(tooSlow), timeout);
    void preview({ file, handoffId, revision }, signal, fail)
      .then((node) => {
        if (!signal.aborted) setContent(node);
      })
      .catch((error) => fail(error instanceof PreviewError ? error.message : damaged))
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [file, handoffId, revision]);
  return (
    <div className={styles.preview}>
      {content ?? <p className={styles.notice}>Loading preview…</p>}
    </div>
  );
}

export function AttachmentPreview(props: Props) {
  const { file, handoffId, revision } = props;
  const key = JSON.stringify([
    file.sha256,
    handoffId,
    revision,
    file.id,
    file.size,
    file.state,
    file.mime,
    file.filename,
    file.kind,
  ]);
  return (
    <PreviewBoundary key={key}>
      <Contents {...props} />
    </PreviewBoundary>
  );
}

export function AttachmentViewer({
  close,
  size,
  ...props
}: Props & { close: () => void; size?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [actual, zoom] = useState(false);
  const type = format(props.file);
  const image = type?.startsWith("image/");
  const wide = image || type?.startsWith("video/") || type === "application/pdf";
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    // Native light dismissal also traps focus and restores it to the file row.
    el.setAttribute("closedby", "any");
    el.showModal();
    return () => {
      leaveBehind(el);
      el.close();
    };
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className={styles.viewer}
      data-solid=""
      data-wide={!!wide}
      data-actual={actual}
      aria-modal="true"
      aria-label={props.file.filename}
      onCancel={(event) => {
        // Clear React state before focus returns. Waiting for the queued close
        // event can swallow an immediate Enter on the restored trigger.
        event.preventDefault();
        close();
      }}
    >
      <header className={styles.toolbar}>
        <strong title={props.file.filename}>{props.file.filename}</strong>
        {size && <small>{size}</small>}
        {image && (
          <button
            type="button"
            className={controls.icon}
            aria-label={actual ? "Fit to window" : "Actual size"}
            title={actual ? "Fit to window" : "Actual size"}
            onClick={() => zoom(!actual)}
          >
            <Icon>
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6M7 10h6" />
              {!actual && <path d="M10 7v6" />}
            </Icon>
          </button>
        )}
        <button
          type="button"
          className={controls.icon}
          aria-label="Close preview"
          title="Close preview (Esc)"
          onClick={close}
        >
          <ClearIcon />
        </button>
      </header>
      <AttachmentPreview {...props} />
    </dialog>,
    document.body,
  );
}
