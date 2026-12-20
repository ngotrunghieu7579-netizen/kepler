// The update notice and Settings → About's update row, against a fake window.kepler.updates.
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateNotice } from "../src/renderer/src/updates/UpdateNotice";
import { useUpdates } from "../src/renderer/src/updates/useUpdates";
import type { UpdateSnapshot, UpdateState } from "../src/shared/updates";

const snap = (state: UpdateState, dismissed: string | null = null): UpdateSnapshot => ({
  current: "0.1.0-beta.1",
  mode: state.status === "available" ? "notify" : "install",
  state,
  dismissed,
  lastUpToDate: null,
});

let push: (s: UpdateSnapshot) => void = () => {};
const bridge = {
  get: vi.fn(async () => snap({ status: "idle" })),
  check: vi.fn(async () => snap({ status: "up-to-date", checkedAt: "2026-12-10T10:00:00.000Z" })),
  dismiss: vi.fn(async () => {}),
  restart: vi.fn(async () => {}),
  download: vi.fn(async () => {}),
  onChange: vi.fn((cb: (s: UpdateSnapshot) => void) => {
    push = cb;
    return () => {};
  }),
};

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { kepler: unknown }).kepler = { updates: bridge };
});
afterEach(cleanup);

describe("the update notice", () => {
  it("pops up as soon as a new version is found, with the download's progress and no Restart yet", async () => {
    render(<UpdateNotice />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Dismiss the update notice" })).toBeNull();
    act(() =>
      push(snap({ status: "downloading", version: "0.1.0-beta.2", percent: 40, manual: false })),
    );
    expect(screen.getByRole("status", { name: "Update" }).textContent).toContain(
      "Version 0.1.0-beta.2 is available. Downloading… 40%",
    );
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss the update notice" })).toBeTruthy();
  });

  it("on a Mac says a new version is available, with Download and no Restart", async () => {
    const user = userEvent.setup();
    render(<UpdateNotice />);
    await act(async () => {});
    act(() => push(snap({ status: "available", version: "0.2.0" })));
    expect(screen.getByRole("status", { name: "Update" }).textContent).toContain(
      "Version 0.2.0 is available",
    );
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Download" }));
    expect(bridge.download).toHaveBeenCalledTimes(1);
  });

  it("dismissing the download still lets the ready notice come up", async () => {
    bridge.get.mockResolvedValueOnce(
      snap({ status: "ready", version: "0.2.0" }, "available:0.2.0"),
    );
    render(<UpdateNotice />);
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
  });

  it("says it in words, restarts only on the click, and can be dismissed", async () => {
    const user = userEvent.setup();
    render(<UpdateNotice />);
    await act(async () => {});
    act(() => push(snap({ status: "ready", version: "0.1.0-beta.2" })));
    expect(screen.getByRole("status", { name: "Update" }).textContent).toContain(
      "Version 0.1.0-beta.2 is ready. Restart to update",
    );
    expect(bridge.restart).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Restart" }));
    expect(bridge.restart).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "Dismiss the update notice" }));
    expect(bridge.dismiss).toHaveBeenCalledOnce();
  });

  it("stays away for a dismissed version", async () => {
    bridge.get.mockResolvedValueOnce(snap({ status: "ready", version: "0.2.0" }, "ready:0.2.0"));
    render(<UpdateNotice />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("while restarting: says so, with nothing left to click", async () => {
    render(<UpdateNotice />);
    await act(async () => {});
    act(() => push(snap({ status: "restarting", version: "0.2.0" })));
    expect(screen.getByRole("status", { name: "Update" }).textContent).toContain(
      "Restarting to install version 0.2.0",
    );
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("renders nothing where the bridge has no updates", async () => {
    (window as unknown as { kepler: unknown }).kepler = {};
    render(<UpdateNotice />);
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
  });
});

function Probe() {
  const { snapshot, check } = useUpdates();
  return (
    <button type="button" onClick={() => void check()}>
      {snapshot?.state.status ?? "none"}
    </button>
  );
}

describe("useUpdates", () => {
  it("asks main once, follows its pushes, and takes a manual check's answer", async () => {
    const user = userEvent.setup();
    render(<Probe />);
    await act(async () => {});
    expect(screen.getByRole("button").textContent).toBe("idle");
    await user.click(screen.getByRole("button"));
    expect(bridge.check).toHaveBeenCalledOnce();
    expect(screen.getByRole("button").textContent).toBe("up-to-date");
    act(() => push(snap({ status: "checking", manual: false })));
    expect(screen.getByRole("button").textContent).toBe("checking");
  });
});

describe("Settings → Updates", () => {
  async function renderUpdates(extra: Record<string, unknown> = {}) {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { UpdatesSection } = await import("../src/renderer/src/sheets/settings/UpdatesSection");
    (window as unknown as { kepler: unknown }).kepler = {
      ...extra,
      updates: bridge,
      appInfo: async () => ({ version: "0.1.0-beta.1", dataDir: "C:\\d", logsDir: "C:\\d\\logs" }),
      openFolder: async () => {},
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UpdatesSection />
      </QueryClientProvider>,
    );
    await act(async () => {});
  }

  it("is just the button until there is an answer, then says it in words", async () => {
    const user = userEvent.setup();
    await renderUpdates();
    await screen.findByRole("button", { name: "Check for updates" });
    expect(screen.queryByRole("status")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(bridge.check).toHaveBeenCalledOnce();
    expect(screen.getByText("The app is up to date.")).toBeTruthy();
  });

  it("can't check again while downloading, and shows the percentage", async () => {
    await renderUpdates();
    act(() => push(snap({ status: "downloading", version: "0.2.0", percent: 57, manual: true })));
    expect(screen.getByText("Downloading version 0.2.0: 57%")).toBeTruthy();
    const check = screen.getByRole("button", { name: "Check for updates" });
    expect(check.getAttribute("aria-disabled")).toBe("true");
    expect((check as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(check);
    expect(bridge.check).not.toHaveBeenCalled();
  });

  it("offers the restart once ready, even with the notice dismissed", async () => {
    const user = userEvent.setup();
    await renderUpdates();
    act(() => push(snap({ status: "ready", version: "0.2.0" }, "ready:0.2.0")));
    await user.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(bridge.restart).toHaveBeenCalledOnce();
  });

  it("names an error after a manual check", async () => {
    await renderUpdates();
    act(() => push(snap({ status: "error", message: "GitHub couldn't be reached." })));
    expect(screen.getByText("Couldn't update. GitHub couldn't be reached.")).toBeTruthy();
  });

  it("labels the browser preview and offers the releases page without pretending to check", async () => {
    bridge.get.mockResolvedValueOnce({
      ...snap({ status: "unavailable" }),
      current: "dev (browser)",
    });
    await renderUpdates();
    expect(await screen.findByText("Browser preview")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View releases" }).getAttribute("href")).toBe(
      "https://github.com/ngotrunghieu7579-netizen/memento/releases",
    );
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
    expect(screen.queryByText("Release channel")).toBeNull();
  });

  it("shows the offered release and disk image instructions in notify mode", async () => {
    bridge.get.mockResolvedValueOnce(snap({ status: "available", version: "0.2.0" }));
    await renderUpdates();
    expect(await screen.findByText("From the disk image")).toBeTruthy();
    expect(screen.getByRole("link", { name: "What's new in 0.2.0" }).getAttribute("href")).toMatch(
      /releases\/tag\/v0\.2\.0$/,
    );
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });

  it("in a development build: says it doesn't check, with no button", async () => {
    bridge.get.mockResolvedValueOnce(snap({ status: "unavailable" }));
    await renderUpdates();
    expect(screen.getByText(/doesn't check for updates/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
  });

  it("offers the anonymous usage count, off by default, and saves the choice", async () => {
    const user = userEvent.setup();
    const setUsagePing = vi.fn(async () => {});
    await renderUpdates({ getUsagePing: async () => false, setUsagePing });
    const box = screen.getByRole("checkbox", {
      name: "Anonymous usage count",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText("App version and system only, once a day. No ID.")).toBeTruthy();
    await user.click(box);
    expect(setUsagePing).toHaveBeenCalledWith(true);
    expect(box.checked).toBe(true);
  });

  it("shows the usage count in a development build too, and says why a change failed", async () => {
    const user = userEvent.setup();
    bridge.get.mockResolvedValueOnce(snap({ status: "unavailable" }));
    const setUsagePing = vi.fn(async () => {
      throw new Error("config.json isn't a valid settings file.");
    });
    await renderUpdates({ getUsagePing: async () => true, setUsagePing });
    const box = screen.getByRole("checkbox", {
      name: "Anonymous usage count",
    }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await user.click(box);
    expect(setUsagePing).toHaveBeenCalledWith(false);
    expect(box.checked).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("isn't a valid settings file");
  });
});
