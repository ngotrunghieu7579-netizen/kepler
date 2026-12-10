// What the app does with and without WebGL. jsdom has no WebGL, so the check is stubbed, and the
// canvas is a stand-in that says whether it is dimmed: three.js never runs here.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
const webgl = vi.hoisted(() => ({ available: false }));
/** The stand-in fails as the real canvas can: at once (no context), or once it shows. */
const failing = vi.hoisted(() => ({ when: "never" as "never" | "always" | "shown" }));

vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));
vi.mock("../src/renderer/src/space/webgl", () => ({
  isWebGLAvailable: () => webgl.available,
}));
vi.mock("../src/renderer/src/space/SpaceCanvas", () => ({
  SpaceCanvas: ({ dimmed }: { dimmed: boolean }) => {
    if (failing.when === "always" || (failing.when === "shown" && !dimmed)) {
      throw new Error("Error creating WebGL context.");
    }
    return <div data-testid="space" data-dimmed={String(dimmed)} />;
  },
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
  failing.when = "never";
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

describe("without WebGL", () => {
  beforeEach(() => {
    webgl.available = false;
  });

  it("without WebGL the app opens on the List sheet and Settings → Graphics says 3D isn't available", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(listSheet()).toBeTruthy();
    expect(screen.queryByTestId("space")).toBeNull();

    // Nothing closes the List into an empty void: not Esc, and there is no Space or close button.
    await user.keyboard("{Escape}");
    expect(listSheet()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Space" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close Memories" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    const graphics = await screen.findByRole("region", { name: "Graphics quality" });
    expect(within(graphics).getByText(/3D isn't available on this PC/)).toBeTruthy();
    expect(within(graphics).getByText(/the List/)).toBeTruthy();
    for (const radio of within(graphics).getAllByRole("radio")) {
      expect(radio.matches(":disabled")).toBe(true);
    }

    // Closing Settings goes back to the List, not to the void.
    await user.keyboard("{Escape}");
    expect(listSheet()).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(listSheet()).toBeTruthy();
  });
});

describe("with WebGL", () => {
  beforeEach(() => {
    webgl.available = true;
  });

  it("opens on the space itself, undimmed, with no sheet over it", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(listSheet()).toBeNull();
    const space = await screen.findByTestId("space");
    await waitFor(() => expect(space.dataset.dimmed).toBe("false"));

    // The List dims it; Esc closes the List and gives the space back.
    await user.click(screen.getByRole("button", { name: /^List/ }));
    expect(screen.getByTestId("space").dataset.dimmed).toBe("true");
    await user.keyboard("{Escape}");
    expect(listSheet()).toBeNull();
    await waitFor(() => expect(screen.getByTestId("space").dataset.dimmed).toBe("false"));

    // The palette dims it too; closing it gives the space back.
    await user.keyboard("{Control>}k{/Control}");
    expect(screen.getByTestId("space").dataset.dimmed).toBe("true");
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("space").dataset.dimmed).toBe("false");

    // The dock's Space button closes a sheet.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("space").dataset.dimmed).toBe("true");
    await act(() => user.click(screen.getByRole("button", { name: "Space" })));
    expect(screen.getByTestId("space").dataset.dimmed).toBe("false");
  });

  it("Settings → Graphics offers the tiers", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const graphics = await screen.findByRole("region", { name: "Graphics quality" });
    expect(within(graphics).queryByText(/isn't available/)).toBeNull();
    for (const radio of within(graphics).getAllByRole("radio")) {
      expect(radio.matches(":disabled")).toBe(false);
    }
  });
});

describe("when the space fails after the check passed", () => {
  beforeEach(() => {
    webgl.available = true;
  });

  /** React and the boundary both report the error; the boundary's line is the one a check reads. */
  function quietErrors() {
    return vi.spyOn(console, "error").mockImplementation(() => {});
  }

  async function expectNoWebGLBehaviour() {
    const user = userEvent.setup();
    expect(listSheet()).toBeTruthy();
    expect(screen.queryByTestId("space")).toBeNull();
    expect(screen.queryByRole("button", { name: "Space" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close Memories" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(listSheet()).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const graphics = await screen.findByRole("region", { name: "Graphics quality" });
    expect(within(graphics).getByText(/3D isn't available on this PC/)).toBeTruthy();
  }

  it("a canvas that throws leaves the List and switches to the no-WebGL behaviour", async () => {
    const errors = quietErrors();
    failing.when = "always";
    renderApp();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Space" })).toBeNull());
    expect(errors.mock.calls.some(([first]) => String(first).startsWith("[space]"))).toBe(true);
    await expectNoWebGLBehaviour();
    errors.mockRestore();
  });

  it("a canvas that fails once the space shows opens the List again", async () => {
    const errors = quietErrors();
    failing.when = "shown";
    const user = userEvent.setup();
    renderApp();
    // The space shows at once now, so the failing canvas falls back to the List by itself.
    await waitFor(() => expect(listSheet()).toBeTruthy());
    await expectNoWebGLBehaviour();
    void user;
    errors.mockRestore();
  });
});
