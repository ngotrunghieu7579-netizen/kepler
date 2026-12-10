// Settings shows the tier Auto picked, and a change there reaches the space at once: both read
// the same store (core functionalities §8).
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphicsSection } from "../src/renderer/src/sheets/settings/GraphicsSection";
import { quality, useEffectiveTier } from "../src/renderer/src/space/quality-store";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

const kepler = {
  getGraphicsQuality: vi.fn<() => Promise<GraphicsQuality>>(),
  setGraphicsQuality: vi.fn<(value: GraphicsQuality) => Promise<void>>(),
};

function renderSection(webgl = true) {
  return render(
    <AppStateProvider initial={initialState(webgl, false)}>
      <GraphicsSection />
    </AppStateProvider>,
  );
}

/** What the space would draw with. */
function SpaceTier() {
  return <span data-testid="space-tier">{useEffectiveTier()}</span>;
}

beforeEach(() => {
  quality.reset();
  kepler.getGraphicsQuality.mockReset().mockResolvedValue("auto");
  kepler.setGraphicsQuality.mockReset().mockResolvedValue();
  Object.assign(window, { kepler });
});
afterEach(cleanup);

describe("Settings shows the tier Auto picked", () => {
  it("says which tier Auto is using, and follows it when Auto steps down", async () => {
    renderSection();
    expect((await screen.findByRole("status")).textContent).toBe("Auto is using High.");
    act(() => quality.setPicked("balanced"));
    expect(screen.getByRole("status").textContent).toBe("Auto is using Balanced.");
    act(() => quality.setPicked("low"));
    expect(screen.getByRole("status").textContent).toBe("Auto is using Low.");
  });

  it("says nothing of the sort for a manual setting", async () => {
    kepler.getGraphicsQuality.mockResolvedValue("low");
    renderSection();
    await waitFor(() =>
      expect((screen.getByRole("radio", { name: "Low" }) as HTMLInputElement).checked).toBe(true),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing when 3D isn't available: there is no space to pick for", async () => {
    renderSection(false);
    await screen.findByText(/3D isn't available/);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("a change in Settings reaches the space without a restart", () => {
  it("a manual pick is in effect at once, over whatever Auto had picked", async () => {
    const user = userEvent.setup();
    render(
      <AppStateProvider initial={initialState(true, false)}>
        <GraphicsSection />
        <SpaceTier />
      </AppStateProvider>,
    );
    act(() => quality.setPicked("balanced"));
    expect(screen.getByTestId("space-tier").textContent).toBe("balanced");
    await user.click(await screen.findByRole("radio", { name: "Low" }));
    await waitFor(() => expect(screen.getByTestId("space-tier").textContent).toBe("low"));
    // Back to Auto: it goes on from the tier it had picked this session; it never steps up.
    await user.click(screen.getByRole("radio", { name: "Auto" }));
    await waitFor(() => expect(screen.getByTestId("space-tier").textContent).toBe("balanced"));
    expect(within(screen.getByRole("status")).getByText(/Balanced/)).toBeTruthy();
  });

  it("a pick that couldn't be saved changes nothing", async () => {
    kepler.setGraphicsQuality.mockRejectedValue(new Error("config.json is not valid"));
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole("radio", { name: "Low" }));
    expect((await screen.findByRole("alert")).textContent).toContain("config.json");
    expect(quality.get().setting).toBe("auto");
  });
});

describe("the quality store", () => {
  it("never starts a session below high, and never stores the picked tier", () => {
    expect(quality.get().picked).toBe("high");
    expect(kepler.setGraphicsQuality).not.toHaveBeenCalled();
  });

  it("a read that finishes after a newer pick doesn't overwrite it", async () => {
    let finish: (value: GraphicsQuality) => void = () => {};
    kepler.getGraphicsQuality.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const read = quality.load();
    quality.setSetting("low");
    finish("high");
    await read;
    expect(quality.get().setting).toBe("low");
  });
});
