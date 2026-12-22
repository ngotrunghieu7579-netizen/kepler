import type { Memory, MemoryTrace, MemoryVersion } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

import { createQueryClient } from "../src/renderer/src/data/queries";
import { History, timeline } from "../src/renderer/src/panel/History";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

const memory: Memory = {
  id: "base",
  title: "Auth uses sessions",
  body: "Signed tokens",
  kind: "note",
  scope: "general",
  projectId: null,
  source: "claude-code",
  sessionId: null,
  pinned: false,
  archived: false,
  createdAt: new Date(T0).toISOString(),
  updatedAt: new Date(T0).toISOString(),
};

function version(n: number, over: Partial<MemoryVersion> = {}): MemoryVersion {
  return {
    version: n,
    title: memory.title,
    body: `Body ${n}`,
    kind: "note",
    projectId: null,
    pinned: false,
    archived: false,
    changedBy: "claude-code",
    reason: null,
    change: "revision",
    sessionId: null,
    attribution: null,
    createdAt: new Date(T0 + n * 60_000).toISOString(),
    ...over,
  };
}

/** The e2e seed's base memory: saved, reworded, then the answer changed. */
const SEEDED = [
  version(1, { body: "Cookie sessions, 30 days" }),
  version(2, { body: "Cookie sessions, 14 days" }),
  version(3, {
    body: "Signed tokens",
    change: "evolution",
    reason: "Moved to tokens",
    sessionId: "s1",
    attribution: "automatic",
  }),
];
const TRACE: MemoryTrace = {
  id: "base",
  title: memory.title,
  version: 3,
  atVersion: null,
  evolutions: [
    {
      version: 3,
      createdAt: SEEDED[2]?.createdAt as string,
      reason: "Moved to tokens",
      changedBy: "claude-code",
      sessionId: "s1",
      revisionsBefore: 1,
      referencesAdded: ["r1", "r2"],
    },
  ],
  references: [],
  sessions: [
    {
      id: "s1",
      title: "Planning auth",
      client: "claude-code",
      versions: [3],
      attribution: "automatic",
      skills: [],
      briefings: [],
      commits: [],
    },
  ],
};

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
  host.calls = [];
  host.handlers = {
    memoryHistory: () => SEEDED,
    memoryTrace: () => TRACE,
    getMemory: () => ({ memory, project: null, session: null, links: [] }),
    restoreMemoryVersion: () => memory,
  };
});
afterEach(cleanup);

function show() {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), selectedMemoryId: memory.id }}>
        <History memory={memory} />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}
const items = (list: HTMLElement) => within(list).getAllByRole("listitem");

describe("History as a timeline", () => {
  it("shows version 1 and each evolution, newest first, with the revisions folded (the e2e's steps)", async () => {
    const user = userEvent.setup();
    show();
    const versions = await screen.findByRole("list", { name: "Versions" });
    expect(items(versions)).toHaveLength(2);
    const [evolved, first] = items(versions) as [HTMLElement, HTMLElement];
    expect(within(evolved).getByRole("heading").textContent).toBe("Version 3");
    expect(evolved.textContent).toContain("Changed");
    expect(evolved.textContent).toContain("Moved to tokens");
    expect(within(first).getByRole("heading").textContent).toBe("Version 1");
    expect(first.textContent).not.toContain("Changed");

    const folded = screen.getByRole("button", { name: "1 revision" });
    expect(folded.getAttribute("aria-expanded")).toBe("false");
    expect(folded.getAttribute("aria-controls")).toBeNull();
    // The fold sits in the entry the revisions led to, and is not a list item itself.
    expect(evolved.contains(folded)).toBe(true);
    expect(folded.closest("li")).toBe(evolved);
    await user.click(folded);
    expect(folded.getAttribute("aria-expanded")).toBe("true");
    expect(items(versions)).toHaveLength(3);
    const revisions = screen.getByRole("list", { name: "1 revision" });
    expect(folded.getAttribute("aria-controls")).toBe(revisions.id);
    const [reworded] = items(revisions) as [HTMLElement];
    expect(within(reworded).getByRole("heading").textContent).toBe("Version 2");
    expect(reworded.textContent).not.toContain("Changed");
    // One list is named Versions; the fold's own list is named after its button.
    expect(screen.getAllByRole("list", { name: /versions/i })).toHaveLength(1);
  });

  it("an evolution wears the word and a filled dot; a revision has neither", async () => {
    const user = userEvent.setup();
    show();
    const versions = await screen.findByRole("list", { name: "Versions" });
    const evolved = items(versions)[0] as HTMLElement;
    const word = within(evolved).getByText("Changed");
    expect(word.querySelector("[aria-hidden='true']")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "1 revision" }));
    const reworded = items(screen.getByRole("list", { name: "1 revision" }))[0] as HTMLElement;
    expect(within(reworded).queryByText("Changed")).toBeNull();
  });

  it("an entry says who, from which session, and how many references arrived with it", async () => {
    show();
    const versions = await screen.findByRole("list", { name: "Versions" });
    const evolved = items(versions)[0] as HTMLElement;
    expect(within(evolved).getByText(/^Claude, /)).toBeTruthy();
    expect(await within(evolved).findByRole("button", { name: "Planning auth" })).toBeTruthy();
    expect(evolved.textContent).toContain("From the session Planning auth");
    expect(within(evolved).getByText("2 references added")).toBeTruthy();
  });

  it("Compare and Restore work on a folded revision and on an entry", async () => {
    const user = userEvent.setup();
    show();
    const versions = await screen.findByRole("list", { name: "Versions" });
    const evolved = items(versions)[0] as HTMLElement;
    // The current version has Compare (with version 2) and no Restore.
    expect(within(evolved).queryByRole("button", { name: "Restore this version" })).toBeNull();
    await user.click(within(evolved).getAllByRole("button", { name: "Compare" })[0] as HTMLElement);
    // The diff against version 2: what the evolution put in.
    expect([...evolved.querySelectorAll("ins")].map((n) => n.textContent).join(" ")).toBe(
      "Signed tokens",
    );

    await user.click(screen.getByRole("button", { name: "1 revision" }));
    const reworded = items(screen.getByRole("list", { name: "1 revision" }))[0] as HTMLElement;
    await user.click(within(reworded).getByRole("button", { name: "Restore this version" }));
    await waitFor(() =>
      expect(host.calls.find((c) => c.method === "restoreMemoryVersion")?.params).toEqual({
        id: "base",
        version: 2,
      }),
    );
  });

  it("a memory with no evolution keeps today's flat list of every version", async () => {
    host.handlers.memoryHistory = () => [version(1), version(2, { reason: "Less ice now" })];
    show();
    const versions = await screen.findByRole("list", { name: "Versions" });
    expect(items(versions).map((li) => within(li).getByRole("heading").textContent)).toEqual([
      "Version 2",
      "Version 1",
    ]);
    expect(screen.queryByText("Changed")).toBeNull();
    expect(screen.queryByRole("button", { name: /revision/ })).toBeNull();
    expect(screen.queryByText(/From the session/)).toBeNull();
  });
});

describe("timeline()", () => {
  const shape = (versions: MemoryVersion[]) =>
    timeline(versions)?.map((e) => [e.version.version, e.revisions.map((r) => r.version)]);

  it("is null without an evolution", () => {
    expect(timeline([version(1), version(2), version(3)])).toBeNull();
    expect(timeline([version(1)])).toBeNull();
  });

  it("folds the revisions into the entry after them, newest first", () => {
    expect(
      shape([
        version(1),
        version(2),
        version(3),
        version(4, { change: "evolution" }),
        version(5, { change: "evolution" }),
      ]),
    ).toEqual([
      [5, []],
      [4, [3, 2]],
      [1, []],
    ]);
  });

  it("revisions after the last evolution fold into the current version, which is an entry", () => {
    expect(
      shape([version(1), version(2, { change: "evolution" }), version(3), version(4)]),
    ).toEqual([
      [4, [3]],
      [2, []],
      [1, []],
    ]);
  });
});

describe("History and the failed-approach marker", () => {
  it("names a change to the marker", async () => {
    host.handlers.memoryHistory = () => [
      version(1),
      version(2, { body: "Body 1", failedWhy: "It timed out" }),
      version(3, { body: "Body 1" }),
    ];
    show();
    const user = userEvent.setup();
    const versions = await screen.findByRole("list", { name: "Versions" });
    for (const compare of within(versions).getAllByRole("button", { name: "Compare" }))
      await user.click(compare);
    expect(versions.textContent).toContain("Marked as a failed approach");
    expect(versions.textContent).toContain("Failed approach marker removed");
  });
});
