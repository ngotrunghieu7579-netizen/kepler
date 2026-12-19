// The 3D space is no longer mounted, so with or without WebGL the app opens on All projects.
// jsdom has no WebGL; the check is stubbed anyway in case something still asks.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
const webgl = vi.hoisted(() => ({ available: false }));

vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));
vi.mock("../src/renderer/src/space/webgl", () => ({
  isWebGLAvailable: () => webgl.available,
}));

import { App } from "../src/renderer/src/App";

function answer(method: string): Promise<unknown> {
  switch (method) {
    case "listMemoryRows":
      return Promise.resolve([]);
    case "countAll":
      return Promise.resolve({ memories: 0, sessions: 0, projects: 0 });
    case "jobStatus":
      return Promise.resolve({
        waiting: 0,
        running: 0,
        failed: 0,
        waitingForClaude: 0,
        paused: false,
        claudeCode: "connected",
        claudeDesktop: "connected",
      });
    default:
      // Anything else (the Settings sections' data) stays loading: not what this file checks.
      return new Promise(() => {});
  }
}

beforeEach(() => {
  call.mockReset();
  call.mockImplementation(answer);
  // The preload's API: setup was done and the tier is "auto"; every other Settings call stays loading.
  const kepler = new Proxy(
    {},
    {
      get: (_, name) =>
        name === "getGraphicsQuality"
          ? () => Promise.resolve("auto")
          : name === "getFirstRunDone"
            ? () => Promise.resolve(true)
            : () => new Promise(() => {}),
    },
  );
  Object.defineProperty(window, "kepler", { value: kepler, configurable: true });
});
afterEach(cleanup);

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

const listSheet = () => screen.queryByRole("main", { name: "Memories" });
const home = () => screen.queryByRole("heading", { level: 1, name: "All projects" });

describe("without WebGL", () => {
  beforeEach(() => {
    webgl.available = false;
  });

  it("the app opens on All projects, and Settings includes agents without a graphics pane", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(home()).toBeTruthy();
    expect(listSheet()).toBeNull();
    expect(screen.queryByTestId("space")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Connected agents" }));
    expect(await screen.findByRole("heading", { name: "Connected agents" })).toBeTruthy();
    expect(screen.queryByText("Graphics quality")).toBeNull();
    // Closing Settings goes back to All projects.
    await user.keyboard("{Escape}");
    expect(home()).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(home()).toBeTruthy();
  });
});
