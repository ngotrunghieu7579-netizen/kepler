import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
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
import { formatDay } from "../src/renderer/src/panel/labels";
import type { KnowledgeView } from "../src/renderer/src/sheets/project/knowledge/api";
import { Citation } from "../src/renderer/src/sheets/project/knowledge/Citation";
import { Knowledge } from "../src/renderer/src/sheets/project/knowledge/Knowledge";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const at = "2026-12-21T09:00:00.000Z";
const none = { items: [], total: 0, nextOffset: null };
const cite = (id: string) => ({ id, title: `Memory ${id}`, version: 1 });
const says = (text: string, ...ids: string[]) => ({
  text,
  support: ids.length,
  sources: ids.map(cite),
});
const facet = (type: string, ...statements: ReturnType<typeof says>[]) => ({
  type,
  statements,
  total: statements.length,
  nextOffset: null,
});
const sync = { id: "sync", name: "Skill sync", parentId: null, aliases: [], count: 7 };
const releases = { id: "rel", name: "Releases", parentId: null, aliases: [], count: 3 };
const mention = {
  source: { id: "new", title: "Three folders", version: 2 },
  target: { id: "site", title: "Website copy", type: "memory" },
  relation: "possible_impact",
  previous: { id: "new", title: "One folder", version: 1 },
  matches: ["one-way"],
  review: "Still mentions “one-way” from a previous approach",
  confirm: "4",
};

/** A full page. A test overrides the parts it is about. */
const page = (over: Record<string, unknown> = {}) =>
  ({
    projectId: "p",
    structure: "s",
    archived: false,
    section: "sync",
    sections: [sync, releases],
    unfiled: 2,
    current: 7,
    active: 7,
    lastChanged: at,
    timeline: {
      total: 2,
      items: [
        { ...cite("old"), text: "Sync was one way.", at: "2026-12-13T09:00:00Z", replaced: true },
        { ...cite("a"), text: "All three folders match.", at, replaced: false },
      ],
    },
    subject: null,
    facets: [
      facet("implementation", says("Skills stay in step.", "a"), says("Folders match.", "b", "a")),
      facet("decisions", says("Sync is automatic.", "c")),
      facet("changes", says("It was previously manual.", "old"), says("Scripts moved.", "d")),
    ],
    briefs: none,
    related: [{ id: "rel", count: 2, via: ["a"] }],
    suggestedSections: [],
    linkSuggestions: none,
    disputes: {
      items: [
        {
          source: cite("x"),
          target: { ...cite("y"), type: "memory" },
          relation: "possible_conflict",
          review: null,
          reviewId: "r1",
        },
      ],
      total: 1,
      nextOffset: null,
    },
    scan: { partial: false, evolutions: 0, replacements: 0 },
    suggestions: [],
    review: none,
    impacts: { items: [mention], total: 1, nextOffset: null },
    records: {
      items: ["a", "b", "c", "d"].map((id) => ({ ...cite(id), status: "current" })),
      total: 7,
      nextOffset: null,
    },
    previous: none,
    connections: none,
    history: none,
    membership: [],
    ...over,
  }) as unknown as KnowledgeView;

let client: QueryClient;
let view: KnowledgeView;
function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const state = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");
const called = (method: string) => host.calls.filter((c) => c.method === method);
const mount = (node: ReactNode) =>
  render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(true, false)}>
        {node}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
async function open(over: Record<string, unknown> = {}) {
  view = page(over);
  mount(<Knowledge project="p" rows={[]} go={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: /^Skill sync/ }));
  return screen.findByRole("article", { name: "Skill sync" });
}

beforeEach(() => {
  // jsdom hides a popover but cannot open one. The Electron test covers the real top layer.
  HTMLElement.prototype.showPopover = function show() {
    this.style.display = "block";
  };
  host.calls = [];
  client = createQueryClient();
  host.handlers = {
    knowledge: () => view,
    getMemory: ({ id }) => ({
      memory: { ...cite(id as string), body: `Body of ${id}.`, kind: "decision", updatedAt: at },
      links: [],
    }),
    memoryHistory: ({ id }) => [
      { version: 2, title: "Three folders", body: `Now ${id}`, change: "evolution" },
      { version: 1, title: "One folder", body: `Before ${id}`, change: null },
    ],
    listMemoryRows: () => [],
    confirmImpact: () => ({ confirmed: true }),
  };
});
afterEach(cleanup);

describe("a citation", () => {
  const number = () => screen.getByRole("button", { name: "Source 1: Memory a" });

  it("shows the memory on focus and opens it", async () => {
    const user = userEvent.setup();
    mount(<Citation n={1} source={cite("a")} />);
    expect(number().textContent).toBe("1");
    expect(called("getMemory")).toHaveLength(0);
    await user.tab();
    expect(number().getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText("Body of a.")).toBeTruthy();
    expect(screen.getByText(`Decision, ${formatDay(at)}`)).toBeTruthy();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(state().selectedMemoryId).toBe("a");
  });

  it("closes on Escape alone, with focus back on the number", async () => {
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    const user = userEvent.setup();
    mount(<Citation n={1} source={cite("a")} />);
    await user.click(number());
    screen.getByRole("button", { name: "Open memory" }).focus();
    outside.mockClear();
    await user.keyboard("{Escape}");
    document.removeEventListener("keydown", outside);
    expect(screen.queryByRole("button", { name: "Open memory" })).toBeNull();
    expect(document.activeElement).toBe(number());
    expect(outside).not.toHaveBeenCalled();
  });

  it("follows the pointer without needing a click", async () => {
    const user = userEvent.setup();
    mount(<Citation n={1} source={cite("a")} />);
    await user.hover(number());
    expect(await screen.findByRole("button", { name: "Open memory" })).toBeTruthy();
    await user.unhover(number());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open memory" })).toBeNull());
  });

  it("still leads to a memory it could not preview", async () => {
    host.handlers.getMemory = () => {
      throw new Error("offline");
    };
    mount(<Citation n={1} source={cite("a")} />);
    await userEvent.click(number());
    expect(
      await screen.findByText("Couldn’t load a preview.", undefined, { timeout: 8000 }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open memory" })).toBeTruthy();
  }, 10_000);
});

describe("a section page", () => {
  it("reads from what is true now to where it came from", async () => {
    const article = await open();
    expect(within(article).getByRole("heading", { level: 2 }).textContent).toBe("Skill sync");
    expect(
      within(article).getByText(`Taken from 7 memories. Last changed ${formatDay(at)}.`),
    ).toBeTruthy();
    const text = article.textContent ?? "";
    const order = [
      "Taken from 7 memories",
      "Skills stay in step.",
      "Memory x",
      "Implementation",
      "Decisions and reasoning",
      "How it got here",
      "Possibly out of date",
      "Related sections",
      "All 7 memories",
    ].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("says each sentence once and keeps one number per memory", async () => {
    const article = await open();
    expect(within(article).getAllByText(/Skills stay in step\./)).toHaveLength(1);
    // Memory a: the lead, a second statement and the timeline.
    expect(within(article).getAllByRole("button", { name: "Source 1: Memory a" })).toHaveLength(3);
    const time = within(article).getByRole("list", { name: "How it got here" });
    expect(within(time).getAllByRole("listitem")[0]?.textContent).toContain("Replaced");
    // The timeline already tells one of the changes. The other is not lost.
    expect(within(article).queryByText(/previously manual/)).toBeNull();
    expect(within(article).getByText(/Scripts moved/)).toBeTruthy();
  });

  it("leaves out the parts it has nothing for", async () => {
    const article = await open({
      timeline: { items: [], total: 0 },
      impacts: none,
      related: [],
      disputes: none,
      facets: [
        facet("implementation", says("Skills stay in step.", "a"), says("Folders match.", "b")),
        facet("decisions", says("Sync is automatic.", "c")),
      ],
    });
    const headings = within(article)
      .getAllByRole("heading")
      .map((h) => h.textContent);
    expect(headings).toEqual(["Skill sync", "Implementation", "Decisions and reasoning"]);
  });

  it("says when nothing is settled and leads to the check", async () => {
    const article = await open({
      current: 0,
      active: 2,
      lastChanged: null,
      facets: [],
      timeline: { items: [], total: 0 },
      review: { items: [], total: 2, nextOffset: null },
    });
    expect(within(article).getByText(/Nothing here is settled yet/)).toBeTruthy();
    await userEvent.click(within(article).getByRole("button", { name: /2 to check/ }));
    expect(await screen.findByRole("heading", { name: "Review" })).toBeTruthy();
  });

  it("focuses on a subject from the list of memories, and clears it", async () => {
    const user = userEvent.setup();
    const article = await open();
    await user.click(within(article).getByText("All 7 memories"));
    const search = within(article).getByRole("searchbox", { name: "Knowledge subject" });
    view = page({ subject: "folders" });
    await user.type(search, "folders{Enter}");
    expect(called("knowledge").at(-1)?.params.subject).toBe("folders");
    expect(await screen.findByRole("heading", { name: "About “folders”" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "How it got here" })).toBeNull();
    client.clear();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(called("knowledge").at(-1)?.params.subject).toBeUndefined();
  });
});

describe("reading on", () => {
  it("shows earlier changes in place", async () => {
    const user = userEvent.setup();
    const entry = (n: number) => ({ ...cite(`t${n}`), text: `Change ${n}.`, at, replaced: false });
    const article = await open({ timeline: { total: 2, items: [entry(2)] } });
    host.handlers.knowledge = ({ timelineLimit }) =>
      timelineLimit ? page({ timeline: { total: 2, items: [entry(1), entry(2)] } }) : view;
    await user.click(within(article).getByRole("button", { name: "Show earlier changes" }));
    expect(await within(article).findByText(/Change 1\./)).toBeTruthy();
    expect(within(article).queryByRole("button", { name: "Show earlier changes" })).toBeNull();
    expect(document.activeElement?.textContent).toBe("How it got here");
  });

  it("keeps the list and focus while another section loads", async () => {
    const user = userEvent.setup();
    await open();
    let arrive = (_: unknown) => {};
    host.handlers.knowledge = () => new Promise((done) => (arrive = done));
    const sections = within(screen.getByRole("navigation", { name: "Knowledge sections" }));
    const next = sections.getByRole("button", { name: /^Releases/ });
    await user.click(next);
    expect(document.activeElement).toBe(next);
    expect(screen.getByText("Loading knowledge…")).toBeTruthy();
    // Never one section's text under another's name.
    expect(screen.queryByText(/Skills stay in step/)).toBeNull();
    arrive(page({ section: "rel" }));
    expect(await screen.findByRole("article", { name: "Releases" })).toBeTruthy();
    expect(document.activeElement).toBe(next);
  });
});

describe("an earlier wording in the timeline", () => {
  it("previews what it said then, not what the memory says now", async () => {
    const article = await open({
      timeline: {
        total: 2,
        items: [
          { ...cite("e"), text: "SQLite stores jobs.", at: "2026-12-13T09:00:00Z", replaced: true },
          { ...cite("e"), version: 2, text: "PostgreSQL stores jobs.", at, replaced: false },
        ],
      },
    });
    const list = within(within(article).getByRole("list", { name: "How it got here" }));
    const [then, now] = list.getAllByRole("button", { name: /Memory e$/ });
    await userEvent.click(then as HTMLElement);
    expect(list.getByText(`Earlier version, ${formatDay("2026-12-13T09:00:00Z")}`)).toBeTruthy();
    expect(list.queryByText("Body of e.")).toBeNull();
    await userEvent.click(now as HTMLElement);
    expect(await list.findByText("Body of e.")).toBeTruthy();
  });
});

describe("possibly out of date", () => {
  it("shows what changed beside the item", async () => {
    const user = userEvent.setup();
    const article = await open();
    const check = within(article).getByRole("button", { name: "Check Website copy" });
    await user.click(check);
    expect(check.getAttribute("aria-expanded")).toBe("true");
    expect(await within(article).findByText("Body of site.")).toBeTruthy();
    expect(await within(article).findByText("Before new")).toBeTruthy();
    expect(await within(article).findByText("Body of new.")).toBeTruthy();
  });

  it("compares with the version the link was recorded at, where the text differs", async () => {
    const same = "Workers claim one job at a time and report back. ".repeat(12);
    host.handlers.memoryHistory = () =>
      [5, 4, 3, 2, 1].map((version) => ({
        version,
        title: "Engine",
        body: `${same}Wording ${version}.`,
        change: version === 2 ? "evolution" : "revision",
      }));
    host.handlers.getMemory = ({ id }) => ({
      memory: { ...cite(id as string), body: `${same}Wording 5.`, kind: "fact", updatedAt: at },
      links: [],
    });
    const link = {
      source: cite("recovery"),
      target: { id: "engine", title: "Engine", version: 5, type: "memory" },
      relation: "supports",
      review: "Supporting memory changed from v3 to v5",
      since: 3,
      confirm: "5",
    };
    const article = await open({ impacts: { items: [link], total: 1, nextOffset: null } });
    await userEvent.click(within(article).getByRole("button", { name: "Check Memory recovery" }));
    const part = async (name: string) =>
      (await within(article).findByText(name)).parentElement?.textContent;
    await waitFor(async () => expect(await part("Before the change")).toContain("Wording 3."));
    await waitFor(async () => expect(await part("Now")).toContain("Wording 5."));
  });

  it("names a changed file without offering to open it, and takes Still true", async () => {
    const link = {
      source: cite("Checkout"),
      target: {
        id: "C:/shop/prices.ts",
        title: "prices.ts",
        type: "file",
        path: "C:/shop/prices.ts",
      },
      relation: "depends_on",
      review: "A file it relies on changed since it was checked",
      confirm: "abc",
    };
    const article = await open({ impacts: { items: [link], total: 1, nextOffset: null } });
    expect(within(article).getByText(/Raised by “prices.ts”/)).toBeTruthy();
    await userEvent.click(within(article).getByRole("button", { name: /^Check .*Checkout/ }));
    expect(await within(article).findByText("C:/shop/prices.ts")).toBeTruthy();
    expect(within(article).queryByRole("button", { name: "Open what changed" })).toBeNull();
    await userEvent.click(within(article).getByRole("button", { name: /is still true$/ }));
    expect(called("confirmImpact")[0]?.params).toMatchObject({
      target: { id: "C:/shop/prices.ts", type: "file" },
      relation: "depends_on",
      confirm: "abc",
    });
  });

  it("does not call replaced text the current one", async () => {
    const { confirm: _, previous: __, ...rest } = mention;
    host.handlers.getMemory = ({ id }) => ({
      memory: { ...cite(id as string), body: `Body of ${id}.`, kind: "fact", updatedAt: at },
      links: id === "new" ? [{ kind: "supersedes", direction: "in" }] : [],
    });
    const article = await open({
      impacts: { items: [{ ...rest, relation: "used_by" }], total: 1, nextOffset: null },
    });
    await userEvent.click(within(article).getByRole("button", { name: "Check Website copy" }));
    expect(await within(article).findByText("Replaced since")).toBeTruthy();
    expect(within(article).queryByText("Now")).toBeNull();
  });

  it("can be answered in Review too", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Review" }));
    await user.click(await screen.findByRole("button", { name: "Check Website copy" }));
    expect(await screen.findByText("Body of site.")).toBeTruthy();
    host.handlers.confirmImpact = () => {
      view = page({ impacts: none });
      return { confirmed: true };
    };
    await user.click(screen.getByRole("button", { name: "Website copy is still true" }));
    expect(called("confirmImpact")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText(/Still mentions/)).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Review" }));
  });

  it("explains a refused answer even when nothing is left", async () => {
    const article = await open();
    host.handlers.confirmImpact = () => {
      view = page({ impacts: none });
      throw new Error("This item changed since you opened it. Check it again.");
    };
    await userEvent.click(
      within(article).getByRole("button", { name: "Website copy is still true" }),
    );
    await waitFor(() =>
      expect(within(article).queryByRole("button", { name: "Check Website copy" })).toBeNull(),
    );
    expect(within(article).getByRole("alert").textContent).toContain("changed since");
  });

  it("answers for the versions on screen", async () => {
    const user = userEvent.setup();
    const article = await open();
    const button = within(article).getByRole("button", { name: "Website copy is still true" });
    host.handlers.confirmImpact = () => {
      view = page({ impacts: none });
      return { confirmed: true };
    };
    await user.click(button);
    expect(called("confirmImpact")[0]?.params).toEqual({
      project: "p",
      source: { id: "new", version: 2 },
      target: { id: "site", type: "memory" },
      relation: "possible_impact",
      confirm: "4",
      previous: { id: "new", version: 1 },
    });
    expect(await within(article).findByText("Nothing left to check here.")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Possibly out of date");
  });

  it("explains a refused answer and reads the section again", async () => {
    const user = userEvent.setup();
    const article = await open();
    host.handlers.confirmImpact = () => {
      throw new Error("This item changed since you opened it. Check it again.");
    };
    const before = called("knowledge").length;
    await user.click(within(article).getByRole("button", { name: "Website copy is still true" }));
    expect((await within(article).findByRole("alert")).textContent).toContain("changed since");
    await waitFor(() => expect(called("knowledge").length).toBeGreaterThan(before));
  });

  it("offers no answer it cannot save", async () => {
    const { confirm: _, ...gone } = mention;
    const article = await open({ impacts: { items: [gone], total: 1, nextOffset: null } });
    expect(within(article).getByRole("button", { name: "Check Website copy" })).toBeTruthy();
    expect(within(article).queryByRole("button", { name: /still true/ })).toBeNull();
  });

  it("changes nothing in an archived project but still reads", async () => {
    const article = await open({ archived: true });
    expect(within(article).getByRole("button", { name: "Check Website copy" })).toBeTruthy();
    expect(within(article).queryByRole("button", { name: /still true/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("menuitem").map((m) => m.getAttribute("aria-label"))).toEqual([
      "Review",
      "Connections",
      "History",
      "All memories",
    ]);
  });
});

describe("the other views", () => {
  it("opens them from More and comes back to the page", async () => {
    const user = userEvent.setup();
    await open();
    for (const name of ["Connections", "History", "Review"]) {
      await user.click(screen.getByRole("button", { name: "More" }));
      await user.click(screen.getByRole("menuitem", { name }));
      expect(await screen.findByRole("heading", { name })).toBeTruthy();
      const back = screen.getByRole("button", { name: "Back to Skill sync" });
      expect(document.activeElement).toBe(back);
      await user.click(back);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Skill sync" }));
    }
  });

  it("opens the full list and remembers it", async () => {
    const user = userEvent.setup();
    const article = await open();
    await user.click(within(article).getByText("All 7 memories"));
    await user.click(within(article).getByRole("button", { name: "Open list" }));
    expect(await screen.findByRole("searchbox", { name: "Search records" })).toBeTruthy();
    cleanup();
    mount(<Knowledge project="p" rows={[]} go={() => {}} />);
    expect(await screen.findByRole("searchbox", { name: "Search records" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Skill sync" }));
    expect(await screen.findByRole("article", { name: "Skill sync" })).toBeTruthy();
  });
});
