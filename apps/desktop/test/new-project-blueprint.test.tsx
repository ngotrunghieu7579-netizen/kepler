import type { ProjectSummary } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { ProjectsSheet } from "../src/renderer/src/sheets/ProjectsSheet";
import {
  agentPrompt,
  blueprintProblem,
  developerStarter,
  draftTopic,
  parseProposal,
  toBlueprint,
} from "../src/renderer/src/sheets/projects/blueprint";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import {
  type AppState,
  initialState,
  NEW_PROJECT,
  useAppState,
} from "../src/renderer/src/state/app-state";

const created: ProjectSummary = {
  id: "p-new",
  slug: "garden",
  name: "Garden",
  description: "",
  color: "slate-blue",
  surface: "folder",
  briefWith: [],
  archived: false,
  createdBy: "user",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  paths: [],
  memoryCount: 0,
};

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;
function renderNew() {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider
        initial={{ ...initialState(true, false), sheet: "projects", sheetTarget: NEW_PROJECT }}
      >
        <ProjectsSheet />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}
const createCalls = () => host.calls.filter((c) => c.method === "createProject");

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
  host.handlers = {
    listProjects: () => [],
    listMemoryRows: () => [],
    listSessionRows: () => [],
    createProject: (p) => ({ ...created, name: p.name as string }),
    getProject: () => ({ project: created, paths: [], pinned: [], documents: [] }),
  };
});
afterEach(cleanup);

describe("blueprint helpers", () => {
  it("offers the developer areas as editable suggestions with unique names", () => {
    const starter = developerStarter();
    expect(starter.map((t) => t.name)).toEqual([
      "Product",
      "Frontend",
      "Backend",
      "Infrastructure",
      "Development Workflow",
    ]);
    expect(blueprintProblem(starter)).toBeNull();
  });

  it("names what would stop the host: empty, repeated, too deep", () => {
    expect(blueprintProblem([draftTopic("")])).toContain("needs a name");
    expect(
      blueprintProblem([
        draftTopic("Frontend", [draftTopic("Testing")]),
        draftTopic("Backend", [draftTopic("testing")]),
      ]),
    ).toContain("“Testing” and “testing”");
    expect(blueprintProblem([draftTopic("Front-end"), draftTopic("Frontend")])).toContain(
      "name the same topic",
    );
    let deep = draftTopic("L6");
    for (let i = 5; i >= 1; i--) deep = draftTopic(`L${i}`, [deep]);
    expect(blueprintProblem([deep])).toContain("levels deep");
  });

  it("reads an agent's reply around its JSON, and refuses one with none", () => {
    const reply = [
      "Here is my proposal after reading the repo:",
      "```json",
      '{ "topics": [ { "name": "Engine", "children": [ { "name": "Physics" }, "Rendering" ] }, { "title": "Tooling", "subtopics": [ { "name": "CI" } ] } ] }',
      "```",
      "Let me know.",
    ].join("\n");
    const parsed = parseProposal(reply);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(toBlueprint(parsed.topics)).toEqual([
      { name: "Engine", children: [{ name: "Physics" }, { name: "Rendering" }] },
      { name: "Tooling", children: [{ name: "CI" }] },
    ]);
    expect(parseProposal("no json here")).toHaveProperty("error");
    expect(parseProposal("```json\n{ nope }\n```")).toHaveProperty("error");
    expect(parseProposal('{"topics": []}')).toHaveProperty("error");
  });

  it("asks the agent to inspect the repository read only and to create nothing", () => {
    const prompt = agentPrompt({
      name: "Garden",
      description: "A plant tracker",
      repository: "C:\\code\\garden",
    });
    expect(prompt).toContain("Project name: Garden");
    expect(prompt).toContain("Repository: C:\\code\\garden");
    expect(prompt).toContain("read only");
    expect(prompt).toContain("Don't create the project");
    expect(agentPrompt({ name: "Garden", description: "", repository: "" })).not.toContain(
      "Repository:",
    );
  });
});

describe("New project with starting topics", () => {
  it("creates a blank project as before and opens it at Knowledge", async () => {
    const user = userEvent.setup();
    renderNew();
    await user.type(await screen.findByLabelText("Name"), "Garden");
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(createCalls()[0]?.params).not.toHaveProperty("blueprint");
    await waitFor(() =>
      expect(shown()).toMatchObject({
        sheet: "projects",
        sheetTarget: "p-new",
        projectTab: "knowledge",
      }),
    );
    const knowledge = await screen.findByRole("tab", { name: "Knowledge" });
    expect(knowledge.getAttribute("aria-selected")).toBe("true");
  });

  it("sends the developer starter as the person edited it, nested topics included", async () => {
    const user = userEvent.setup();
    renderNew();
    await user.type(await screen.findByLabelText("Name"), "Garden");
    await user.click(screen.getByRole("button", { name: "Developer starter" }));
    await user.click(screen.getByRole("button", { name: "Remove Infrastructure" }));
    await user.click(screen.getByRole("button", { name: "Add subtopic under API" }));
    // Enter in a topic field must not create the project.
    await user.keyboard("Webhooks{Enter}");
    expect(createCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    const blueprint = createCalls()[0]?.params.blueprint as { name: string }[];
    expect(blueprint.map((t) => t.name)).toEqual([
      "Product",
      "Frontend",
      "Backend",
      "Development Workflow",
    ]);
    expect(blueprint[2]).toEqual({
      name: "Backend",
      children: [
        { name: "API", children: [{ name: "Webhooks" }] },
        { name: "Data model" },
        { name: "Auth" },
      ],
    });
  });

  it("keeps Create off while two topics share a name", async () => {
    const user = userEvent.setup();
    renderNew();
    await user.type(await screen.findByLabelText("Name"), "Garden");
    await user.click(screen.getByRole("button", { name: "Developer starter" }));
    await user.click(screen.getByRole("button", { name: "Add topic" }));
    await user.keyboard("backend");
    expect((await screen.findByRole("alert")).textContent).toContain("name the same topic");
    const createButton = screen.getByRole("button", {
      name: "Create project",
    }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
  });

  it("copies a prompt, checks the pasted proposal, and applies it only on Create", async () => {
    const user = userEvent.setup();
    renderNew();
    await user.type(await screen.findByLabelText("Name"), "Garden");
    await user.click(screen.getByRole("button", { name: "From your agent" }));
    await user.type(screen.getByLabelText(/Repository folder/), "C:\\code\\garden");
    await user.click(screen.getByRole("button", { name: "Copy prompt for your agent" }));
    expect(await navigator.clipboard.readText()).toContain("Repository: C:\\code\\garden");

    const paste = screen.getByLabelText("Agent’s reply");
    await user.click(paste);
    await user.paste(
      '```json\n{"topics":[{"name":"Plants","children":[{"name":"Watering"}]}]}\n```',
    );
    // Pasted but not checked: Create waits, so a proposal is never dropped without a word.
    expect(
      (screen.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Check proposal" }));
    expect(await screen.findByDisplayValue("Watering")).toBeTruthy();
    expect(createCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(createCalls()[0]?.params.blueprint).toEqual([
      { name: "Plants", children: [{ name: "Watering" }] },
    ]);
  });

  it("says plainly when the pasted reply is not a proposal", async () => {
    const user = userEvent.setup();
    renderNew();
    await user.click(await screen.findByRole("button", { name: "From your agent" }));
    await user.click(screen.getByLabelText("Agent’s reply"));
    await user.paste("Sorry, I couldn't read the repository.");
    await user.click(screen.getByRole("button", { name: "Check proposal" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No proposal found");
  });
});
