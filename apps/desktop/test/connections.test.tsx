import type { LinkView, Memory, MemoryDetail, MemoryTrace } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return host.handlers[method]?.(params) ?? null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import {
  createQueryClient,
  queryKeysFor,
  useRefreshReferences,
} from "../src/renderer/src/data/queries";
import { Connections } from "../src/renderer/src/panel/Connections";
import {
  formatSize,
  INLINE_LIMIT,
  ReferencePreview,
  typeInWords,
} from "../src/renderer/src/panel/ReferencePreview";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

type Reference = NonNullable<MemoryTrace["references"]>[number];

const T0 = "2026-12-01T10:00:00.000Z";
const MiB = 1024 * 1024;
/** A 1x1 transparent PNG, the one the e2e seed stores. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const IMAGE_ID = "6f9a1c2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";

const memory: Memory = {
  id: "dep",
  title: "Logout clears the cookie",
  body: "Logout deletes the session cookie",
  kind: "note",
  scope: "general",
  projectId: null,
  source: "claude-code",
  sessionId: null,
  pinned: false,
  archived: false,
  createdAt: T0,
  updatedAt: T0,
};

function ref(over: Partial<Reference> & Pick<Reference, "id" | "type" | "title">): Reference {
  return {
    kind: "related",
    recorded: "",
    now: null,
    addedInVersion: 1,
    addedAt: T0,
    addedBy: "claude-code",
    ...over,
  };
}

/** The dependent memory of the e2e seed: every kind of reference, with the back end's wording. */
const LINKS: LinkView[] = [
  { direction: "out", kind: "depends_on", id: "base", type: "memory", title: "Auth uses sessions" },
  { direction: "in", kind: "related", id: "other", type: "memory", title: "Cookie policy" },
  { direction: "out", kind: "related", id: "doc1", type: "document", title: "Auth design" },
  { direction: "out", kind: "related", id: "s1", type: "session", title: "Planning auth" },
  { direction: "out", kind: "related", id: "url1", type: "attachment", title: "x" },
  { direction: "out", kind: "related", id: "pr1", type: "attachment", title: "x" },
  { direction: "out", kind: "related", id: "c1", type: "attachment", title: "x" },
  { direction: "out", kind: "supports", id: IMAGE_ID, type: "attachment", title: "x" },
];
const REFERENCES: Reference[] = [
  ref({
    id: "base",
    type: "memory",
    kind: "depends_on",
    title: "Auth uses sessions",
    recorded: "Version 2, when recorded",
    now: { state: "changed", text: "Now version 3" },
    dependencyChanged: true,
  }),
  ref({
    id: "doc1",
    type: "document",
    title: "Auth design",
    recorded: "Version 4, when recorded",
    now: { state: "current", text: "Now the same" },
  }),
  ref({
    id: "s1",
    type: "session",
    title: "Planning auth",
    recorded: "Session",
    now: { state: "missing", text: "Now deleted" },
  }),
  ref({
    id: "url1",
    type: "url",
    title: "example.com/auth-notes",
    recorded: "https://example.com/auth-notes",
  }),
  ref({
    id: "pr1",
    type: "pr",
    title: "PR #36",
    recorded: "PR #36, state not yet checked",
    now: { state: "unavailable", text: "Not checked yet" },
  }),
  ref({
    id: "c1",
    type: "commit",
    title: "Commit abc1234",
    recorded: "Commit abc1234, when recorded",
    now: { state: "unavailable", text: "No checkout to check" },
  }),
  ref({
    id: IMAGE_ID,
    type: "file",
    kind: "supports",
    title: "bug.png",
    recorded: "bug.png, 68 bytes, when recorded",
    now: { state: "current", text: "Stored in Memento" },
  }),
];

/** Serves a stored file in parts, as memoryAttachmentPart does. */
function stored(bytes: Buffer, mime: string) {
  return (p: Record<string, unknown>) => {
    const offset = (p.offset as number | undefined) ?? 0;
    const length = (p.length as number | undefined) ?? MiB;
    return {
      mime,
      size: bytes.length,
      offset,
      data: bytes.subarray(offset, offset + length).toString("base64"),
    };
  };
}

function blobs() {
  const create = vi.fn(() => "blob:preview");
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

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
  host.calls = [];
  host.handlers = {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(children: React.ReactNode) {
  return (
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), selectedMemoryId: memory.id }}>
        {children}
      </AppStateProvider>
    </QueryClientProvider>
  );
}

const detail = (links = LINKS): MemoryDetail => ({ memory, project: null, session: null, links });
const calls = (method: string) => host.calls.filter((c) => c.method === method);

describe("Connections", () => {
  beforeEach(() => {
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      references: REFERENCES,
    });
    host.handlers.memoryAttachmentPart = stored(PNG, "image/png");
  });

  it("groups memories first, then one group per type in order, each a list named after it", async () => {
    blobs();
    render(wrap(<Connections detail={detail()} />));
    expect(screen.getByRole("heading", { name: "Connections", level: 3 })).toBeTruthy();
    await screen.findByRole("list", { name: "Web links" });
    expect(screen.getAllByRole("list").map((l) => l.getAttribute("aria-labelledby"))).toHaveLength(
      7,
    );
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
      "Memories",
      "Documents",
      "Sessions",
      "Pull requests",
      "Commits",
      "Files",
      "Web links",
    ]);
  });

  it("a memory it cites shows the version when recorded, then the hollow ring and the version now", async () => {
    render(wrap(<Connections detail={detail()} />));
    const memories = screen.getByRole("list", { name: "Memories" });
    const base = within(memories)
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("Auth uses sessions")) as HTMLElement;
    await within(base).findByText("Now version 3");
    expect(base.textContent).toContain("Depends on");
    const recorded = within(base).getByText("Version 2, when recorded");
    const now = within(base).getByText("Now version 3");
    // Recorded first, now second.
    expect(recorded.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(now.getAttribute("data-state")).toBe("changed");
    expect(now.querySelector("[aria-hidden='true']")).not.toBeNull();
    // A link in is another memory's citation: no state here. Its controls stay.
    const other = within(memories)
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("Cookie policy")) as HTMLElement;
    expect(other.textContent).not.toContain("when recorded");
    expect(
      within(other).getByRole("button", { name: "Remove link to “Cookie policy”" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add link" })).toBeTruthy();
  });

  it("shows the files it relies on with their state, and can stop watching one", async () => {
    const path = "C:\\shop\\prices.ts";
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      files: [
        {
          path,
          title: "prices.ts",
          state: "changed",
          text: "Changed since this memory was checked",
          changed: true,
        },
        { path: "C:\\x.md", title: "x.md", state: "unavailable", text: "Couldn't be read" },
      ],
    });
    host.handlers.unlinkMemories = () => ({ removed: 1 });
    render(wrap(<Connections detail={detail([])} />));
    const list = await screen.findByRole("list", { name: "Relies on these files" });
    expect(screen.queryByText("No connections yet.")).toBeNull();
    const state = within(list).getByText("Changed since this memory was checked");
    expect(state.querySelector("[aria-hidden='true']")).not.toBeNull();
    const unread = within(list).getByText("Couldn't be read");
    expect(unread.querySelector("[aria-hidden='true']")).toBeNull();
    await userEvent.click(within(list).getByRole("button", { name: "Stop watching “prices.ts”" }));
    expect(calls("unlinkMemories")[0]?.params).toEqual({
      from: memory.id,
      to: path,
      kind: "depends_on",
    });
  });

  it("a dependency that only has a newer revision keeps its words and loses the ring", async () => {
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      // The same row as the seed, but the back end did not flag the dependency as evolved.
      references: REFERENCES.map((r) => {
        if (r.id !== "base") return r;
        const { dependencyChanged: _, ...plain } = r;
        return plain;
      }),
    });
    render(wrap(<Connections detail={detail()} />));
    const now = await screen.findByText("Now version 3");
    expect(now.getAttribute("data-state")).toBe("changed");
    expect(now.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("another kind keeps its rule: a changed document still wears the ring", async () => {
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      references: REFERENCES.map((r) =>
        r.id === "doc1" ? { ...r, now: { state: "changed" as const, text: "Now version 5" } } : r,
      ),
    });
    render(wrap(<Connections detail={detail()} />));
    const now = await screen.findByText("Now version 5");
    expect(now.querySelector("[aria-hidden='true']")).not.toBeNull();
  });

  it("missing gets the ring, unavailable is quieter with no ring, current is plain", async () => {
    render(wrap(<Connections detail={detail()} />));
    const gone = await screen.findByText("Now deleted");
    expect(gone.getAttribute("data-state")).toBe("missing");
    expect(gone.querySelector("[aria-hidden='true']")).not.toBeNull();
    const commits = screen.getByRole("list", { name: "Commits" });
    expect(commits.textContent).toContain("Commit abc1234, when recorded");
    const unchecked = within(commits).getByText("No checkout to check");
    expect(unchecked.getAttribute("data-state")).toBe("unavailable");
    expect(unchecked.querySelector("[aria-hidden='true']")).toBeNull();
    const same = within(screen.getByRole("list", { name: "Documents" })).getByText("Now the same");
    expect(same.getAttribute("data-state")).toBe("current");
    expect(same.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("a PR never checked says so once", async () => {
    render(wrap(<Connections detail={detail()} />));
    const pulls = await screen.findByRole("list", { name: "Pull requests" });
    expect(pulls.textContent).toContain("PR #36, state not yet checked");
    expect(pulls.textContent).not.toContain("Not checked yet");
  });

  it("a PR recorded with a state keeps its unknown now", async () => {
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      references: [
        ref({
          id: "pr1",
          type: "pr",
          title: "PR #36",
          recorded: "PR #36, open, head abc1234, when recorded",
          now: { state: "unavailable", text: "Not checked yet" },
        }),
      ],
    });
    render(wrap(<Connections detail={detail([LINKS[5] as LinkView])} />));
    const recorded = await screen.findByRole("list", { name: "Pull requests" });
    expect(within(recorded).getByText("Not checked yet").getAttribute("data-state")).toBe(
      "unavailable",
    );
  });

  it("a web link opens in the browser only after a question that shows the whole address", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const user = userEvent.setup();
    const long = "https://example.com/auth-notes?token=abc#section";
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      references: [
        ref({ id: "url1", type: "url", title: "example.com/auth-notes", recorded: long }),
      ],
    });
    render(wrap(<Connections detail={detail([LINKS[4] as LinkView])} />));
    const web = await within(await screen.findByRole("list", { name: "Web links" })).findByRole(
      "link",
      { name: "example.com/auth-notes" },
    );
    expect(web.getAttribute("href")).toBe(long);
    expect(web.getAttribute("rel")).toBe("noreferrer");

    await user.click(web);
    const ask = screen.getByRole("alertdialog", {
      name: "Open example.com/auth-notes in your browser?",
    });
    expect(ask.textContent).toContain(long);
    // It starts on the safe answer.
    expect(document.activeElement).toBe(within(ask).getByRole("button", { name: "Cancel" }));
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(open).not.toHaveBeenCalled();

    // A right click is the menu's, not the question's; a middle click asks.
    fireEvent(web, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent(web, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(web);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledWith(long, "_blank", "noreferrer");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    open.mockRestore();
  });

  it("a web link's address is never fetched", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(wrap(<Connections detail={detail()} />));
    await within(await screen.findByRole("list", { name: "Web links" })).findByRole("link", {
      name: /example\.com/,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.querySelector("img[src*='example.com'], iframe")).toBeNull();
    expect(host.calls.map((c) => c.method)).not.toContain("refreshReferences");
    fetchSpy.mockRestore();
  });

  it("an address that isn't https is text, not a link", async () => {
    host.handlers.memoryTrace = () => ({
      id: memory.id,
      title: memory.title,
      version: 1,
      atVersion: null,
      references: [
        ref({ id: "url1", type: "url", title: "intranet/wiki", recorded: "http://intranet/wiki" }),
      ],
    });
    render(wrap(<Connections detail={detail([LINKS[4] as LinkView])} />));
    const list = await screen.findByRole("list", { name: "Web links" });
    expect(within(list).getByText("intranet/wiki")).toBeTruthy();
    expect(within(list).queryByRole("link")).toBeNull();
  });

  it("a stored picture shows inline, named by its file name", async () => {
    blobs();
    render(wrap(<Connections detail={detail()} />));
    const files = await screen.findByRole("list", { name: "Files" });
    const img = await within(files).findByRole("img", { name: "bug.png" });
    expect(img.getAttribute("src")).toBe("blob:preview");
    expect(files.textContent).toContain("bug.png, 68 bytes, when recorded");
  });

  it("× on a reference removes that link, as on a memory", async () => {
    host.handlers.unlinkMemories = () => ({ removed: 1 });
    const user = userEvent.setup();
    render(wrap(<Connections detail={detail()} />));
    await screen.findByRole("list", { name: "Pull requests" });
    await user.click(screen.getByRole("button", { name: "Remove link to “PR #36”" }));
    await waitFor(() =>
      expect(calls("unlinkMemories").at(-1)?.params).toEqual({ from: "dep", to: "pr1" }),
    );
  });

  it("a trace that fails says the references couldn't be checked", async () => {
    host.handlers.memoryTrace = () => {
      throw new Error("database is locked");
    };
    render(wrap(<Connections detail={detail()} />));
    expect(await screen.findByText("Couldn't check these references.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Memories" })).toBeTruthy();
  });

  it("without a trace, memories still show with their controls, and sessions and documents by name", async () => {
    host.handlers.memoryTrace = () => null as unknown as MemoryTrace;
    render(wrap(<Connections detail={detail()} />));
    await waitFor(() => expect(calls("memoryTrace")).toHaveLength(1));
    expect(screen.getByRole("list", { name: "Memories" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Planning auth" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Documents" }).textContent).toContain("Auth design");
    expect(screen.queryByText(/when recorded/)).toBeNull();
  });

  it("a memory with nothing connected says so, and can still add a link", () => {
    render(wrap(<Connections detail={detail([])} />));
    expect(screen.getByText("No connections yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add link" })).toBeTruthy();
  });
});

describe("ReferencePreview", () => {
  const preview = (filename = "bug.png") =>
    render(wrap(<ReferencePreview memoryId="dep" attachmentId={IMAGE_ID} filename={filename} />));
  const parts = () => calls("memoryAttachmentPart").map((c) => c.params);

  it("reads a picture in parts of 1 MiB after a one-byte look at its type and size", async () => {
    blobs();
    // A PNG header that says 10 by 10, padded past two parts.
    const big = Buffer.alloc(Math.floor(2.5 * MiB));
    PNG.copy(big);
    big.writeUInt32BE(10, 16);
    big.writeUInt32BE(10, 20);
    host.handlers.memoryAttachmentPart = stored(big, "image/png");
    preview();
    await screen.findByRole("img", { name: "bug.png" });
    expect(parts()).toEqual([
      { memoryId: "dep", attachmentId: IMAGE_ID, length: 1 },
      { memoryId: "dep", attachmentId: IMAGE_ID, offset: 0, length: MiB },
      { memoryId: "dep", attachmentId: IMAGE_ID, offset: MiB, length: MiB },
      { memoryId: "dep", attachmentId: IMAGE_ID, offset: 2 * MiB, length: big.length - 2 * MiB },
    ]);
  });

  it("a picture over 4 MiB, a video or a PDF is a card, and only its first byte is read", async () => {
    for (const [name, mime, size, words] of [
      ["huge.png", "image/png", INLINE_LIMIT + 1, "PNG image, 4 MB"],
      ["demo.mp4", "video/mp4", 30 * MiB, "MP4 video, 30 MB"],
      ["spec.pdf", "application/pdf", 2 * MiB, "PDF document, 2 MB"],
    ] as const) {
      host.calls = [];
      host.handlers.memoryAttachmentPart = () => ({ mime, size, offset: 0, data: "AA==" });
      const view = render(
        wrap(
          <ReferencePreview memoryId="dep" attachmentId={`${IMAGE_ID}-${name}`} filename={name} />,
        ),
      );
      expect(await view.findByText(words)).toBeTruthy();
      expect(view.getByText(name)).toBeTruthy();
      expect(view.queryByRole("img")).toBeNull();
      expect(parts()).toHaveLength(1);
      expect(parts()[0]?.length).toBe(1);
      view.unmount();
    }
  });

  it("a part that fails, or a file that comes up short, is a card and never a broken picture", async () => {
    blobs();
    const big = Buffer.alloc(Math.floor(1.5 * MiB));
    PNG.copy(big);
    const serve = stored(big, "image/png");
    // The second part fails.
    host.handlers.memoryAttachmentPart = (p) => {
      if ((p.offset as number | undefined) === MiB) throw new Error("read failed");
      return serve(p);
    };
    const failed = render(
      wrap(<ReferencePreview memoryId="dep" attachmentId={`${IMAGE_ID}-fail`} filename="a.png" />),
    );
    expect(await failed.findByText("PNG image")).toBeTruthy();
    expect(failed.queryByRole("img")).toBeNull();
    failed.unmount();
    // The second part is empty: the file is shorter than its size said.
    host.handlers.memoryAttachmentPart = (p) =>
      (p.offset as number | undefined) === MiB
        ? { mime: "image/png", size: big.length, offset: MiB, data: "" }
        : serve(p);
    const short = render(
      wrap(<ReferencePreview memoryId="dep" attachmentId={`${IMAGE_ID}-short`} filename="b.png" />),
    );
    expect(await short.findByText("PNG image, 1.5 MB")).toBeTruthy();
    expect(short.queryByRole("img")).toBeNull();
  });

  it("a file Kepler doesn't store is a card from its name alone", async () => {
    host.handlers.memoryAttachmentPart = () => {
      throw new Error("This file is not stored in Memento.");
    };
    preview("notes.zip");
    expect(await screen.findByText("ZIP archive")).toBeTruthy();
    expect(screen.getByText("notes.zip")).toBeTruthy();
  });

  it("an animated GIF is never played: it is a card that says so; a still one shows", async () => {
    blobs();
    const still = Buffer.from([
      ...Buffer.from("GIF89a"),
      ...[1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
      ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0, 0x3b],
    ]);
    const loop = Buffer.concat([
      still.subarray(0, 19),
      Buffer.from([0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0]),
      still.subarray(19),
    ]);
    host.handlers.memoryAttachmentPart = stored(loop, "image/gif");
    const moving = preview("spinner.gif");
    expect(await screen.findByText(`Animated GIF image, ${loop.length} bytes`)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    moving.unmount();
    host.handlers.memoryAttachmentPart = stored(still, "image/gif");
    render(
      wrap(
        <ReferencePreview memoryId="dep" attachmentId={`${IMAGE_ID}-still`} filename="dot.gif" />,
      ),
    );
    expect(await screen.findByRole("img", { name: "dot.gif" })).toBeTruthy();
  });

  it("a file that only claims to be a GIF is a plain card, not called animated", async () => {
    blobs();
    host.handlers.memoryAttachmentPart = stored(Buffer.from("not a picture at all"), "image/gif");
    render(
      wrap(<ReferencePreview memoryId="dep" attachmentId={`${IMAGE_ID}-fake`} filename="x.gif" />),
    );
    expect(await screen.findByText("GIF image, 20 bytes")).toBeTruthy();
    expect(screen.queryByText(/Animated/)).toBeNull();
  });

  it("a small file that would decode into a huge picture is a card", async () => {
    blobs();
    const bomb = Buffer.from(PNG);
    bomb.writeUInt32BE(20_000, 16);
    bomb.writeUInt32BE(20_000, 20);
    host.handlers.memoryAttachmentPart = stored(bomb, "image/png");
    preview();
    expect(await screen.findByText("PNG image, 68 bytes")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("revokes the picture's address when it goes", async () => {
    const { revoke } = blobs();
    host.handlers.memoryAttachmentPart = stored(PNG, "image/png");
    const view = preview();
    await screen.findByRole("img", { name: "bug.png" });
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:preview");
  });

  it("names types and sizes in words", () => {
    expect(typeInWords("a.JPG")).toBe("JPEG image");
    expect(typeInWords("a.bin", "application/octet-stream")).toBe("BIN file");
    expect(typeInWords("README")).toBe("File");
    expect(typeInWords("clip", "video/x-matroska")).toBe("Video");
    expect(formatSize(70)).toBe("70 bytes");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(2 * MiB)).toBe("2 MB");
  });
});

/** The reading panel's hook, alone. */
function Probe({ id }: { id: string }) {
  useRefreshReferences(id);
  return null;
}

describe("the trace on screen", () => {
  const trace = (types: Reference["type"][]) => () => ({
    id: "dep",
    title: "t",
    version: 1,
    atVersion: null,
    references: types.map((type, i) => ref({ id: `r${i}`, type, title: type })),
  });

  it("a memory citing a PR checks its PRs once on opening, then reads the trace again", async () => {
    host.handlers.memoryTrace = trace(["pr", "url"]);
    host.handlers.refreshReferences = () => ({ checked: 1 });
    const view = render(wrap(<Probe id="dep" />));
    await waitFor(() => expect(calls("memoryTrace")).toHaveLength(2));
    expect(calls("refreshReferences").map((c) => c.params)).toEqual([{ id: "dep" }]);
    view.rerender(wrap(<Probe id="dep" />));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls("refreshReferences")).toHaveLength(1);
  });

  it("a memory without PRs never asks, and a failed check changes nothing", async () => {
    host.handlers.memoryTrace = trace(["url", "commit"]);
    render(wrap(<Probe id="dep" />));
    await waitFor(() => expect(calls("memoryTrace")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls("refreshReferences")).toHaveLength(0);

    cleanup();
    host.calls = [];
    client = createQueryClient();
    host.handlers.memoryTrace = trace(["pr"]);
    host.handlers.refreshReferences = () => {
      throw new Error("offline");
    };
    render(wrap(<Probe id="dep" />));
    await waitFor(() => expect(calls("refreshReferences")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls("memoryTrace")).toHaveLength(1);
  });

  it("every trace is refreshed by changes to what a trace shows, and only those", () => {
    for (const tbl of [
      "memory",
      "link",
      "document",
      "session",
      "project_path",
      "skill",
      "handoff",
    ]) {
      const keys = queryKeysFor([{ tbl, rowId: "x", op: "update" }]).map((k) => JSON.stringify(k));
      expect(keys, tbl).toContain(JSON.stringify(["memoryTrace"]));
    }
    for (const tbl of ["topic", "project", "skill_install"]) {
      const keys = queryKeysFor([{ tbl, rowId: "x", op: "update" }]);
      expect(
        keys.map((k) => JSON.stringify(k)),
        tbl,
      ).not.toContain(JSON.stringify(["memoryTrace"]));
    }
  });
});
