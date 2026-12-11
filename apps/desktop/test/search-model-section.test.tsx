import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", async () => {
  const { RpcError } = await import("../src/renderer/src/rpc");
  return {
    rpc: {
      call: async (method: string, params: Record<string, unknown>) => {
        host.calls.push({ method, params });
        const answer = await host.handlers[method]?.(params);
        if (answer instanceof Error) throw new RpcError(answer.message, "invalid");
        return answer ?? null;
      },
      onChanges: () => () => {},
      onReconnect: () => () => {},
    },
  };
});

import { createQueryClient } from "../src/renderer/src/data/queries";
import { SearchModelSection } from "../src/renderer/src/sheets/settings/SearchModelSection";

const MB = 1024 * 1024;
const called = (method: string) => host.calls.filter((c) => c.method === method);

function renderSection() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <SearchModelSection />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  host.calls = [];
  host.handlers = {
    modelStatus: () => "missing",
    modelDownloadProgress: () => ({ running: false, loaded: 0, total: 0 }),
  };
});
afterEach(cleanup);

describe("Settings → Search model", () => {
  it("says it is checking while the model is being checked (G-38)", async () => {
    let answer!: (value: string) => void;
    host.handlers.modelStatus = () =>
      new Promise<string>((r) => {
        answer = r;
      });
    renderSection();
    expect(await screen.findByText("Checking the model…")).toBeTruthy();
    answer("ok");
    expect(await screen.findByText("The model is downloaded.")).toBeTruthy();
    expect(screen.queryByText("Checking the model…")).toBeNull();
  });

  it("a download already running when the page opens shows its bytes, with Cancel (G-18, CF-22)", async () => {
    let progress = { running: true, loaded: 40 * MB, total: 120 * MB };
    host.handlers.modelDownloadProgress = () => progress;
    host.handlers.cancelModelDownload = () => {
      progress = { running: false, loaded: 0, total: 0 };
      return null;
    };
    renderSection();
    expect(await screen.findByText(/Downloading: 40 MB of 120 MB\./)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(called("cancelModelDownload")).toHaveLength(1);
    // Once the host says it stopped, the page asks about the model again and offers the download.
    expect(
      await screen.findByRole("button", { name: "Download model" }, { timeout: 3000 }),
    ).toBeTruthy();
    await waitFor(() => expect(called("modelStatus").length).toBeGreaterThan(1));
  });

  it("a failed download says why in one sentence and offers Try again (G-20)", async () => {
    host.handlers.downloadModel = () =>
      new Error("Kepler couldn't reach Hugging Face. Check your connection, then try again.");
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Download model" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Kepler couldn't reach Hugging Face. Check your connection, then try again.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("keeps focus in the section when Download, then Cancel, go away (B-I1)", async () => {
    let finish!: (value: string) => void;
    let running = false;
    host.handlers.downloadModel = () => {
      running = true;
      return new Promise<string>((r) => {
        finish = r;
      });
    };
    host.handlers.modelDownloadProgress = () => ({ running, loaded: 0, total: 0 });
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Download model" }));
    // The button that had focus is gone: focus is on the progress line, not <body>.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toMatch(/Starting the download/),
    );
    screen.getByRole("button", { name: "Cancel" }).focus();
    running = false;
    host.handlers.modelStatus = () => "ok";
    finish("ok");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("The model is downloaded."),
    );
  });
});
