import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
        if (answer instanceof Error) throw new RpcError(answer.message, "invalid");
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
import { OutboundSection } from "../src/renderer/src/sheets/settings/OutboundSection";
import { SummariesSection } from "../src/renderer/src/sheets/settings/SummariesSection";

const BUSY = "The back end didn't answer in time.";
const called = (method: string) => host.calls.filter((c) => c.method === method);

function show(node: ReactNode) {
  return render(<QueryClientProvider client={createQueryClient()}>{node}</QueryClientProvider>);
}

let failing: boolean;

beforeEach(() => {
  host.calls = [];
  failing = true;
  const orFail = (value: unknown) => () => (failing ? new Error(BUSY) : value);
  host.handlers = {
    listBackups: orFail([]),
    getBackupSettings: orFail({ daily: true, keep: 7 }),
    importStatus: orFail({
      lastSweepAt: null,
      sessionsImported: 3,
      sessionsSummarized: 1,
      backlog: 0,
      autoSummarizeSince: null,
    }),
    summaryCoverage: orFail({
      total: 3,
      summarized: 3,
      waiting: 0,
      failed: 0,
      missing: 0,
      empty: 0,
      subagents: 0,
    }),
    jobStatus: orFail({
      waiting: 0,
      running: 0,
      failed: 0,
      waitingForClaude: 0,
      paused: false,
      failedReasons: [],
      claudeCode: "not_connected",
      claudeDesktop: "not_connected",
      codex: "not_connected",
    }),
  };
});
afterEach(cleanup);

describe("Settings copy says what the app does now", () => {
  it("the model comes from Settings, not a command (G-23); transcripts are looked for when sessions end (G-24)", async () => {
    failing = false;
    host.handlers.outboundLog = () => [];
    show(
      <>
        <OutboundSection />
        <ImportSection />
      </>,
    );
    // The model is downloaded once, from the app: no command (G-23). Transcripts are looked for
    // when sessions end, never "every hour" (G-24); the page no longer has a paragraph on it.
    expect(await screen.findByText(/Downloaded once from Hugging Face/)).toBeTruthy();
    expect(screen.queryByText(/kepler model/)).toBeNull();
    expect(screen.queryByText(/every hour/)).toBeNull();
  });
});

describe("a Settings page that can't read its settings says so, with Try again (G-14)", () => {
  it("Backup", async () => {
    show(<BackupSection />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      `Memento couldn't read the backup settings. ${BUSY}`,
    );
    // Not "None yet": Kepler doesn't know.
    expect(screen.queryByText("None yet.")).toBeNull();
    failing = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Back up every day")).toBeTruthy();
    expect(screen.getByText("None yet.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Import history", async () => {
    show(<ImportSection />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      `Memento couldn't read the import status. ${BUSY}`,
    );
    failing = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sessions imported")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("Summaries", async () => {
    show(<SummariesSection />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      `Memento couldn't read the summary settings. ${BUSY}`,
    );
    failing = false;
    const before = called("summaryCoverage").length;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(called("summaryCoverage").length).toBeGreaterThan(before);
    expect(await screen.findByText("All 3 sessions summarized")).toBeTruthy();
  });
});

describe("focus never falls to the page when a control goes away (B-I1)", () => {
  it("Import history: after Summarize, focus is on the queued line", async () => {
    failing = false;
    let backlog = 2;
    host.handlers.importStatus = () => ({
      lastSweepAt: null,
      sessionsImported: 3,
      sessionsSummarized: 1,
      backlog,
      autoSummarizeSince: null,
    });
    host.handlers.importBacklog = () => {
      backlog = 0;
      return 2;
    };
    show(<ImportSection />);
    await userEvent.click(await screen.findByRole("button", { name: "Summarize older sessions" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Summarize older sessions|Queuing/ })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Queued 2 summaries/));
  });
});
