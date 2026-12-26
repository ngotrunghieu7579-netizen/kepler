import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { IconPicker } from "../src/renderer/src/components/IconPicker";
import { ProjectsIcon } from "../src/renderer/src/components/icons";
import { Glyph, PROJECT_ICON_NAMES, ProjectIcon } from "../src/renderer/src/components/ProjectIcon";
import { useUndo } from "../src/renderer/src/data/undo";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call } }));

const project = { id: "p1", color: "deep-ocean", surface: "book", name: "Atlas" } as const;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  call.mockReset();
});

it("keeps all 40 saved symbols distinct as Mac outlines and falls back to the open folder", () => {
  vi.stubGlobal("kepler", { platform: "darwin" });
  const { container } = render(
    <>
      {PROJECT_ICON_NAMES.map((name) => (
        <Glyph key={name} name={name} />
      ))}
      <Glyph name="legacy" />
      <ProjectsIcon />
    </>,
  );
  const icons = Array.from(container.querySelectorAll("svg"));
  expect(icons).toHaveLength(42);
  expect(
    icons.every(
      (icon) =>
        icon.getAttribute("fill") === "none" &&
        icon.getAttribute("stroke") === "currentColor" &&
        Number(icon.getAttribute("stroke-width")) === 1.875,
    ),
  ).toBe(true);
  expect(new Set(icons.slice(0, 40).map((icon) => icon.innerHTML)).size).toBe(40);
  expect(icons[40]?.innerHTML).toBe(icons[0]?.innerHTML);
});

it("keeps filled projects in their saved colour and 1.4px navigation strokes on Windows", () => {
  vi.stubGlobal("kepler", { platform: "win32" });
  const { container } = render(
    <>
      <ProjectIcon project={project} />
      <ProjectsIcon />
    </>,
  );
  expect(screen.getByTitle("Atlas").style.color).toBe("var(--ramp-deep-ocean-icon)");
  expect(screen.getByTitle("Atlas").querySelector("svg")?.hasAttribute("stroke")).toBe(false);
  expect(Number(container.querySelector("svg[stroke]")?.getAttribute("stroke-width"))).toBeCloseTo(
    2.1,
  );
});

function Undo() {
  const { undoLast } = useUndo();
  return (
    <button type="button" onClick={undoLast}>
      Undo
    </button>
  );
}

it("lets one Mac project reveal its original blue, hide it, and undo locally without rewriting the legacy colour", async () => {
  vi.stubGlobal("kepler", { platform: "darwin" });
  const user = userEvent.setup();
  call.mockResolvedValue({ project });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectIcon project={project} />
      <ProjectIcon project={{ ...project, id: "p2", name: "Beta" }} />
      <IconPicker project={project} anchor={document.body} onClose={() => {}} />
      <Undo />
    </QueryClientProvider>,
  );
  const atlas = screen.getByTitle("Atlas");
  expect(atlas.style.color).toBe("inherit");
  await user.click(screen.getByRole("button", { name: "Blue" }));
  await waitFor(() => expect(atlas.style.color).toBe("var(--ramp-deep-ocean-icon)"));
  expect(screen.getByTitle("Beta").style.color).toBe("inherit");
  await user.click(screen.getByRole("button", { name: "No colour" }));
  await waitFor(() => expect(atlas.style.color).toBe("inherit"));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(atlas.style.color).toBe("var(--ramp-deep-ocean-icon)"));
  expect(call.mock.calls.every(([method]) => method === "getProject")).toBe(true);
});

it("keeps a Mac symbol-only edit neutral and resets both saved fields and visibility", async () => {
  vi.stubGlobal("kepler", { platform: "darwin" });
  const user = userEvent.setup();
  let current = { ...project };
  call.mockImplementation(async (method, { project: id, ...fields }) => {
    expect(id).toBe(project.id);
    if (method === "getProject") return { project: current };
    current = { ...current, ...fields };
    return current;
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectIcon project={project} />
      <IconPicker project={project} anchor={document.body} onClose={() => {}} />
    </QueryClientProvider>,
  );
  const choose = (name: string) => user.click(screen.getByRole("button", { name }));
  await choose("orbit");
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("updateProject", { project: "p1", surface: "orbit" }),
  );
  expect(screen.getByTitle("Atlas").style.color).toBe("inherit");
  await choose("Pink");
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("updateProject", { project: "p1", color: "plum" }),
  );
  await choose("Reset");
  await waitFor(() => expect(current).toEqual(project));
  expect(screen.getByTitle("Atlas").style.color).toBe("inherit");
  expect(screen.getByRole("button", { name: "No colour" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
});
