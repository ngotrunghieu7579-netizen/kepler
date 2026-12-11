import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return (await host.handlers[method]?.(params)) ?? null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { createQueryClient } from "../src/renderer/src/data/queries";
import { BackgroundWorkSection } from "../src/renderer/src/sheets/settings/BackgroundWorkSection";

afterEach(cleanup);

describe("Settings → Background work", () => {
  it("says why jobs failed, and Retry failed puts them back (G-17)", async () => {
    let failed = 3;
    host.handlers = {
      jobStatus: () => ({
        waiting: 0,
        running: 0,
        failed,
        failedReasons:
          failed > 0
            ? [
                { reason: "Claude stopped without writing a summary.", count: 2 },
                { reason: "Claude took too long to write the summary and was stopped.", count: 1 },
              ]
            : [],
        waitingForClaude: 0,
        paused: false,
        claudeCode: "connected",
        claudeDesktop: "not_connected",
        codex: "not_connected",
      }),
      retryFailedJobs: () => {
        failed = 0;
        return 3;
      },
    };
    render(
      <QueryClientProvider client={createQueryClient()}>
        <BackgroundWorkSection />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Claude stopped without writing a summary.")).toBeTruthy();
    expect(
      screen.getByText("Claude took too long to write the summary and was stopped."),
    ).toBeTruthy();
    // The hint points at the full text, and doesn't ask the person to fix a raw error.
    expect(screen.getByText(/worker\.log/)).toBeTruthy();
    expect(screen.queryByText(/Fix what it says/)).toBeNull();
    expect(screen.getByText(/2 jobs/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry failed" }));
    expect(host.calls.some((c) => c.method === "retryFailedJobs")).toBe(true);
    await waitFor(() => expect(screen.queryByText("Why they failed, newest first:")).toBeNull());
  });
});
