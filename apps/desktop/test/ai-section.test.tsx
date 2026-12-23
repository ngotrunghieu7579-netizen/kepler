import type { AiSettings, SummaryCoverage } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
import { AiSection } from "../src/renderer/src/sheets/settings/AiSection";
import { OutboundSection } from "../src/renderer/src/sheets/settings/OutboundSection";
import { SummariesSection } from "../src/renderer/src/sheets/settings/SummariesSection";

const SECRET = "sk-test-SECRET-1234567890";
const called = (method: string) => host.calls.filter((c) => c.method === method);

const PROVIDERS: AiSettings["providers"] = [
  {
    id: "claude-code",
    name: "Claude Code",
    models: [
      { id: "haiku", label: "Haiku", price: null },
      { id: "sonnet", label: "Sonnet", price: null },
    ],
    defaultModel: "haiku",
    needsKey: false,
    hasKey: false,
  },
  {
    id: "openai",
    name: "OpenAI",
    models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", price: [0.1, 0.5] }],
    defaultModel: "gpt-6-luna",
    needsKey: true,
    hasKey: false,
  },
  {
    id: "google",
    name: "Google",
    models: [{ id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", price: [0.3, 2.5] }],
    defaultModel: "gemini-3.5-flash-lite",
    needsKey: true,
    hasKey: true,
  },
];

let ai: AiSettings;
let client: QueryClient;
const show = (node: ReactNode) =>
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

const change = (patch: Partial<AiSettings>) => {
  ai = { ...ai, ...patch };
  return ai;
};
const withKey = (id: string, hasKey: boolean) =>
  ai.providers.map((p) => (p.id === id ? { ...p, hasKey } : p));

beforeEach(() => {
  client = createQueryClient();
  host.calls = [];
  ai = {
    provider: "claude-code",
    model: "haiku",
    providers: PROVIDERS,
    upkeep: false,
    callsPerDay: 200,
    callsToday: 12,
    notReady: null,
    queued: { conflicts: 0, sorting: 0 },
  };
  host.handlers = {
    aiSettings: () => ai,
    setAi: (p) => change({ ...(p as Pick<AiSettings, "provider" | "model">), upkeep: false }),
    setAiKey: (p) => change({ providers: withKey(p.provider as string, true) }),
    removeAiKey: (p) => change({ providers: withKey(p.provider as string, false) }),
    setUpkeep: (p) =>
      change({ upkeep: p.on as boolean, autonomous: !!p.autonomous, sorting: !!p.sorting }),
    setCallsPerDay: (p) => change({ callsPerDay: p.calls as number | null }),
    lastSort: () => null,
  };
});
afterEach(cleanup);

const provider = async () => (await screen.findByLabelText("Provider")) as HTMLSelectElement;

describe("the AI section", () => {
  it("says what the AI does, offers a model only when there are two, and shows the price", async () => {
    const user = userEvent.setup();
    show(<AiSection />);
    expect((await provider()).value).toBe("claude-code");
    expect(screen.getByText(/Writes session summaries, checks memories/)).toBeTruthy();
    expect(screen.getByText("Uses your Claude plan. No key needed.")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Model"), "sonnet");
    await waitFor(() =>
      expect(called("setAi")[0]?.params).toEqual({ provider: "claude-code", model: "sonnet" }),
    );
    await user.selectOptions(await provider(), "google");
    await waitFor(() => expect(screen.queryByLabelText("Model")).toBeNull());
    expect(screen.getByText("$0.30 in, $2.50 out per million tokens")).toBeTruthy();
  });

  it("keeps the present provider until a key is saved, and never leaves the key behind", async () => {
    const user = userEvent.setup();
    show(<AiSection />);
    await user.selectOptions(await provider(), "openai");
    expect(screen.getByText("Add a key to switch. Claude Code is used until then.")).toBeTruthy();
    expect(called("setAi")).toHaveLength(0);
    const testButton = screen.getByRole("button", { name: "Test the AI connection" });
    expect(testButton.getAttribute("aria-disabled")).toBe("true");

    const field = screen.getByLabelText("API key") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.value).toBe("");
    await user.type(field, SECRET);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Key saved in Windows Credential Manager")).toBeTruthy();
    expect(called("setAiKey")[0]?.params).toEqual({ provider: "openai", key: SECRET });
    expect(called("setAi")[0]?.params).toEqual({ provider: "openai", model: "gpt-6-luna" });
    expect(field.value).toBe("");
    expect(document.body.innerHTML).not.toContain(SECRET);
    for (const input of document.querySelectorAll("input")) expect(input.value).not.toBe(SECRET);
    expect(
      JSON.stringify([
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
        client
          .getMutationCache()
          .getAll()
          .map((m) => m.state),
      ]),
    ).not.toContain(SECRET);
  });

  it("does not repeat a key that an error quotes, and Cancel returns to the provider in use", async () => {
    host.handlers.setAiKey = (p) => new Error(`Bad key ${p.key}`);
    const user = userEvent.setup();
    show(<AiSection />);
    await user.selectOptions(await provider(), "openai");
    await user.type(screen.getByLabelText("API key"), SECRET);
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain(SECRET);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect((await provider()).value).toBe("claude-code");
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("replaces and removes a saved key", async () => {
    change({ provider: "google", model: "gemini-3.5-flash-lite" });
    const user = userEvent.setup();
    show(<AiSection />);
    await user.click(await screen.findByRole("button", { name: "Replace key" }));
    expect(document.activeElement).toBe(screen.getByLabelText("API key"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Remove key" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(called("removeAiKey")[0]?.params).toEqual({ provider: "google" }));
    expect(await screen.findByText("Work waits until you add a key.")).toBeTruthy();
  });

  it("names the company the memories go to, and says when changing it turned upkeep off", async () => {
    const user = userEvent.setup();
    show(<AiSection />);
    const mode = (await screen.findByLabelText("Library maintenance")) as HTMLSelectElement;
    expect(mode.value).toBe("local");
    expect(screen.getByText(/AI modes send saved memories to Anthropic/)).toBeTruthy();
    await user.selectOptions(mode, "assisted");
    await waitFor(() => expect(mode.value).toBe("assisted"));
    expect(called("setUpkeep")[0]?.params).toEqual({
      on: true,
      expectedProvider: "claude-code",
      autonomous: false,
      sorting: false,
    });
    await user.selectOptions(mode, "automatic");
    await waitFor(() => expect(mode.value).toBe("automatic"));
    await user.selectOptions(await provider(), "google");
    expect(await screen.findByText(/Turn them on to send saved memories to Google\./)).toBeTruthy();
    expect(mode.value).toBe("local");
  });

  it("saves a daily limit, refuses one out of range, and offers no limit", async () => {
    const user = userEvent.setup();
    show(<AiSection />);
    const field = (await screen.findByLabelText("Daily limit")) as HTMLInputElement;
    expect(screen.getByText("12 calls today. Summaries don't count.")).toBeTruthy();
    await user.clear(field);
    await user.type(field, "9000{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a number from 1 to 5,000.");
    expect(called("setCallsPerDay")).toHaveLength(0);
    await user.clear(field);
    await user.type(field, "50{Enter}");
    await waitFor(() => expect(called("setCallsPerDay")[0]?.params).toEqual({ calls: 50 }));
    await user.click(screen.getByLabelText("No limit"));
    await waitFor(() => expect(called("setCallsPerDay")[1]?.params).toEqual({ calls: null }));
    await waitFor(() => expect(field.disabled).toBe(true));
  });

  it.each([
    ["no_key", "No key is saved for Claude Code. Add one under AI."],
    ["key_rejected", "Claude Code rejected the key. Replace it under AI."],
    ["no_credit", "The Claude Code account has no credit. Add credit."],
    ["offline", "No connection. Check the network."],
    [
      "signed_out",
      "Claude Code is signed out. Sign in to Claude Code with a Claude plan, or choose another provider.",
    ],
    ["not_installed", /Claude Code wasn't found/],
    ["daily_limit", "Daily limit reached. Raise it, or wait until tomorrow."],
    ["upkeep_off", /are off for this provider\. Turn them on under AI/],
    ["settings_unreadable", /can't read config\.json/],
    ["limited", /Usage limit reached until .*2026/],
  ] as const)("says why it is not ready: %s", async (why, text) => {
    change({ notReady: { why, until: "2026-12-23T08:00:00.000Z" } });
    show(<AiSection />);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText("Not ready")).toBeTruthy();
  });

  it("a test that hits a usage limit says until when", async () => {
    host.handlers.testAi = () => ({
      ok: false,
      why: "limited",
      detail: "",
      until: "2026-12-23T08:00:00.000Z",
    });
    const user = userEvent.setup();
    show(<AiSection />);
    await user.click(await screen.findByRole("button", { name: "Test the AI connection" }));
    expect(await screen.findByText(/Usage limit reached until .*2026/)).toBeTruthy();
  });

  it("what leaves this PC names the chosen company, skill checks included", async () => {
    show(<OutboundSection />);
    expect(await screen.findByText(/transcript goes to Anthropic/)).toBeTruthy();
    expect(screen.getByText(/8,000 characters of its file go to Anthropic/)).toBeTruthy();
    expect(screen.getByText(/^Off\. Saved memories are not sent/)).toBeTruthy();
  });

  it("tests the connection, shows what waits and undoes the last sort", async () => {
    change({ upkeep: true, queued: { conflicts: 3, sorting: 1 } });
    host.handlers.testAi = () => ({ ok: true });
    let count = 14;
    host.handlers.lastSort = () => ({ id: "b1", at: "2026-12-22T08:00:00.000Z", count });
    host.handlers.undoSort = () => {
      count = 0;
      return { undone: 14 };
    };
    const user = userEvent.setup();
    show(<AiSection />);
    await user.click(await screen.findByRole("button", { name: "Test the AI connection" }));
    expect(await screen.findByText("Works")).toBeTruthy();
    expect(screen.getByText("3 conflict checks, 1 sorting job.")).toBeTruthy();
    expect(screen.getByText(/Sorted 14 memories/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo the last sort" }));
    expect(await screen.findByText("14 memories are unsorted again.")).toBeTruthy();
    expect(called("undoSort")[0]?.params).toEqual({ id: "b1" });
    await waitFor(() => expect(screen.queryByText("Last sort")).toBeNull());
  });
});

describe("summary coverage", () => {
  const coverage = (patch: Partial<SummaryCoverage>): SummaryCoverage => ({
    total: 156,
    summarized: 156,
    waiting: 0,
    failed: 0,
    missing: 0,
    empty: 0,
    subagents: 0,
    ...patch,
  });
  beforeEach(() => {
    host.handlers.jobStatus = () => ({ waitingForClaude: 0, paused: false });
  });

  it("says when every session is summarized, with what needs none said quietly", async () => {
    host.handlers.summaryCoverage = () => coverage({ empty: 41, subagents: 464 });
    show(<SummariesSection />);
    expect(await screen.findByText("All 156 sessions summarized")).toBeTruthy();
    expect(
      screen.getByText("41 without messages and 464 run by other sessions don't need one."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Summarize all" })).toBeNull();
    expect(screen.queryByLabelText("Model")).toBeNull();
  });

  it("shows what is left and queues it after asking, naming the AI", async () => {
    let now = coverage({ summarized: 102, waiting: 10, failed: 4, missing: 40 });
    host.handlers.summaryCoverage = () => now;
    host.handlers.summarizeAll = () => {
      now = coverage({ summarized: 102, waiting: 54 });
      return 44;
    };
    const user = userEvent.setup();
    show(<SummariesSection />);
    expect(await screen.findByText("102 of 156 summarized")).toBeTruthy();
    expect(screen.getByText("10 waiting, 4 failed, 40 not yet")).toBeTruthy();
    expect(await screen.findByText("44 sessions. Uses Claude Code (Haiku).")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Summarize all" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Summarize 44 sessions?");
    expect(dialog.textContent).toContain("on your Claude plan");
    expect(called("summarizeAll")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Summarize" }));
    expect(await screen.findByText("Queued 44 summaries.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Summarize all" })).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Queued 44 summaries."));
  });
});
