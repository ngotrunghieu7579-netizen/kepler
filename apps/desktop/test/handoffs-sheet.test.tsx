import type { HandoffRequest } from "@kepler/backend/protocol";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createQueryClient } from "../src/renderer/src/data/queries";
import { date, relativeTime } from "../src/renderer/src/sheets/handoffs/api";
import { HandoffsSheet } from "../src/renderer/src/sheets/handoffs/HandoffsSheet";
import { Permissions } from "../src/renderer/src/sheets/handoffs/Permissions";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

const host = vi.hoisted(() => vi.fn<(params: HandoffRequest) => unknown>());
vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: HandoffRequest & { include_archived?: boolean }) => {
      if (method === "listMemoryRows") return [];
      if (method === "listSkills") return { skills: [], nextOffset: null };
      if (method === "listProjects")
        return [
          { id: "p", name: "Garden", memoryCount: 3, color: "sage" },
          ...(params.include_archived ? [{ id: "old", name: "Shed", archived: true }] : []),
        ];
      return host(params);
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));
afterEach(() => {
  cleanup();
  host.mockReset();
  vi.unstubAllGlobals();
});
function show(settings = false, target: string | null = "a") {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <AppStateProvider
        initial={{
          ...initialState(true, true),
          sheet: "handoffs",
          sheetTarget: target ?? undefined,
        }}
      >
        {settings ? <Permissions /> : <HandoffsSheet />}
      </AppStateProvider>
    </QueryClientProvider>,
  );
  return client;
}
/** Create successor sits in the actions menu; Edit is a button. */
async function start(action: "Edit" | "Create successor") {
  if (action === "Create successor") {
    await userEvent.click(await screen.findByRole("button", { name: "Handoff actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: action }));
  } else await userEvent.click(await screen.findByRole("button", { name: action }));
}
const active = {
  id: "a",
  title: "Plan beds",
  status: "in_progress",
  revision: 2,
  claimant: { agent: "You", connection: "desktop" },
  origin: { agent: "Editor" },
  tasks: [],
  total: 0,
  ownsClaim: false,
};
it.each([
  ["Edit", "New note", "New note"],
  ["Edit", "  ", null],
  ["Create successor", "", undefined],
  ["Create successor", "Next phase", "Next phase"],
] as const)(
  "saves the correct continuation note for %s with input '%s'",
  async (action, value, expected) => {
    const successor = action === "Create successor";
    const item = {
      ...active,
      objective: "Plant seeds",
      continuation_prompt: "Old note",
      status: successor ? "open" : "draft",
    };
    host.mockImplementation((p) =>
      p.action === "list" ? { items: [item], total: 1, next_offset: null } : item,
    );
    show();
    await start(action);
    const note = screen.getByLabelText<HTMLTextAreaElement>("Note for the next agent");
    expect(note.value).toBe(successor ? "" : "Old note");
    fireEvent.change(note, { target: { value } });
    fireEvent.click(
      screen.getByRole("button", { name: successor ? "Publish successor" : "Save changes" }),
    );
    await waitFor(() => {
      const write = host.mock.calls.find(
        ([p]) => p.action === (successor ? "create" : "update"),
      )?.[0];
      if (write?.action === "create") expect(write.input.continuation_prompt).toBe(expected);
      else if (write?.action === "update")
        expect(write.input.patch.continuation_prompt).toBe(expected);
      else throw Error("Waiting for save");
    });
  },
);

it.each(["Edit", "Create successor"] as const)(
  "keeps unsaved changes after a list reorder during %s",
  async (action) => {
    const first = { ...active, status: action === "Edit" ? "draft" : "open" };
    let items = [first];
    host.mockImplementation((p) =>
      p.action === "list" ? { items, total: items.length, next_offset: null } : first,
    );
    const client = show();
    await start(action);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Unsaved changes" } });
    items = [{ ...first, id: "b", title: "Newer entry" }, first];
    await client.invalidateQueries({ queryKey: ["handoffs"] });
    expect(screen.queryByText("Newer entry")).toBeNull();
    expect(screen.getByDisplayValue("Unsaved changes")).toBeTruthy();
  },
);
it("offers an open handoff's prompt first, with no Claim, and edits it directly", async () => {
  const item = {
    ...active,
    status: "open",
    claimant: null,
    ownsClaim: false,
    tasks: [{ id: "t", text: "Sow", done: false }],
    total: 1,
  };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [item], total: 1, next_offset: null } : item,
  );
  show();
  expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
  expect(screen.getAllByText("Waiting for an agent").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Release" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Sow" }));
  await waitFor(() =>
    expect(host.mock.calls.map(([p]) => p)).toContainEqual({
      action: "update",
      input: expect.objectContaining({
        id: "a",
        expected_version: 2,
        patch: { tasks: [{ id: "t", text: "Sow", done: true }] },
      }),
    }),
  );
});
it("leaves work an agent has started to that agent", async () => {
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [active], total: 1, next_offset: null } : active,
  );
  show();
  expect(await screen.findByRole("button", { name: "Force release" })).toBeTruthy();
  for (const name of ["Edit", "Complete", "Handoff actions", "Archive"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});
it("shows an archived project restriction and allows revocation", async () => {
  const connection = {
    name: "Editor",
    id: "12345678",
    all: false,
    general: false,
    projects: ["old"],
    grants: [],
  };
  host.mockImplementation((p) =>
    p.action === "policy"
      ? { connections: [connection], hours: 24, restricted: true, revision: "test" }
      : [],
  );
  show(true);
  const rule = await screen.findByLabelText<HTMLTextAreaElement>("Agent startup rule");
  expect(rule.readOnly).toBe(true);
  expect(rule.value).toContain("memory_briefing");
  expect(rule.value).not.toContain("handoff_create");
  fireEvent.click(await screen.findByText(/Editor .*Shed \(archived\)/));
  const checkbox = screen.getByLabelText("Shed (archived)") as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  expect(screen.getByText(/Editor .*No access/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save permissions" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Save permissions"));
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "savePolicy",
        input: expect.objectContaining({ connections: [{ ...connection, projects: [] }] }),
      }),
    ),
  );
});
it("shows loading, failure, retry and an empty list", async () => {
  let reject: (e: Error) => void = () => {};
  const pending = new Promise((_, fail) => {
    reject = fail;
  });
  host.mockReturnValueOnce(pending).mockReturnValue({ items: [], total: 0, next_offset: null });
  show(false, null);
  expect(screen.getByText("Loading handoffs…")).toBeTruthy();
  reject(Error("Cannot read this store"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(/No handoffs yet/)).toBeTruthy();
});
it("keeps inaccessible memory bodies out of the reader and requests the selected scope", async () => {
  const d = {
    id: "a",
    title: "Plan beds",
    objective: "Choose plants",
    status: "open",
    origin: { agent: "Author", platform: "Other" },
    resources: [{ type: "memory", id: "m", state: "unavailable" }],
    memories: ["m"],
    tasks: [],
    attachment_ids: [],
    total: 0,
    revision: 1,
  };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [d], total: 1, next_offset: null } : d,
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Context" }));
  expect(await screen.findByText("Unavailable memory")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Read" })).toBeNull();
  cleanup();
  show(false, null);
  const picker = await screen.findByRole("button", { name: "Handoff filters" });
  const chooseProject = (name: string) => {
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("menuitem", { name: "Project" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({ action: "list", input: expect.objectContaining({ limit: 30 }) }),
    ),
  );
  const initial = host.mock.calls.find(([p]) => p.action === "list")?.[0].input;
  expect(initial).not.toHaveProperty("general");
  expect(initial).not.toHaveProperty("project");
  chooseProject("Garden");
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({ action: "list", input: expect.objectContaining({ project: "p" }) }),
    ),
  );
  chooseProject("General");
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "list",
        input: expect.objectContaining({ general: true }),
      }),
    ),
  );
});
it("warns before restricting a connection and defaults the confirmation to Cancel", async () => {
  host.mockImplementation((p) =>
    p.action === "policy"
      ? {
          hours: 24,
          connections: [
            { name: "Editor", all: true, projects: [], general: true, grants: [], id: "12345678" },
          ],
          restricted: false,
          revision: "test",
        }
      : [],
  );
  show(true);
  fireEvent.click(await screen.findByText(/Editor \/ 12345678/));
  fireEvent.click(screen.getByLabelText("All projects and General"));
  fireEvent.click(screen.getByLabelText("Garden"));
  fireEvent.click(screen.getByRole("button", { name: "Save permissions" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("reconnect");
  expect(document.activeElement).toBe(within(dialog).getByText("Cancel"));
  fireEvent.click(within(dialog).getByText("Save permissions"));
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "savePolicy",
        input: expect.objectContaining({
          connections: [expect.objectContaining({ projects: ["p"], general: false, all: false })],
        }),
      }),
    ),
  );
});

it("shares live PR data across independent links and keeps status separate from work progress", async () => {
  const pull = {
    repo: "owner/repo",
    number: "37",
    href: "https://github.com/owner/repo/pull/37",
    index: 0,
  };
  const d = {
    ...active,
    project_id: "p",
    status: "open",
    pulls: [pull],
    pull_requests: [pull.href],
    tasks: [{ id: "t", text: "Check focus", done: false }],
    total: 1,
    done: 0,
  };
  host.mockImplementation((p) =>
    p.action === "list"
      ? {
          items: [d],
          total: 1,
          next_offset: null,
          counts: [{ project_id: "p", count: 1, status: "open" }],
        }
      : p.action === "pullStatus"
        ? { state: "merged", title: "Improve keyboard access" }
        : d,
  );
  show();
  await waitFor(() =>
    expect(screen.getAllByRole("link", { name: /#37 .*Merged/ })).toHaveLength(1),
  );
  expect(screen.getByText("0 of 1")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Code" }));
  const detail = screen.getByText("Improve keyboard access").closest("a");
  expect(detail?.getAttribute("href")).toBe(pull.href);
  expect(detail?.getAttribute("target")).toBe("_blank");
  expect(host.mock.calls.filter(([p]) => p.action === "pullStatus")).toHaveLength(1);
  expect(screen.queryByRole("navigation", { name: "Filter by status" })).toBeNull();
});
it("saves the desktop GitHub preference without changing connection permissions", async () => {
  const policy = { hours: 24, restricted: false, revision: "v1", connections: [] };
  host.mockImplementation((p) => (p.action === "policy" ? policy : []));
  show(true);
  fireEvent.click(await screen.findByRole("checkbox", { name: /Refresh public PR status/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save permissions" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Save permissions"));
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith({
      action: "savePolicy",
      input: { ...policy, github: false },
    }),
  );
});
it("accepts PR links in the handoff editor without fetching them before saving", async () => {
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [], total: 0, next_offset: null } : { id: "x" },
  );
  show(false, null);
  fireEvent.click(await screen.findByRole("button", { name: "New handoff" }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Review changes" } });
  fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "Check focus" } });
  fireEvent.click(screen.getByText("Pull requests"));
  fireEvent.change(screen.getByLabelText("Pull requests"), {
    target: { value: "owner/repo#1\nowner/repo#2" },
  });
  expect(host.mock.calls.some(([p]) => p.action === "pullStatus")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        input: expect.objectContaining({ pull_requests: ["owner/repo#1", "owner/repo#2"] }),
      }),
    ),
  );
});

it("hides finished work without changing task counts or sending a write", async () => {
  const d = {
    ...active,
    status: "open",
    done: 1,
    total: 2,
    tasks: [
      { id: "1", text: "Done task", done: true },
      { id: "2", text: "Next task", done: false },
    ],
    next_steps: ["Check results"],
  };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [d], total: 1, next_offset: null } : d,
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Hide completed" }));
  expect(screen.queryByText("Done task")).toBeNull();
  expect(screen.getByText("Next task")).toBeTruthy();
  expect(screen.getByText("1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show completed" }));
  expect(screen.getByText("Done task")).toBeTruthy();
  expect(host.mock.calls.every(([p]) => p.action === "get" || p.action === "list")).toBe(true);
});
it("keeps file paths, commit notes and outstanding checks accessible", async () => {
  const d = {
    ...active,
    status: "open",
    branch: "work",
    commits: ["d123abc — Fix list", "Notes without a hash"],
    files: [{ path: "src/Reader.tsx", change: "modified" }],
    unverified: ["Keyboard test"],
    tests: [{ name: "Components", result: "passed" }],
  };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [d], total: 1, next_offset: null } : d,
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Code" }));
  expect(screen.getByTitle("src/Reader.tsx").textContent).toBe("src/Reader.tsx");
  expect(screen.getByText("d123abc").textContent).toBe("d123abc");
  expect(screen.getByText("Notes without a hash")).toBeTruthy();
  expect(screen.getByText("Keyboard test")).toBeTruthy();
  expect(screen.getByText("Components")).toBeTruthy();
  cleanup();
  show(false, null);
  const search = screen.getByRole("searchbox", { name: "Search handoffs" });
  fireEvent.change(search, { target: { value: "Work" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect((search as HTMLInputElement).value).toBe("");
  expect(document.activeElement).toBe(search);
});

it("keeps the project scope and preserves all task fields when working from a filtered list", async () => {
  const tasks = [
    { id: "a", text: "Review editor", done: true, details: "Verified on Windows." },
    {
      id: "b",
      text: "Check keyboard focus",
      done: false,
      details: "Use Escape after opening the file.",
      verify: "Enter should reopen it.",
    },
  ];
  const d = { ...active, status: "draft", tasks, total: 2, done: 1 };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [d], total: 1, next_offset: null } : d,
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Tasks" }));
  expect(screen.queryByRole("navigation", { name: "Filter by project" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Remaining 1/ }));
  expect(screen.queryByText("Review editor")).toBeNull();
  expect(screen.getByText("Enter should reopen it.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check keyboard focus" }));
  expect(
    screen.getByRole("button", { name: "Check keyboard focus" }).getAttribute("aria-expanded"),
  ).toBe("false");
  expect(host.mock.calls.every(([p]) => p.action === "get" || p.action === "list")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Check keyboard focus" }));
  await waitFor(() =>
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "update",
        input: expect.objectContaining({
          patch: { tasks: [tasks[0], { ...tasks[1], done: true }] },
        }),
      }),
    ),
  );
});

it("separates creator and claimant, handles missing timestamps and respects the server deadline", async () => {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60000).toISOString();
  const d = {
    ...active,
    origin: { agent: "Claude", platform: "Editor" },
    claimant: { agent: "Codex" },
    activity_at: ago(12),
    updated_at: ago(12),
    created_at: ago(60),
    takeover_available_at: ago(-30),
  };
  host.mockImplementation((p) => (p.action === "list" ? { items: [d] } : d));
  const client = show();
  const author = await screen.findByText(/Created by/);
  expect(author.textContent).toContain("Claude");
  expect(screen.getByText(/Claimed by/).textContent).toContain("Codex");
  expect(screen.getByText("Updated 12m ago").title).toContain(date(d.updated_at));
  expect(screen.getByText("Last active 12m ago")).toBeTruthy();
  expect(screen.getByText("Takeover in 30m").title).toContain(date(d.takeover_available_at));
  expect(relativeTime(ago(-0.25), now)).toEqual("now");
  expect(relativeTime(ago(-0.25), now, "deadline")).toEqual("in <1m");
  host.mockImplementation((p) =>
    p.action === "list"
      ? { items: [d] }
      : { ...d, takeover_available_at: ago(1), activity_at: null, claimant: null },
  );
  await client.invalidateQueries({ queryKey: ["handoffs"] });
  expect(await screen.findByText("Takeover available")).toBeTruthy();
  expect(screen.getByText(/Claimed by/).textContent).toContain("Unknown agent");
  expect(screen.getByText("Activity unknown")).toBeTruthy();
  expect(screen.queryByText(/Invalid Date/)).toBeNull();
  expect(screen.getByRole("button", { name: "Force release" })).toBeTruthy();
});
it.each(["open", "draft", "completed", "archived"])(
  "shows availability and actions for %s",
  async (status) => {
    const d = { ...active, status, origin: undefined, claimant: null, attachment_ids: [] };
    host.mockImplementation((p) => (p.action === "list" ? { items: [d] } : d));
    show();
    await screen.findByRole("heading", { name: d.title });
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(!!screen.queryByRole("button", { name: "Complete" })).toBe(status === "open");
    expect(!!screen.queryByRole("button", { name: "Publish" })).toBe(status === "draft");
    expect(!!screen.queryByRole("button", { name: "Delete forever" })).toBe(status === "archived");
    expect(screen.queryByText(/Claimed by|Invalid Date/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Supporting evidence" })).toBeNull();
  },
);
it("limits a 300-task overview to the next unfinished tasks and focuses the full Tasks section", async () => {
  const tasks = Array.from({ length: 300 }, (_, i) => ({
    id: String(i),
    text: `Step ${i}`,
    done: i < 294,
  }));
  const d = {
    ...active,
    title: "Long title ".repeat(20).trim(),
    objective: "Check the report",
    next_steps: ["Review the tables"],
    summary: "Wrote the introduction",
    total: 300,
    done: 294,
    tasks,
  };
  host.mockImplementation((p) => (p.action === "list" ? { items: [d] } : d));
  show();
  await screen.findByRole("heading", { name: d.title });
  expect(screen.getAllByRole("heading", { level: 3 }).map((el) => el.textContent)).toEqual([
    "Objective",
    "Next steps",
    "Tasks",
    "Work so far",
    "Who has it",
    "Progress",
    "Details",
  ]);
  expect(screen.getAllByRole("checkbox").map((el) => el.getAttribute("aria-label"))).toEqual(
    tasks.slice(294, 299).map((t) => t.text),
  );
  expect(screen.getByText("294 of 300")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "View all 300 tasks" }));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Tasks");
  expect(screen.getByRole("region", { name: "Task list" }).querySelectorAll("input")).toHaveLength(
    300,
  );
  expect(
    screen
      .getByRole("region", { name: "Task list" })
      .querySelector("input")
      ?.getAttribute("aria-label"),
  ).toBe("Step 294");
  expect(screen.getByText("Step 299")).toBeTruthy();
});
it("defers supporting evidence, bounds reads, handles missing permissions and focuses the full tab", async () => {
  let intersect: () => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = () => cb([{ isIntersecting: true }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const d = {
    ...active,
    attachment_ids: ["large", "linked", "missing", "other"],
    attachment_count: 4,
  };
  const reads: string[] = [];
  host.mockImplementation((p) => {
    if (p.action === "list") return { items: [d] };
    if (p.action !== "attachment_get") return d;
    const id = p.input.attachment_id;
    reads.push(id);
    expect(p.input.length).toBeUndefined();
    return {
      id,
      filename: `${id}.png`,
      mime: "image/png",
      kind: id === "linked" ? "local" : "managed",
      size: id === "linked" ? null : 1024 * 1024 * 10,
      state: id === "linked" ? "approval" : id === "missing" ? "missing" : "available",
      created_at: new Date().toISOString(),
    };
  });
  show();
  const region = within(await screen.findByRole("region", { name: "Supporting evidence" }));
  expect(reads).toEqual([]);
  act(intersect);
  expect(await region.findByText("large.png")).toBeTruthy();
  expect(region.getByText(/Needs approval/)).toBeTruthy();
  expect(region.getByText(/File missing/)).toBeTruthy();
  expect(region.queryByRole("button", { name: "Preview linked.png" })).toBeNull();
  expect(reads).toEqual(["large", "linked", "missing"]);
  fireEvent.click(region.getByRole("button", { name: "View all 4 attachments" }));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Context");
  expect(await screen.findByText("other.png")).toBeTruthy();
  expect(
    host.mock.calls.some(([p]) => p.action === "attachment_get" && p.input.length !== undefined),
  ).toBe(false);
});
it("removes stale attachment metadata on denied refresh and never loads an unsupported file", async () => {
  const d = { ...active, attachment_ids: ["e"], attachment_count: 1 };
  let rejected = false;
  host.mockImplementation((p) => {
    if (p.action === "list") return { items: [d] };
    if (p.action !== "attachment_get") return d;
    if (rejected) throw new Error("Private path");
    return {
      id: "e",
      filename: "report.bin",
      mime: "application/octet-stream",
      size: 2,
      kind: "managed",
      state: "available",
      created_at: new Date().toISOString(),
    };
  });
  const client = show();
  expect(await screen.findByText("Preview unavailable for this format.")).toBeTruthy();
  expect(screen.getByText("report.bin")).toBeTruthy();
  rejected = true;
  await client.invalidateQueries({ queryKey: ["handoffs", "attachment_get"] });
  expect(await screen.findByText("Attachment unavailable")).toBeTruthy();
  expect(screen.queryByText(/Private path|report.bin/)).toBeNull();
  expect(
    host.mock.calls.some(([p]) => p.action === "attachment_get" && p.input.length !== undefined),
  ).toBe(false);
});
it("hides an open memory when a refresh marks the resource unavailable", async () => {
  let allowed = true;
  const d = { ...active, memories: ["m"] };
  host.mockImplementation((p) =>
    p.action === "list"
      ? { items: [d] }
      : p.action === "get"
        ? {
            ...d,
            resources: [{ id: "m", type: "memory", state: allowed ? "current" : "unavailable" }],
          }
        : { memory: { body: "Approved copy" } },
  );
  const client = show();
  fireEvent.click(await screen.findByRole("button", { name: "Context" }));
  fireEvent.click(screen.getByRole("button", { name: "Read" }));
  expect(await screen.findByText("Approved copy")).toBeTruthy();
  allowed = false;
  await client.invalidateQueries({ queryKey: ["handoffs"] });
  await waitFor(() => expect(screen.queryByText("Approved copy")).toBeNull());
  expect(screen.queryByRole("button", { name: "Read" })).toBeNull();
});

it("closes a linked preview when permission is revoked and keeps it closed when access returns", async () => {
  const d = { ...active, attachment_ids: ["local"], attachment_count: 1 };
  let allowed = true;
  const data = "Local evidence";
  host.mockImplementation((p) => {
    if (p.action === "list") return { items: [d] };
    if (p.action !== "attachment_get") return d;
    const meta = {
      id: "local",
      filename: "build.log",
      mime: "text/plain",
      kind: "local",
      created_at: new Date().toISOString(),
    };
    return allowed
      ? {
          ...meta,
          state: "available",
          size: data.length,
          ...(p.input.length ? { offset: 0, data: btoa(data) } : {}),
        }
      : { ...meta, state: "approval", size: null };
  });
  const proto = HTMLDialogElement.prototype;
  proto.showModal = function () {
    this.open = true;
  };
  proto.close = function () {
    this.open = false;
  };
  try {
    const client = show();
    fireEvent.click(await screen.findByRole("button", { name: "Preview build.log" }));
    expect(await screen.findByText(data)).toBeTruthy();
    allowed = false;
    await client.invalidateQueries({ queryKey: ["handoffs", "attachment_get"] });
    expect(await screen.findByText(/Needs approval/)).toBeTruthy();
    expect(screen.queryByText(data)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    allowed = true;
    await client.invalidateQueries({ queryKey: ["handoffs", "attachment_get"] });
    expect(await screen.findByRole("button", { name: "Preview build.log" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    cleanup();
    Reflect.deleteProperty(proto, "showModal");
    Reflect.deleteProperty(proto, "close");
  }
});

it("starts with what to recheck, and says nothing when all is well", async () => {
  const item = { ...active, status: "open", objective: "Plant seeds" };
  const recheck = {
    instruction: "For agents",
    items: [
      {
        cause: "disagreement",
        text: "“Use tabs” disagrees with “Use spaces”. Ask the user which holds.",
        memories: [
          { id: "m1", title: "Use tabs", saved_by: "user" },
          { id: "m2", title: "Use spaces", saved_by: "codex", session: { id: "s", title: "Lint" } },
        ],
      },
    ],
  };
  let shown: object = { ...item, recheck };
  host.mockImplementation((p) =>
    p.action === "list" ? { items: [item], total: 1, next_offset: null } : shown,
  );
  const client = show();
  const section = await screen.findByRole("region", { name: "Check before continuing" });
  expect(section.textContent).toContain("Use tabs, saved by you");
  expect(section.textContent).toContain("Use spaces, saved by Codex in “Lint”");
  const objective = screen.getByRole("heading", { name: "Objective" });
  expect(section.compareDocumentPosition(objective)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  shown = item;
  await client.invalidateQueries({ queryKey: ["handoffs"] });
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Check before continuing" })).toBeNull(),
  );
});
