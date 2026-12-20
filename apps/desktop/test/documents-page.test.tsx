import type { DocAuthor, DocListEntry } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
      const handler = host.handlers[method];
      if (!handler) throw new Error(`no handler for ${method}`);
      return handler(params);
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { createQueryClient } from "../src/renderer/src/data/queries";
import { RpcError } from "../src/renderer/src/rpc";
import { AUTOSAVE_MS } from "../src/renderer/src/sheets/docs/DocEditor";
import { DocumentsPage } from "../src/renderer/src/sheets/docs/DocumentsPage";
import { clearAllDocDrafts } from "../src/renderer/src/sheets/docs/doc-drafts";
import { Toast } from "../src/renderer/src/shell/Toast";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

interface FakeDoc {
  path: string;
  recycled: boolean;
  missing: boolean;
  versions: { content: string; by: DocAuthor; at: string }[];
}

/** A small stand-in for the back end's documents: versions kept, saves guarded by version. */
function fakeDocs(seed: Record<string, string>) {
  const docs: FakeDoc[] = Object.entries(seed).map(([path, content]) => ({
    path,
    recycled: false,
    missing: false,
    versions: [{ content, by: "claude-code", at: "2026-12-02T09:00:00.000Z" }],
  }));
  const live = (path: unknown) => docs.find((d) => !d.recycled && d.path === path);
  const need = (path: unknown) => {
    const doc = live(path);
    if (!doc) throw new Error(`No document "${String(path)}" in that project.`);
    return doc;
  };
  const refuse = (doc: FakeDoc | undefined) => {
    const last = doc?.versions.at(-1);
    throw new RpcError(
      "This document changed since you opened it. Nothing was saved.",
      "changed_elsewhere",
      {
        current:
          doc && last
            ? { version: doc.versions.length, changedBy: last.by, changedAt: last.at }
            : null,
      },
    );
  };
  host.handlers = {
    getProject: () => ({
      project: { id: "thesis", name: "Thesis" },
      paths: [],
      pinned: [],
      documents: [],
    }),
    listDocs: (): DocListEntry[] =>
      docs.map((d) => ({
        path: d.path,
        title: d.path,
        updatedAt: d.versions.at(-1)?.at ?? "",
        recycled: d.recycled,
        missing: d.missing,
      })),
    readDoc: (p) => {
      const doc = need(p.path);
      const n = (p.version as number | undefined) ?? doc.versions.length;
      const v = doc.versions[n - 1];
      if (!v) throw new Error("no such version");
      return {
        path: doc.path,
        title: doc.path,
        content: v.content,
        version: n,
        changedBy: v.by,
        changedAt: v.at,
        file: `C:\\data\\projects\\thesis\\${doc.path}`,
      };
    },
    writeDoc: (p) => {
      const doc = live(p.path);
      const expected = p.expected_version as number | undefined;
      if (expected !== undefined && expected !== (doc?.versions.length ?? 0)) refuse(doc);
      const version = {
        content: p.content as string,
        by: "user" as const,
        at: "2026-12-05T12:00:00.000Z",
      };
      if (doc) {
        doc.versions.push(version);
        doc.missing = false;
        return { path: doc.path, version: doc.versions.length, created: false };
      }
      docs.push({ path: p.path as string, recycled: false, missing: false, versions: [version] });
      return { path: p.path, version: 1, created: true };
    },
    moveDoc: (p) => {
      const from = p.from as string;
      const to = p.to as string;
      let moved = 0;
      for (const d of docs) {
        if (d.recycled) continue;
        if (d.path === from || d.path.startsWith(`${from}/`)) {
          d.path = to + d.path.slice(from.length);
          moved += 1;
        }
      }
      if (moved === 0) throw new Error("nothing to move");
      return { from, to, moved };
    },
    deleteDoc: (p) => {
      const doc = need(p.path);
      doc.recycled = true;
      return { path: doc.path, recycledPath: `.recycle/${doc.path}` };
    },
    restoreDoc: (p) => {
      const doc = docs.find((d) => d.recycled && d.path === p.path);
      if (!doc) throw new Error("not recycled");
      doc.recycled = false;
      return { path: doc.path };
    },
    docHistory: (p) =>
      need(p.path).versions.map((v, i) => ({
        version: i + 1,
        changedBy: v.by,
        reason: null,
        createdAt: v.at,
        preview: v.content.slice(0, 200),
      })),
    restoreDocVersion: (p) => {
      const doc = need(p.path);
      const old = doc.versions[(p.version as number) - 1];
      if (!old) throw new Error("no such version");
      doc.versions.push({ ...old, by: "user" });
      return { path: doc.path, version: doc.versions.length, created: false };
    },
    emptyDocRecycle: () => {
      const gone = docs.filter((d) => d.recycled);
      for (const d of gone) docs.splice(docs.indexOf(d), 1);
      return { removed: gone.length };
    },
  };
  return { docs, live };
}

const called = (method: string) => host.calls.filter((c) => c.method === method);

let client: QueryClient;
const openDocument = vi.fn<(path: string) => Promise<void>>(async () => {});

/** What the host's change push does after any write: everything about documents is fetched again. */
const refresh = () => act(() => client.invalidateQueries());

function renderPage(initialPath: string | null = null) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, false), sheet: "projects" }}>
        <DocumentsPage projectId="thesis" initialPath={initialPath} />
        <Toast />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
  openDocument.mockClear();
  window.kepler = { ...window.kepler, openDocument };
});
afterEach(() => {
  cleanup();
  clearAllDocDrafts();
  vi.useRealTimers();
});

const tree = () => screen.findByRole("list", { name: "Folders and documents" });

describe("the Documents view", () => {
  it("filters the document index by folder and opens the matching file", async () => {
    fakeDocs({ "Plans/Old/first.md": "# First", "notes.md": "# Notes" });
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByRole("searchbox", { name: "Find a document" });
    await user.type(search, "plans/old");
    expect(screen.queryByRole("button", { name: "Open document notes.md" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open document Plans/Old/first.md" }));
    expect(await screen.findByRole("article", { name: "Plans/Old/first.md" })).toBeTruthy();
  });

  it("shows the tree, opens a folder and reads a document, rendered", async () => {
    fakeDocs({
      "Plans/v1.md":
        "# The plan\n\nShip **it**.\n\n- [x] one\n- [ ] two\n\n<script>alert(1)</script>",
      "readme.md": "hello",
    });
    const user = userEvent.setup();
    renderPage();

    const plans = await within(await tree()).findByRole("button", { name: "Plans" });
    expect(plans.getAttribute("aria-expanded")).toBe("false");
    await user.click(plans);
    await user.click(within(await tree()).getByRole("button", { name: "v1" }));

    const pane = await screen.findByRole("article", { name: "Plans/v1.md" });
    expect(await within(pane).findByRole("heading", { name: "The plan", level: 2 })).toBeTruthy();
    expect(within(pane).getByText("it").tagName).toBe("STRONG");
    expect(within(pane).getAllByRole("checkbox")).toHaveLength(2);
    expect(pane.querySelector("script")).toBeNull();
    expect(within(pane).getByText(/Last edited by Claude Code/)).toBeTruthy();
  });

  it("opens at the document it was asked for, with its folders open", async () => {
    fakeDocs({ "Plans/Old/first.md": "# First" });
    renderPage("Plans/Old/first.md");
    expect(await screen.findByRole("heading", { name: "First", level: 2 })).toBeTruthy();
    expect(
      within(await tree())
        .getByRole("button", { name: "Old" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      within(await tree())
        .getByRole("button", { name: "first" })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("a link to another document opens it; a web link does nothing and loads nothing", async () => {
    fakeDocs({
      "Plans/v2.md":
        "See [the first plan](v1.md), [the site](https://example.com) and ![a chart](https://example.com/c.png).",
      "Plans/v1.md": "# Version one",
    });
    const user = userEvent.setup();
    renderPage("Plans/v2.md");

    const pane = await screen.findByRole("article", { name: "Plans/v2.md" });
    expect((await within(pane).findByText("the site")).getAttribute("title")).toBe(
      "https://example.com",
    );
    expect(pane.querySelector("a")).toBeNull();
    expect(pane.querySelector("img")).toBeNull();
    expect(within(pane).getByText("Picture: a chart")).toBeTruthy();

    await user.click(within(pane).getByRole("button", { name: "the first plan" }));
    expect(await screen.findByRole("heading", { name: "Version one", level: 2 })).toBeTruthy();
  });

  it("makes a new document in the selected folder and starts editing it", async () => {
    const { live } = fakeDocs({ "Plans/v1.md": "one" });
    const user = userEvent.setup();
    renderPage();
    await user.click(await within(await tree()).findByRole("button", { name: "Plans" }));
    await user.click(screen.getByRole("button", { name: "New document" }));
    await user.type(screen.getByLabelText("Name of the new document"), "Next steps");

    // No host change push arrives here: the app's own write must bring the list in itself, and
    // the screen must never say the new document is missing on the way.
    let sawMissing = false;
    const watcher = new MutationObserver(() => {
      if (document.body.textContent?.includes("There is no document")) sawMissing = true;
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(live("Plans/Next steps.md")).toBeDefined());
    expect(called("writeDoc")[0]?.params).toMatchObject({
      path: "Plans/Next steps.md",
      content: "# Next steps\n\n",
      expected_version: 0,
    });
    expect(await screen.findByLabelText("Markdown of Plans/Next steps.md")).toBeTruthy();
    watcher.disconnect();
    expect(sawMissing).toBe(false);
    expect(screen.queryByText(/There is no document/)).toBeNull();
    expect(screen.getByRole("article", { name: "Plans/Next steps.md" })).toBeTruthy();
  });

  it("refuses a new document whose name is taken, and replaces nothing", async () => {
    const { live } = fakeDocs({ "v1.md": "keep me" });
    const user = userEvent.setup();
    renderPage();
    await within(await tree()).findByRole("button", { name: "v1" });
    await user.click(screen.getByRole("button", { name: "New document" }));
    await user.type(screen.getByLabelText("Name of the new document"), "v1");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toContain("That name is taken here.");
    expect(live("v1.md")?.versions).toHaveLength(1);
  });

  it("a new folder shows at once and becomes real with its first document", async () => {
    const { live } = fakeDocs({ "a.md": "a" });
    const user = userEvent.setup();
    renderPage();
    await within(await tree()).findByRole("button", { name: "a" });
    await user.click(screen.getByRole("button", { name: "New folder" }));
    await user.type(screen.getByLabelText("Name of the new folder"), "Notes");
    await user.click(screen.getByRole("button", { name: "Create" }));

    expect(
      within(await tree())
        .getByRole("button", { name: "Notes" })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(screen.getByText(/It is kept once it has a document/)).toBeTruthy();
    expect(called("writeDoc")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "New document here" }));
    await user.type(screen.getByLabelText("Name of the new document"), "First");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(live("Notes/First.md")).toBeDefined());
  });

  it("renames a document and moves it to another folder, keeping it selected", async () => {
    const { live } = fakeDocs({ "Plans/v1.md": "# One", "Archive/old.md": "old" });
    const user = userEvent.setup();
    renderPage("Plans/v1.md");
    const pane = await screen.findByRole("article", { name: "Plans/v1.md" });

    await user.click((await documentActions(user, pane)).getByRole("menuitem", { name: "Rename" }));
    const field = screen.getByLabelText("New name for v1.md");
    await user.clear(field);
    await user.type(field, "first draft");
    await user.click(
      within(field.closest("form") as HTMLFormElement).getByRole("button", { name: "Rename" }),
    );
    await waitFor(() => expect(live("Plans/first draft.md")).toBeDefined());
    const renamed = await screen.findByRole("article", { name: "Plans/first draft.md" });

    await user.click(
      (await documentActions(user, renamed)).getByRole("menuitem", { name: "Move to" }),
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Archive" }));
    await waitFor(() => expect(live("Archive/first draft.md")).toBeDefined());
    expect(await screen.findByRole("article", { name: "Archive/first draft.md" })).toBeTruthy();
  });

  it("moves a folder from the keyboard with Move to, never into itself (UI-30)", async () => {
    const { live } = fakeDocs({
      "Plans/v1.md": "one",
      "Plans/Old/v0.md": "zero",
      "Archive/a.md": "a",
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await tree()).getByRole("button", { name: "Plans" }));
    const move = await screen.findByLabelText("Move to");
    const choices = within(move)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(choices).toEqual(["Top of the project", "Archive"]);
    await user.selectOptions(move, "Archive");
    await waitFor(() => expect(live("Archive/Plans/Old/v0.md")).toBeDefined());
    expect(called("moveDoc")[0]?.params).toMatchObject({ from: "Plans", to: "Archive/Plans" });
  });

  it("moves a document by dragging it onto a folder", async () => {
    const { live } = fakeDocs({ "a.md": "a", "Plans/v1.md": "one" });
    renderPage();
    const doc = await within(await tree()).findByRole("button", { name: "a" });
    const folder = within(await tree()).getByRole("button", { name: "Plans" });
    fireEvent.dragStart(doc);
    fireEvent.dragOver(folder);
    fireEvent.drop(folder);
    await waitFor(() => expect(live("Plans/a.md")).toBeDefined());
    expect(called("moveDoc")[0]?.params).toMatchObject({ from: "a.md", to: "Plans/a.md" });
  });

  it("deletes to the recycle folder, restores from it, and empties it only after a confirm", async () => {
    const { docs } = fakeDocs({ "a.md": "a", "b.md": "b" });
    const user = userEvent.setup();
    renderPage("a.md");
    const pane = await screen.findByRole("article", { name: "a.md" });
    await user.click((await documentActions(user, pane)).getByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(docs.find((d) => d.path === "a.md")?.recycled).toBe(true));

    const recycle = screen.getByRole("region", { name: "Recycle folder" });
    await user.click(within(recycle).getByRole("button", { name: /Recycle folder/ }));
    await user.click(await within(recycle).findByRole("button", { name: "Restore a.md" }));
    await waitFor(() => expect(docs.find((d) => d.path === "a.md")?.recycled).toBe(false));
    expect(await within(await tree()).findByRole("button", { name: "a" })).toBeTruthy();

    // Delete again, then empty.
    await user.click(within(await tree()).getByRole("button", { name: "a" }));
    await user.click(
      (await documentActions(user, await screen.findByRole("article", { name: "a.md" }))).getByRole(
        "menuitem",
        {
          name: "Delete",
        },
      ),
    );
    await user.click(await within(recycle).findByRole("button", { name: "Empty…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete 1 document forever?");
    expect(called("emptyDocRecycle")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Delete forever" }));
    await waitFor(() => expect(docs.map((d) => d.path)).toEqual(["b.md"]));
  });

  it("shows the history, compares a version with the one before and restores an old one", async () => {
    const { live } = fakeDocs({ "a.md": "The first text" });
    live("a.md")?.versions.push({
      content: "The second text",
      by: "outside-editor",
      at: "2026-12-03T09:00:00.000Z",
    });
    const user = userEvent.setup();
    renderPage("a.md");
    const pane = await screen.findByRole("article", { name: "a.md" });
    await user.click(within(pane).getByRole("button", { name: "History" }));

    const versions = await within(pane).findByRole("list", { name: "Versions" });
    expect(within(versions).getByText(/An outside editor,/)).toBeTruthy();
    await user.click(within(versions).getByRole("button", { name: "Compare" }));
    expect((await within(versions).findByText("second")).tagName).toBe("INS");
    expect(within(versions).getByText("first").tagName).toBe("DEL");

    await user.click(within(versions).getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(live("a.md")?.versions.at(-1)?.content).toBe("The first text"));
    expect(live("a.md")?.versions).toHaveLength(3);
  });

  it("opens the file in the system's editor", async () => {
    fakeDocs({ "Plans/v1.md": "one" });
    const user = userEvent.setup();
    renderPage("Plans/v1.md");
    const pane = await screen.findByRole("article", { name: "Plans/v1.md" });
    await screen.findByText("one");
    await user.click(
      (await documentActions(user, pane)).getByRole("menuitem", { name: "Open in editor" }),
    );
    expect(openDocument).toHaveBeenCalledWith("C:\\data\\projects\\thesis\\Plans/v1.md");
  });

  it("a document whose file is gone says so and can be put back from its history", async () => {
    const { live } = fakeDocs({ "a.md": "last words" });
    const doc = live("a.md") as FakeDoc;
    doc.missing = true;
    const user = userEvent.setup();
    renderPage("a.md");
    expect(await screen.findByText(/file is gone from the project's folder/)).toBeTruthy();
    expect(within(await tree()).getByText("File missing")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Put the file back" }));
    await waitFor(() => expect(doc.missing).toBe(false));
    expect(called("writeDoc")[0]?.params).toMatchObject({ path: "a.md", content: "last words" });
  });
});

describe("editing a document", () => {
  async function startEditing(seed: Record<string, string>) {
    const fake = fakeDocs(seed);
    const user = userEvent.setup();
    renderPage("a.md");
    const pane = await screen.findByRole("article", { name: "a.md" });
    await waitFor(() =>
      expect(
        (within(pane).getByRole("button", { name: "Edit" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    await user.click(within(pane).getByRole("button", { name: "Edit" }));
    const field = (await screen.findByLabelText("Markdown of a.md")) as HTMLTextAreaElement;
    return { ...fake, user, pane, field };
  }
  const type = (field: HTMLTextAreaElement, value: string) =>
    fireEvent.change(field, { target: { value } });
  const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, AUTOSAVE_MS + 150)));

  it("saves by itself after a pause, each save a version built on the last", async () => {
    const { live, field } = await startEditing({ "a.md": "one" });
    type(field, "one two");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(called("writeDoc")).toHaveLength(0);
    await pause();
    expect(called("writeDoc")[0]?.params).toMatchObject({
      content: "one two",
      expected_version: 1,
    });
    expect(screen.getByText("Saved")).toBeTruthy();

    type(field, "one two three");
    await pause();
    expect(called("writeDoc")[1]?.params).toMatchObject({ expected_version: 2 });
    expect(live("a.md")?.versions.map((v) => v.content)).toEqual([
      "one",
      "one two",
      "one two three",
    ]);
  }, 10_000);

  it("Done saves at once and goes back to reading; nothing typed saves nothing", async () => {
    const { live, field, user } = await startEditing({ "a.md": "one" });
    type(field, "# Done now");
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(live("a.md")?.versions).toHaveLength(2));
    await refresh();
    expect(await screen.findByRole("heading", { name: "Done now", level: 2 })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await screen.findByLabelText("Markdown of a.md");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(live("a.md")?.versions).toHaveLength(2);
  });

  it("a refreshed copy never replaces unsaved text, and a clean editor takes a newer version", async () => {
    const { live, field } = await startEditing({ "a.md": "one" });
    // Clean: Claude's newer version shows.
    live("a.md")?.versions.push({
      content: "from Claude",
      by: "claude-code",
      at: "2026-12-05T10:00:00.000Z",
    });
    await refresh();
    await waitFor(() => expect(field.value).toBe("from Claude"));

    // Dirty: a still newer version does not touch what is typed.
    type(field, "mine, unsaved");
    live("a.md")?.versions.push({
      content: "Claude again",
      by: "claude-code",
      at: "2026-12-05T10:05:00.000Z",
    });
    await refresh();
    expect(field.value).toBe("mine, unsaved");
  });

  it("a save over someone else's change is refused: nothing is overwritten until you choose", async () => {
    const { live, field, user } = await startEditing({ "a.md": "one" });
    type(field, "mine");
    live("a.md")?.versions.push({
      content: "theirs",
      by: "claude-desktop",
      at: "2026-12-05T10:00:00.000Z",
    });
    await user.click(screen.getByRole("button", { name: "Done" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Claude Desktop changed this document/);
    expect(live("a.md")?.versions.at(-1)?.content).toBe("theirs");
    expect(field.value).toBe("mine");
    // Typing on does not save over it either.
    type(field, "mine, more");
    await act(() => new Promise((resolve) => setTimeout(resolve, AUTOSAVE_MS + 150)));
    expect(live("a.md")?.versions.at(-1)?.content).toBe("theirs");

    await user.click(within(alert).getByRole("button", { name: "Save my text" }));
    await waitFor(() => expect(live("a.md")?.versions.at(-1)?.content).toBe("mine, more"));
    expect(live("a.md")?.versions.map((v) => v.content)).toEqual(["one", "theirs", "mine, more"]);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 10_000);

  it("or drops the typed text and loads theirs", async () => {
    const { live, field, user } = await startEditing({ "a.md": "one" });
    type(field, "mine");
    live("a.md")?.versions.push({
      content: "theirs",
      by: "outside-editor",
      at: "2026-12-05T10:00:00.000Z",
    });
    await user.click(screen.getByRole("button", { name: "Done" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/An outside editor changed this document/);
    await user.click(within(alert).getByRole("button", { name: "Drop my text and load theirs" }));
    await waitFor(() => expect(field.value).toBe("theirs"));
    expect(live("a.md")?.versions).toHaveLength(2);
  });

  it("moving a document while editing saves the typing first and keeps editing it (UI-4)", async () => {
    const { live, field, user, pane } = await startEditing({ "a.md": "one", "Plans/b.md": "b" });
    type(field, "typed just before the move");
    // Before the autosave: the move must not lose it.
    await user.click(
      (await documentActions(user, pane)).getByRole("menuitem", { name: "Move to" }),
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Plans" }));
    await waitFor(() => expect(live("Plans/a.md")).toBeDefined());
    // Read back through the host: the text is in the moved document.
    expect(live("Plans/a.md")?.versions.at(-1)?.content).toBe("typed just before the move");
    const editor = (await screen.findByLabelText("Markdown of Plans/a.md")) as HTMLTextAreaElement;
    expect(editor.value).toBe("typed just before the move");
    // A save there goes on from the same version: nothing refused.
    type(editor, "and after it");
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(live("Plans/a.md")?.versions.at(-1)?.content).toBe("and after it"));
  });

  it("renaming while editing keeps the typing too (UI-4)", async () => {
    const { live, field, user, pane } = await startEditing({ "a.md": "one" });
    type(field, "renamed with this");
    await user.click((await documentActions(user, pane)).getByRole("menuitem", { name: "Rename" }));
    const name = screen.getByLabelText("New name for a.md");
    await user.clear(name);
    await user.type(name, "c");
    await user.click(
      within(name.closest("form") as HTMLFormElement).getByRole("button", { name: "Rename" }),
    );
    await waitFor(() => expect(live("c.md")).toBeDefined());
    expect(live("c.md")?.versions.at(-1)?.content).toBe("renamed with this");
  });

  it("leaving with a refused save keeps the text and says so; it comes back on opening (UI-5)", async () => {
    const { live, field, user } = await startEditing({ "a.md": "one", "b.md": "other" });
    // Claude changes it while the typing isn't saved yet.
    live("a.md")?.versions.push({
      content: "Claude's",
      by: "claude-code",
      at: "2026-12-05T11:00:00.000Z",
    });
    type(field, "mine, not saved");
    await user.click(within(await tree()).getByRole("button", { name: "b" }));
    expect(await screen.findByText(/Your changes to a aren't saved yet/)).toBeTruthy();
    // Nothing was written over Claude's version.
    expect(live("a.md")?.versions.at(-1)?.content).toBe("Claude's");
    // Back to it: the editor opens on the kept text, and saving it asks first.
    await user.click(within(await tree()).getByRole("button", { name: "a" }));
    const again = (await screen.findByLabelText("Markdown of a.md")) as HTMLTextAreaElement;
    expect(again.value).toBe("mine, not saved");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: "Save my text" })).toBeTruthy();
  });

  it("leaving the editor for another document still saves what was typed", async () => {
    const { live, field, user } = await startEditing({ "a.md": "one", "b.md": "other" });
    type(field, "typed, then left");
    await user.click(within(await tree()).getByRole("button", { name: "b" }));
    await waitFor(() => expect(live("a.md")?.versions.at(-1)?.content).toBe("typed, then left"));
  });
});

async function documentActions(user: ReturnType<typeof userEvent.setup>, pane: HTMLElement) {
  await user.click(within(pane).getByRole("button", { name: "Document actions" }));
  return within(screen.getByRole("menu", { name: "Document actions" }));
}
