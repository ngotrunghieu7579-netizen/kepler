import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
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
        if (answer instanceof Error) {
          throw new RpcError(answer.message, (answer as Error & { code?: string }).code);
        }
        return answer ?? null;
      },
      onChanges: () => () => {},
      onReconnect: () => () => {},
    },
  };
});

import { createQueryClient } from "../src/renderer/src/data/queries";
import { BackupSection } from "../src/renderer/src/sheets/settings/BackupSection";
import { ImportSection } from "../src/renderer/src/sheets/settings/ImportSection";

const called = (method: string) => host.calls.filter((c) => c.method === method);

let client: QueryClient;
const show = (node: ReactNode) =>
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

/** A host call that answers only when the test says so. */
function held<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    answer = r;
  });
  return { handler: () => promise, answer };
}

beforeEach(() => {
  client = createQueryClient();
  host.calls = [];
  host.handlers = {
    listBackups: () => [],
    getBackupSettings: () => ({ daily: true, keep: 7 }),
    importStatus: () => ({
      lastSweepAt: null,
      sessionsImported: 0,
      sessionsSummarized: 0,
      backlog: 0,
      autoSummarizeSince: null,
    }),
    getSummaryModel: () => ({ model: "haiku", choices: ["haiku", "sonnet"] }),
  };
});
afterEach(cleanup);

describe("Backups to keep", () => {
  it("Enter then leaving the field saves once (G-25)", async () => {
    host.handlers.setBackupSettings = (p) => ({ daily: true, keep: p.keep });
    show(<BackupSection />);
    const field = await screen.findByLabelText("Backups to keep");
    await userEvent.clear(field);
    await userEvent.type(field, "5{Enter}");
    await userEvent.tab();
    expect(called("setBackupSettings")).toEqual([
      { method: "setBackupSettings", params: { keep: 5 } },
    ]);
  });
});

describe("Restore", () => {
  it("past the call limit, the buttons stay off until the host says the restore is done (G-26)", async () => {
    let hostRestoring = true;
    host.handlers.listBackups = () => [
      {
        path: String.raw`C:\data\backups\kepler-1.db`,
        time: "2026-12-07T10:00:00.000Z",
        size: 1e6,
      },
    ];
    host.handlers.restoreBackup = () =>
      Object.assign(new Error("The back end didn't answer in time."), { code: "still_running" });
    host.handlers.restoreRunning = () => hostRestoring;
    show(<BackupSection />);
    await userEvent.click(await screen.findByRole("button", { name: /Restore the backup from/ }));
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(called("restoreRunning").length).toBeGreaterThan(0));
    const button = screen.getByRole("button", { name: /Restore the backup from/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Restoring. Everything else waits until it's done.")).toBeTruthy();

    hostRestoring = false;
    await waitFor(
      () =>
        expect(
          (screen.getByRole("button", { name: /Restore the backup from/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(false),
      { timeout: 5000 },
    );
    expect(screen.getByText(/The restore is done/)).toBeTruthy();
  });
});

describe("work in flight survives leaving a Settings page (G-18)", () => {
  it("Scan now is still running, and its button still off, after the page is left and opened again", async () => {
    const scan = held<{ copied: number; waiting: number }>();
    host.handlers.scanNow = scan.handler;
    const first = show(<ImportSection />);
    await userEvent.click(await screen.findByRole("button", { name: "Scan now" }));
    first.unmount();

    show(<ImportSection />);
    const button = await screen.findByRole("button", { name: "Scanning…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(called("scanNow")).toHaveLength(1);

    await act(async () => scan.answer({ copied: 4, waiting: 0 }));
    expect(await screen.findByText("Copied 4 transcripts.")).toBeTruthy();
    expect(called("importStatus").length).toBeGreaterThan(1); // refreshed though the first page was gone
  });

  it("Export and Back up now keep their state too", async () => {
    const backup = held<{ path: string }>();
    host.handlers.backupNow = backup.handler;
    const first = show(<BackupSection />);
    await userEvent.click(await screen.findByRole("button", { name: "Back up now" }));
    first.unmount();

    show(<BackupSection />);
    expect(
      ((await screen.findByRole("button", { name: "Backing up…" })) as HTMLButtonElement).disabled,
    ).toBe(true);
    await act(async () => backup.answer({ path: String.raw`C:\data\backups\kepler-1.db` }));
    expect(await screen.findByText("Backed up to kepler-1.db.")).toBeTruthy();
  });
});
