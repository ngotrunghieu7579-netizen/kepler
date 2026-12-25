import type { HandoffResults } from "@kepler/backend/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AttachmentPreview,
  canPreview,
  Thumbnail,
} from "../src/renderer/src/sheets/handoffs/AttachmentPreview";

type Info = HandoffResults["attachment_get"];
const mocks = vi.hoisted(() => ({ read: vi.fn(), getDocument: vi.fn(), destroy: vi.fn() }));
vi.mock("../src/renderer/src/sheets/handoffs/api", () => ({ request: mocks.read }));
vi.mock("pdfjs-dist", () => ({
  getDocument: mocks.getDocument,
  PDFWorker: { create: () => ({ destroy: mocks.destroy }) },
  AnnotationMode: { DISABLE: 0 },
}));
const MiB = 1024 * 1024;
function fixture(filename: string, content: string | Buffer, mime = "application/octet-stream") {
  const bytes = Buffer.from(content);
  const file: Info = {
    id: filename,
    filename,
    kind: "managed",
    state: "available",
    size: bytes.length,
    mime,
    sha256: null,
    created_at: "",
  };
  mocks.read.mockImplementation(async (_action, { offset, length }) => ({
    ...file,
    offset,
    data: bytes.subarray(offset, offset + length).toString("base64"),
  }));
  return file;
}
function blobs() {
  const create = vi.fn(() => "blob:one");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
  return { create, revoke };
}
function view(file: Info) {
  return <AttachmentPreview file={file} handoffId="handoff" revision={4} />;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("local attachment previews", () => {
  it("renders Markdown without navigation, embedded pictures or raw HTML", async () => {
    const file = fixture(
      "steps.MD",
      "# Steps\n\n[Open](docs.md) ![secret](https://example.test/image) <iframe src='https://example.test' />",
    );
    const { container } = render(view(file));
    await screen.findByRole("heading", { name: "Steps" });
    expect(container.querySelector("iframe,img,a,button,object")).toBeNull();
    expect(container.textContent).toContain("Open");
    expect(mocks.read).toHaveBeenCalledWith("attachment_get", {
      id: "handoff",
      attachment_id: file.id,
      revision: 4,
      offset: 0,
      length: file.size,
    });
  });
  it("highlights an allowlisted language without turning code into DOM", async () => {
    const input = 'const x = "<img src=bad>";';
    const { container } = render(view(fixture("source.ts", input)));
    await waitFor(() =>
      expect(container.querySelector(".hljs-keyword")?.textContent).toBe("const"),
    );
    expect(container.querySelector("code")?.textContent).toBe(input);
    expect(container.querySelector("img")).toBeNull();
  });
  it("clips a log on a split UTF-8 character, escaping tags", async () => {
    const log = `${"<script>unsafe</script>".padEnd(65535, "a")}🙂hidden`;
    const { container } = render(view(fixture("run.log", log)));
    await screen.findByText(/Preview truncated/);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(log.slice(0, 65535));
    expect(mocks.read.mock.calls[0]?.[1].length).toBe(65536);
  });
  it("offers plain text fallback for an unknown text language", async () => {
    const file = fixture("new.unknown", "<x>", "text/x-custom");
    expect(canPreview(file)).toBe(true);
    render(view(file));
    await screen.findByText("<x>");
  });
  it.each(["fake.pdf", "fake.mp4", "fake.jpg", "fake.png", "fake.wav", "fake.txt"])(
    "rejects mismatched bytes in %s",
    async (name) => {
      const { create } = blobs();
      render(view(fixture(name, "\0wrong format")));
      await screen.findByText(/damaged/);
      expect(create).not.toHaveBeenCalled();
      expect(mocks.getDocument).not.toHaveBeenCalled();
    },
  );
  it("blocks oversized images before decoding", async () => {
    const { create } = blobs();
    const bytes = Buffer.from("89504e470d0a1a0a0000000d494844520000200000002000", "hex");
    render(view(fixture("large.png", bytes)));
    await screen.findByText(/16 megapixels/);
    expect(create).not.toHaveBeenCalled();
  });
  it("drops the local image immediately when permission is lost", async () => {
    const { revoke } = blobs();
    const file = fixture(
      "sample.gif",
      Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
    );
    const { rerender } = render(view(file));
    expect((await screen.findByRole("img")).getAttribute("src")).toBe("blob:one");
    rerender(view({ ...file, state: "approval", size: null }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(revoke).toHaveBeenCalledWith("blob:one");
    expect(mocks.read).toHaveBeenCalledTimes(1);
    await screen.findByText(/no longer available/);
  });
  it("does not read unsupported, inaccessible, external or oversized attachments", async () => {
    const file = fixture("other.zip", "x");
    const { rerender } = render(view(file));
    await screen.findByText(/no preview/);
    expect(canPreview(file)).toBe(false);
    rerender(view({ ...file, filename: "big.mov", size: 33 * MiB }));
    await screen.findByText(/32 MiB/);
    for (const state of ["purged", "missing", "approval", "changed", "external"] as const) {
      rerender(view({ ...file, filename: "file.txt", state }));
      await screen.findByText(/no longer available/);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("stops after an in-flight read if the user closes the preview", async () => {
    const file = fixture("test.wav", Buffer.alloc(2 * MiB));
    let finish!: (file: Info) => void;
    mocks.read.mockReturnValueOnce(
      new Promise<Info>((resolve) => {
        finish = resolve;
      }),
    );
    const { unmount } = render(view(file));
    unmount();
    await act(async () =>
      finish({ ...file, offset: 0, data: Buffer.alloc(MiB).toString("base64") }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });
  it("checks access again for subsequent chunks and rejects a revoked read", async () => {
    const file = fixture("test.wav", Buffer.alloc(2 * MiB + 1));
    mocks.read
      .mockResolvedValueOnce({ ...file, offset: 0, data: Buffer.alloc(MiB).toString("base64") })
      .mockResolvedValueOnce({ ...file, state: "approval" });
    render(view(file));
    await screen.findByText(/no longer available/);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.read.mock.calls[1]?.[1]).toMatchObject({ offset: MiB, length: MiB, revision: 4 });
  });
  it.each([
    ["a.wav", "RIFF....WAVE", "audio"],
    ["v.webm", Buffer.from("1a45dfa3", "hex"), "video"],
  ] as const)(
    "requires manual playback and reports codec failure for %s",
    async (name, head, tag) => {
      const { revoke } = blobs();
      render(view(fixture(name, head)));
      const media = await screen.findByLabelText(name);
      expect(media.localName).toBe(tag);
      expect(media.hasAttribute("autoplay")).toBe(false);
      expect(media.hasAttribute("controls")).toBe(true);
      fireEvent.error(media);
      await screen.findByText(/codec/);
      expect(revoke).toHaveBeenCalledWith("blob:one");
    },
  );
  it("abandons stalled reads and suppresses internal details", async () => {
    vi.useFakeTimers();
    const file = fixture("stalled.txt", "private");
    mocks.read.mockReturnValueOnce(new Promise(() => {}));
    render(view(file));
    await act(async () => vi.advanceTimersByTimeAsync(16000));
    expect(screen.getByText(/too long/)).toBeTruthy();
  });
  it("renders only the requested PDF page, without active annotations, and releases it", async () => {
    const terminate = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        terminate = terminate;
      },
    );
    const release = vi.fn();
    const raster = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
    const getPage = vi.fn(async () => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: 4000 * scale,
        height: 2000 * scale,
      }),
      render: raster,
      cleanup: release,
    }));
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const destroy = vi.fn(() => pending);
    mocks.getDocument.mockReturnValue({
      promise: Promise.resolve({ getPage, numPages: 2 }),
      destroy,
    });
    const { unmount } = render(view(fixture("book.pdf", "%PDF-1.4")));
    const canvas = await screen.findByRole("img", { name: "PDF page 1" });
    expect(canvas.getAttribute("width")).toBe("2048");
    expect(mocks.getDocument.mock.calls[0]?.[0]).toMatchObject({
      useWasm: false,
      useWorkerFetch: false,
      enableXfa: false,
    });
    expect(getPage).toHaveBeenCalledTimes(1);
    expect(raster).toHaveBeenCalledWith(expect.objectContaining({ annotationMode: 0 }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("img", { name: "PDF page 2" });
    expect(getPage).toHaveBeenLastCalledWith(2);
    expect(release).toHaveBeenCalledTimes(1);
    unmount();
    expect(destroy).toHaveBeenCalled();
    expect(mocks.destroy).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(mocks.destroy).toHaveBeenCalled();
    expect(terminate).toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(2);
  });
  it("terminates a stalled PDF worker after the shutdown grace period", async () => {
    const terminate = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        terminate = terminate;
      },
    );
    const destroy = vi.fn(() => new Promise<void>(() => {}));
    mocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy });
    const { unmount } = render(view(fixture("stalled.pdf", "%PDF-1.4")));
    await waitFor(() => expect(mocks.getDocument).toHaveBeenCalled());
    vi.useFakeTimers();
    unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(mocks.destroy).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});

it("only reads small, available managed PNG and JPEG files for thumbnails", async () => {
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  const f = fixture(
    "small.png",
    Buffer.from("89504e470d0a1a0a0000000d494844520000200000002000", "hex"),
  );
  const thumb = (file: Info) => (
    <Thumbnail file={file} handoffId="review" fallback={<span>File icon</span>} />
  );
  const { rerender } = render(thumb({ ...f, kind: "local" }));
  for (const other of [
    { kind: "url" },
    { size: 2 * MiB + 1 },
    { state: "changed" },
    { filename: "code.ts" },
    { filename: "unsafe.svg" },
    { state: "purged" },
  ] as const)
    rerender(thumb({ ...f, ...other }));
  expect(mocks.read).not.toHaveBeenCalled();
  await act(async () => {
    rerender(thumb(f));
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
  expect(screen.getByText("File icon")).toBeTruthy();
});

it("decodes a Retina window screenshot for a thumbnail but skips oversized images", async () => {
  const decode = vi.fn().mockRejectedValue(new Error("header only"));
  vi.stubGlobal("createImageBitmap", decode);
  const bytes = Buffer.alloc(MiB);
  bytes.write("89504e470d0a1a0a0000000d49484452", "hex");
  const screenshot = (width: number, height: number) => {
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return <Thumbnail file={fixture("window.png", bytes)} handoffId="review" fallback={null} />;
  };
  const { rerender } = render(screenshot(2360, 1520));
  await waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
  await act(async () => {
    rerender(screenshot(4000, 3000));
  });
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledTimes(1);
});
