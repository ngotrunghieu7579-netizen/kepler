import type {
  BackupInfo,
  ConnectionPlan,
  HostMethod,
  ImportStatus,
  JobStatus,
} from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return host.handlers[method]?.(params) ?? null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import textureManifest from "../src/renderer/public/textures/manifest.json";
import { createQueryClient } from "../src/renderer/src/data/queries";
import { SETTINGS } from "../src/renderer/src/palette/commands";
import { RpcError } from "../src/renderer/src/rpc";
import { SettingsSheet } from "../src/renderer/src/sheets/SettingsSheet";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const DATA_DIR = String.raw`C:\Users\me\Kepler`;
const BACKUPS = String.raw`C:\Users\me\Kepler\backups`;

const STATUS: JobStatus = {
  waiting: 3,
  running: 1,
  failed: 2,
  waitingForClaude: 0,
  paused: false,
  claudeCode: "not_connected",
  claudeDesktop: "connected",
  codex: "not_connected",
};

const IMPORT: ImportStatus = {
  lastSweepAt: "2026-12-03T09:00:00.000Z",
  sessionsImported: 214,
  sessionsSummarized: 170,
  backlog: 38,
  autoSummarizeSince: "2026-12-01T00:00:00.000Z",
};

const PLAN: ConnectionPlan = {
  token: "plan-1",
  changes: [
    {
      path: String.raw`C:\Users\me\.claude\settings.json`,
      label: "Claude Code hooks",
      diff: '+ "SessionStart": [kepler hook session-start]\n- "old": 1',
    },
  ],
  manual: [],
  warnings: ["Git Bash was not found. Claude Code runs Kepler's hooks in Git Bash."],
};

const backup = (name: string, time: string): BackupInfo => ({
  path: `${BACKUPS}\\${name}`,
  time,
  size: 2_400_000,
});

/** What the host answers; a test overrides single handlers after. */
function serve() {
  let backups = [backup("kepler-20261203-080000-000.db", "2026-12-03T08:00:00.000Z")];
  host.handlers = {
    jobStatus: () => STATUS,
    importStatus: () => IMPORT,
    getSummaryModel: () => ({ model: "haiku", choices: ["haiku", "sonnet"] }),
    setSummaryModel: (p) => ({ model: p.model, choices: ["haiku", "sonnet"] }),
    desktopInstructions: () => "I keep my memory in Kepler.",
    listIgnoredPaths: () => [{ path: String.raw`C:\Temp\scratch`, createdAt: IMPORT.lastSweepAt }],
    unignorePath: () => undefined,
    listBackups: () => backups,
    getBackupSettings: () => ({ daily: true, keep: 7 }),
    setBackupSettings: (p) => ({ daily: true, keep: 7, ...p }),
    backupNow: () => {
      const made = backup("kepler-20261204-101500-000.db", "2026-12-04T10:15:00.000Z");
      backups = [made, ...backups];
      return { path: made.path };
    },
    restoreBackup: () => ({ safetyBackup: `${BACKUPS}\\kepler-20261204-101600-000.db` }),
    outboundLog: () => [
      { time: "2026-12-04T08:30:00.000Z", text: "summary of session abc via claude -p" },
      { time: "2026-12-01T12:00:00.000Z", text: "model download start: Xenova/bge-m3" },
    ],
    claudeStatus: () => ({
      found: true,
      path: String.raw`C:\Users\me\.local\bin\claude.exe`,
      chosen: false,
      desktopFound: true,
      codexFound: false,
      signedIn: true,
      cmdShim: false,
    }),
    setClaudePath: () => undefined,
    planConnection: () => PLAN,
    applyConnection: () => ({ written: [PLAN.changes[0]?.path], backups: [], manual: [] }),
    retryFailedJobs: () => 2,
    setSummariesPaused: () => undefined,
    scanNow: () => ({ copied: 4, waiting: 0 }),
    importBacklog: () => 38,
    exportEverything: () => ({ files: 120 }),
    countAll: () => ({ memories: 0, sessions: 0, projects: 0 }),
    listMemoryRows: () => [],
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

function Probe() {
  const [state, dispatch] = useAppState();
  return (
    <>
      <output data-testid="state">{JSON.stringify(state)}</output>
      <button
        type="button"
        onClick={() => dispatch({ type: "openSheet", sheet: "settings", target: "about" })}
      >
        Go to about
      </button>
    </>
  );
}

let client: QueryClient;
const kepler = {
  getGraphicsQuality: vi.fn<() => Promise<GraphicsQuality>>(),
  setGraphicsQuality: vi.fn<(value: GraphicsQuality) => Promise<void>>(),
  appInfo: vi.fn<() => Promise<AppInfo>>(),
  pickClaudeExe: vi.fn<() => Promise<string | null>>(),
  pickFolder: vi.fn<(purpose?: "link" | "export") => Promise<string | null>>(),
  openFolder: vi.fn<(path: string) => Promise<void>>(),
};

function renderSheet(over: Partial<AppState> = {}, withShell = false) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, false), sheet: "settings", ...over }}>
        {withShell ? <Shell /> : <SettingsSheet />}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

/** One section of the sheet, by its heading: each is its own page, opened from the index. */
async function section(name: string): Promise<HTMLElement> {
  const entry = SETTINGS.find((s) => s.title === name);
  if (entry && !screen.queryByRole("heading", { name, level: 2 })) {
    const index = await screen.findByRole("navigation", { name: "Settings sections" });
    fireEvent.click(within(index).getByRole("button", { name: entry.short ?? entry.title }));
  }
  const heading = await screen.findByRole("heading", { name, level: 2 });
  return heading.closest("section") as HTMLElement;
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
  serve();
  for (const fn of Object.values(kepler)) fn.mockReset();
  kepler.getGraphicsQuality.mockResolvedValue("auto");
  kepler.setGraphicsQuality.mockResolvedValue();
  kepler.appInfo.mockResolvedValue({
    version: "0.0.0",
    dataDir: DATA_DIR,
    logsDir: String.raw`C:\Users\me\Kepler\logs`,
  });
  kepler.openFolder.mockResolvedValue();
  Object.assign(window, { kepler });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Settings sheet", () => {
  it("has every section, in order, in the index on the left, each its own page, with no all-caps headings", async () => {
    renderSheet();
    expect(SETTINGS.map((s) => s.section)).toEqual([
      "graphics",
      "summaries",
      "background-work",
      "search-model",
      "claude",
      "desktop-instructions",
      "ignored-folders",
      "import",
      "data-folder",
      "backup",
      "outbound",
      "updates",
      "about",
    ]);
    const index = await screen.findByRole("navigation", { name: "Settings sections" });
    const entries = within(index).getAllByRole("button");
    expect(entries.map((b) => b.textContent)).toEqual(SETTINGS.map((s) => s.short ?? s.title));
    // It opens on the first page, and only that page shows.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      SETTINGS[0]?.title,
    ]);
    for (const [i, s] of SETTINGS.entries()) {
      fireEvent.click(entries[i] as HTMLElement);
      const headings = await screen.findAllByRole("heading", { level: 2 });
      expect(headings.map((h) => h.textContent)).toEqual([s.title]);
      expect(entries[i]?.getAttribute("aria-current")).toBe("page");
      expect(s.title).not.toBe(s.title.toUpperCase());
    }
  });

  it("renders through the shell's Settings slot", async () => {
    renderSheet({}, true);
    expect(await screen.findByRole("heading", { name: "Graphics quality", level: 2 })).toBeTruthy();
  });

  it("opens at its target's page and focuses its heading, again when the target changes", async () => {
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "backup" });
    const backupHeading = await screen.findByRole("heading", { name: "Backup", level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(backupHeading));

    await user.click(screen.getByRole("button", { name: "Go to about" }));
    const aboutHeading = await screen.findByRole("heading", { name: "About", level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(aboutHeading));
    expect(screen.queryByRole("heading", { name: "Backup", level: 2 })).toBeNull();

    // The index does the same.
    await user.click(
      within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("button", {
        name: "Import history",
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Import" })),
    );
  });
});

describe("Graphics quality", () => {
  it("graphics quality reads and writes the tier", async () => {
    kepler.getGraphicsQuality.mockResolvedValue("balanced");
    const user = userEvent.setup();
    renderSheet();
    const graphics = await section("Graphics quality");
    await waitFor(() =>
      expect(
        (within(graphics).getByRole("radio", { name: "Balanced" }) as HTMLInputElement).checked,
      ).toBe(true),
    );
    await user.click(within(graphics).getByRole("radio", { name: "Low" }));
    expect(kepler.setGraphicsQuality).toHaveBeenCalledWith("low");
    await waitFor(() =>
      expect(
        (within(graphics).getByRole("radio", { name: "Low" }) as HTMLInputElement).checked,
      ).toBe(true),
    );
  });
});

describe("Summaries", () => {
  it("offers haiku and sonnet and writes the choice", async () => {
    const user = userEvent.setup();
    renderSheet();
    const summaries = await section("Summaries");
    const select = (await within(summaries).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("haiku"));
    expect([...select.options].map((o) => o.value)).toEqual(["haiku", "sonnet"]);
    await user.selectOptions(select, "sonnet");
    await waitFor(() => expect(called("setSummaryModel")).toHaveLength(1));
    expect(called("setSummaryModel")[0]?.params).toEqual({ model: "sonnet" });
  });

  it("shows a model set by hand in config.json and writes nothing until another is chosen", async () => {
    host.handlers.getSummaryModel = () => ({
      model: "claude-opus-4",
      choices: ["haiku", "sonnet"],
    });
    renderSheet();
    const summaries = await section("Summaries");
    const select = (await within(summaries).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("claude-opus-4"));
    expect(select.selectedOptions[0]?.textContent).toContain("set in config.json");
    expect(called("setSummaryModel")).toHaveLength(0);
  });

  it("when Claude isn't ready, says to sign in and then choose Retry, which releases the wait", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, failed: 0, waitingForClaude: 3 });
    const user = userEvent.setup();
    renderSheet();
    const summaries = await section("Summaries");
    expect(await within(summaries).findByText(/3 sessions are waiting for Claude/)).toBeTruthy();
    expect(summaries.textContent).toMatch(/sign in to Claude/i);
    expect(summaries.textContent).toMatch(/don't start again by themselves/);
    await user.click(within(summaries).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(called("retryFailedJobs")).toHaveLength(1));
  });
});

describe("Connect to Claude", () => {
  /** The row of one Claude app in the Claude section. */
  const row = async (claude: HTMLElement, name: string) =>
    (await within(claude).findByText(name)).closest("li") as HTMLElement;

  it("one click connects every Claude app that needs it, in turn, and says what's next", async () => {
    // Claude Code not connected, Claude Desktop connected: only Claude Code is planned.
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    expect(await within(await row(claude, "Claude Code")).findByText("Not connected")).toBeTruthy();
    expect(within(await row(claude, "Claude Desktop")).getByText("Connected")).toBeTruthy();
    await user.click(within(claude).getByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Claude Code is connected/)).toBeTruthy();
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
    ]);
    expect(called("applyConnection").at(-1)?.params).toEqual({ token: PLAN.token });
    // The plan's warnings are still shown, after the fact; nothing asks for a second click.
    expect(within(claude).getByText(/Git Bash was not found/)).toBeTruthy();
    expect(within(claude).queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("lists Codex when it is on this PC, with its own button, and leaves it out of Connect to Claude", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, codex: "out_of_date" });
    const base = host.handlers.claudeStatus as () => object;
    host.handlers.claudeStatus = () => ({ ...base(), codexFound: true });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    const codex = await row(claude, "Codex");
    expect(within(codex).getByText("Needs reconnecting")).toBeTruthy();
    await user.click(within(claude).getByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Claude Code is connected/)).toBeTruthy();
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
    ]);
    await user.click(within(codex).getByRole("button", { name: "Connect Codex" }));
    expect(await within(claude).findByText(/Codex is connected/)).toBeTruthy();
    expect(called("planConnection").at(-1)?.params).toEqual({ client: "codex", action: "connect" });
  });

  it("hides Codex when it is not on this PC and has nothing of Kepler's", async () => {
    renderSheet();
    const claude = await section("Claude");
    await within(claude).findByText("Claude Code");
    expect(within(claude).queryByText("Codex")).toBeNull();
  });

  it("connects both when neither is, Claude Code first, and tells each one's next step", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, claudeDesktop: "not_connected" });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(await within(claude).findByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Restart Claude Desktop/)).toBeTruthy();
    expect(within(claude).getByText(/Claude Code is connected/)).toBeTruthy();
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
      { client: "claude-desktop", action: "connect" },
    ]);
  });

  it("leaves out a Claude app that isn't on this PC, and says so", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, claudeDesktop: "not_connected" });
    host.handlers.claudeStatus = () => ({
      found: true,
      path: String.raw`C:\Users\me\.local\bin\claude.exe`,
      chosen: false,
      desktopFound: false,
      codexFound: false,
      signedIn: true,
      cmdShim: false,
    });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    expect(
      await within(await row(claude, "Claude Desktop")).findByText("Not found on this PC"),
    ).toBeTruthy();
    await user.click(within(claude).getByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Claude Code is connected/)).toBeTruthy();
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
    ]);
  });

  it("a config that changed between plan and write is planned again once, then written", async () => {
    let applies = 0;
    host.handlers.applyConnection = () => {
      applies++;
      if (applies === 1)
        throw new RpcError(
          "A Claude config file changed after you looked at it.",
          "config_changed",
        );
      return { written: [], backups: [], manual: [] };
    };
    host.handlers.planConnection = () => ({
      ...PLAN,
      token: `plan-${called("planConnection").length}`,
    });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(await within(claude).findByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Claude Code is connected/)).toBeTruthy();
    expect(called("applyConnection").map((c) => c.params)).toEqual([
      { token: "plan-1" },
      { token: "plan-2" },
    ]);
  });

  it("Review the changes shows the exact diff and writes nothing", async () => {
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    const review = await within(claude).findByRole("button", { name: "Review the changes" });
    await user.click(review);
    expect(await within(claude).findByText(PLAN.changes[0]?.path as string)).toBeTruthy();
    expect(claude.textContent).toContain('+ "SessionStart": [kepler hook session-start]');
    expect(review.getAttribute("aria-expanded")).toBe("true");
    await user.click(review);
    expect(within(claude).queryByText(PLAN.changes[0]?.path as string)).toBeNull();
    expect(called("applyConnection")).toHaveLength(0);
  });

  it("Claude Code not found: Locate claude.exe… remembers the file, then Connect is offered", async () => {
    let found = false;
    host.handlers.jobStatus = () => ({ ...STATUS, claudeDesktop: "connected" });
    host.handlers.claudeStatus = () =>
      found
        ? {
            found: true,
            path: String.raw`D:\tools\claude.exe`,
            chosen: true,
            desktopFound: true,
            codexFound: false,
            signedIn: true,
            cmdShim: false,
          }
        : {
            found: false,
            path: null,
            chosen: false,
            desktopFound: true,
            codexFound: false,
            signedIn: null,
            cmdShim: false,
          };
    host.handlers.setClaudePath = () => {
      found = true;
    };
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    expect(await within(claude).findByText(/can't find Claude Code/)).toBeTruthy();
    expect(within(await row(claude, "Claude Code")).getByText("Not found on this PC")).toBeTruthy();
    expect(within(claude).queryByRole("button", { name: "Connect to Claude" })).toBeNull();
    await user.click(within(claude).getByRole("button", { name: "Locate claude.exe…" }));
    await waitFor(() =>
      expect(called("setClaudePath")[0]?.params).toEqual({ path: String.raw`D:\tools\claude.exe` }),
    );
    expect(await within(claude).findByRole("button", { name: "Connect to Claude" })).toBeTruthy();
    expect(within(claude).queryByText(/can't find Claude Code/)).toBeNull();
  });

  it("Claude Code not found: Check again asks again", async () => {
    host.handlers.claudeStatus = () => ({
      found: false,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
      signedIn: null,
      cmdShim: false,
    });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(await within(claude).findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(called("claudeStatus").length).toBeGreaterThan(1));
  });

  it("Disconnect is per app, and a refusal (a development build) shows as its sentence", async () => {
    host.handlers.planConnection = () => {
      throw new RpcError(
        "Connecting from a development build is not allowed unless KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG and KEPLER_CLAUDE_BIN all point at a sandbox. Run `kepler connect` from a terminal.",
        "invalid",
      );
    };
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(
      await within(claude).findByRole("button", { name: "Disconnect Claude Desktop" }),
    );
    expect((await within(claude).findByRole("alert")).textContent).toBe(
      "Connecting from a development build is not allowed unless KEPLER_CLAUDE_HOME, KEPLER_DESKTOP_CONFIG and KEPLER_CLAUDE_BIN all point at a sandbox. Run `kepler connect` from a terminal.",
    );
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-desktop", action: "disconnect" },
    ]);
    expect(called("applyConnection")).toHaveLength(0);
  });

  it("on disconnect, the commands to run by hand say remove", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, claudeCode: "connected" });
    const remove = "claude plugin uninstall kepler@kepler --scope user";
    host.handlers.planConnection = () => ({ ...PLAN, manual: [remove] });
    host.handlers.applyConnection = () => ({ written: [], backups: [], manual: [remove] });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(await within(claude).findByRole("button", { name: "Disconnect Claude Code" }));
    expect(await within(claude).findByText(/Claude Code is disconnected/)).toBeTruthy();
    expect(within(claude).getByText(/can't remove its plugin/)).toBeTruthy();
    expect(claude.textContent).not.toMatch(/can't install/);
  });

  it("nothing to change says so and writes nothing", async () => {
    host.handlers.planConnection = () => ({ ...PLAN, changes: [] });
    const user = userEvent.setup();
    renderSheet();
    const claude = await section("Claude");
    await user.click(await within(claude).findByRole("button", { name: "Connect to Claude" }));
    expect(await within(claude).findByText(/Claude Code was already connected/)).toBeTruthy();
    expect(called("applyConnection")).toHaveLength(0);
  });

  it("everything connected: no Connect button, one Disconnect per app", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, claudeCode: "connected" });
    renderSheet();
    const claude = await section("Claude");
    expect(
      await within(claude).findByText(/Every Claude app on this PC shares your memory/),
    ).toBeTruthy();
    expect(within(claude).queryByRole("button", { name: "Connect to Claude" })).toBeNull();
    expect(within(claude).getByRole("button", { name: "Disconnect Claude Code" })).toBeTruthy();
    expect(within(claude).getByRole("button", { name: "Disconnect Claude Desktop" })).toBeTruthy();
  });

  it("the Claude Desktop instructions can be copied", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const user = userEvent.setup();
    renderSheet();
    const instructions = await section("Claude Desktop instructions");
    expect(await within(instructions).findByText("I keep my memory in Kepler.")).toBeTruthy();
    // user-event installs its own clipboard on setup; put the spy back after it.
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(instructions).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("I keep my memory in Kepler.");
    expect(await within(instructions).findByText("Copied")).toBeTruthy();
  });
});

describe("Ignored folders", () => {
  it("lists them, each with Un-ignore", async () => {
    const user = userEvent.setup();
    renderSheet();
    const ignored = await section("Ignored folders");
    expect(await within(ignored).findByText(String.raw`C:\Temp\scratch`)).toBeTruthy();
    await user.click(within(ignored).getByRole("button", { name: "Un-ignore" }));
    await waitFor(() => expect(called("unignorePath")).toHaveLength(1));
    expect(called("unignorePath")[0]?.params).toEqual({ path: String.raw`C:\Temp\scratch` });
  });
});

describe("Background work", () => {
  it("background work shows counts; Retry failed and Pause call their methods", async () => {
    const user = userEvent.setup();
    renderSheet();
    const work = await section("Background work");
    await within(work).findByText("Failed");
    const count = (label: string) =>
      within(work).getByText(label).closest("div")?.querySelector("dd")?.textContent;
    expect(count("Waiting")).toBe("3");
    expect(count("Running")).toBe("1");
    expect(count("Failed")).toBe("2");

    await user.click(within(work).getByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(called("retryFailedJobs")).toHaveLength(1));
    await user.click(within(work).getByRole("button", { name: "Pause summaries" }));
    await waitFor(() => expect(called("setSummariesPaused")).toHaveLength(1));
    expect(called("setSummariesPaused")[0]?.params).toEqual({ paused: true });
  });

  it("while paused, offers Resume", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, paused: true });
    const user = userEvent.setup();
    renderSheet();
    const work = await section("Background work");
    await user.click(await within(work).findByRole("button", { name: "Resume summaries" }));
    await waitFor(() => expect(called("setSummariesPaused")[0]?.params).toEqual({ paused: false }));
  });
});

describe("Import", () => {
  it("shows the counts; Scan now copies, and Summarize older sessions shows the count first", async () => {
    const user = userEvent.setup();
    renderSheet();
    const imports = await section("Import");
    expect(await within(imports).findByText(/214 sessions imported, 170 summarized/)).toBeTruthy();
    await user.click(within(imports).getByRole("button", { name: "Scan now" }));
    expect(await within(imports).findByText(/Copied 4 transcripts/)).toBeTruthy();

    await user.click(within(imports).getByRole("button", { name: "Summarize older sessions" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("38");
    expect(called("importBacklog")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Summarize" }));
    await waitFor(() => expect(called("importBacklog")).toHaveLength(1));
    expect(await within(imports).findByText(/Queued 38 summaries/)).toBeTruthy();
  });
});

describe("Data folder", () => {
  it("Data folder shows the path with Open in Explorer", async () => {
    const user = userEvent.setup();
    renderSheet();
    const data = await section("Data folder");
    expect(await within(data).findByText(DATA_DIR)).toBeTruthy();
    await user.click(within(data).getByRole("button", { name: "Open in Explorer" }));
    expect(kepler.openFolder).toHaveBeenCalledWith(DATA_DIR);
  });

  it("says why Explorer couldn't open it", async () => {
    kepler.openFolder.mockRejectedValue(new Error("That folder isn't there any more."));
    const user = userEvent.setup();
    renderSheet();
    const data = await section("Data folder");
    await within(data).findByText(DATA_DIR);
    await user.click(within(data).getByRole("button", { name: "Open in Explorer" }));
    expect((await within(data).findByRole("alert")).textContent).toBe(
      "That folder isn't there any more.",
    );
  });
});

describe("Backup", () => {
  it("backup: Back up now lists the new file; Restore asks to confirm", async () => {
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    // It says what a backup holds.
    expect(backups.textContent).toMatch(/kepler\.db/);
    expect(backups.textContent).toMatch(/not .*documents.*transcripts|documents or transcripts/);
    const list = () => within(backups).getAllByRole("listitem");
    await waitFor(() => expect(list()).toHaveLength(1));

    await user.click(within(backups).getByRole("button", { name: "Back up now" }));
    await waitFor(() => expect(list()).toHaveLength(2));
    expect(called("backupNow")).toHaveLength(1);

    // Restore asks first; Cancel restores nothing.
    const restoreButtons = within(backups).getAllByRole("button", { name: /^Restore/ });
    await user.click(restoreButtons[1] as HTMLElement);
    let dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(called("restoreBackup")).toHaveLength(0);

    await user.click(restoreButtons[1] as HTMLElement);
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(called("restoreBackup")).toHaveLength(1));
    expect(called("restoreBackup")[0]?.params).toEqual({
      path: `${BACKUPS}\\kepler-20261203-080000-000.db`,
    });
    // It reports the backup it made of what was there before.
    expect(await within(backups).findByText(/kepler-20261204-101600-000\.db/)).toBeTruthy();
  });

  it("changes the daily backup and how many to keep", async () => {
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    const daily = (await within(backups).findByRole("checkbox", {
      name: "Back up every day",
    })) as HTMLInputElement;
    await waitFor(() => expect(daily.checked).toBe(true));
    await user.click(daily);
    await waitFor(() => expect(called("setBackupSettings")[0]?.params).toEqual({ daily: false }));
    const keep = within(backups).getByLabelText("Backups to keep");
    await user.clear(keep);
    await user.type(keep, "3");
    await user.tab();
    await waitFor(() => expect(called("setBackupSettings").at(-1)?.params).toEqual({ keep: 3 }));
  });

  it("exports everything into a folder the person picks", async () => {
    kepler.pickFolder.mockResolvedValue(String.raw`D:\Export`);
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    await user.click(within(backups).getByRole("button", { name: "Export everything…" }));
    expect(kepler.pickFolder).toHaveBeenCalledWith("export");
    await waitFor(() =>
      expect(called("exportEverything")[0]?.params).toEqual({ dir: String.raw`D:\Export` }),
    );
    expect(await within(backups).findByText(/120 files/)).toBeTruthy();
  });
});

describe("Backup while a long call runs (fix round 1)", () => {
  /** A host answer the test sends when it wants. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("a restore can't be started twice while one runs, says it is working, and reports the safety backup when it ends late", async () => {
    const answer = deferred<{ safetyBackup: string }>();
    host.handlers.restoreBackup = () => answer.promise;
    const user = userEvent.setup();
    const first = renderSheet();
    let backups = await section("Backup");
    const restoreButton = () =>
      within(backups).getAllByRole("button", { name: /^Restore the backup/ })[0] as HTMLElement;
    await waitFor(() => expect(restoreButton()).toBeTruthy());
    await user.click(restoreButton());
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(called("restoreBackup")).toHaveLength(1));

    // The dialog has done its asking: it closes, and the section says the restore is running.
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(backups).getByText(/Restoring/)).toBeTruthy();
    expect((restoreButton() as HTMLButtonElement).disabled).toBe(true);
    await user.click(restoreButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(called("restoreBackup")).toHaveLength(1);

    // Settings closed and opened again meanwhile: the restore is still known to be running.
    first.unmount();
    renderSheet();
    backups = await section("Backup");
    expect(await within(backups).findByText(/Restoring/)).toBeTruthy();
    await waitFor(() => expect((restoreButton() as HTMLButtonElement).disabled).toBe(true));

    // Long after 10 s the host answers: the safety backup is reported.
    await act(async () =>
      answer.resolve({ safetyBackup: `${BACKUPS}\\kepler-20261204-120000-000.db` }),
    );
    expect(await within(backups).findByText(/kepler-20261204-120000-000\.db/)).toBeTruthy();
    expect((restoreButton() as HTMLButtonElement).disabled).toBe(false);
    expect(called("restoreBackup")).toHaveLength(1);
  });

  it("when even the long limit runs out, it says the restore may still be running, not that it failed", async () => {
    host.handlers.restoreBackup = () => {
      throw new RpcError(
        "Kepler's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    await user.click(
      (
        await within(backups).findAllByRole("button", { name: /^Restore the backup/ })
      )[0] as HTMLElement,
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Restore" }),
    );
    const said = await within(backups).findByText(/may still be running/);
    expect(said.textContent).toMatch(/backups list/);
    expect(said.textContent).not.toMatch(/fail/i);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Back up now, Export and Summarize older sessions say they may still be running after the long limit", async () => {
    const stillRunning = () => {
      throw new RpcError(
        "Kepler's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    host.handlers.backupNow = stillRunning;
    host.handlers.exportEverything = stillRunning;
    host.handlers.importBacklog = stillRunning;
    kepler.pickFolder.mockResolvedValue(String.raw`D:\Export`);
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    await user.click(await within(backups).findByRole("button", { name: "Back up now" }));
    expect(await within(backups).findByText(/backup may still be running/)).toBeTruthy();
    await user.click(within(backups).getByRole("button", { name: "Export everything…" }));
    expect(await within(backups).findByText(/export may still be running/)).toBeTruthy();

    const imports = await section("Import");
    await user.click(
      await within(imports).findByRole("button", { name: "Summarize older sessions" }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Summarize" }),
    );
    expect(await within(imports).findByText(/may still be running/)).toBeTruthy();
    for (const s of [backups, imports]) expect(s.textContent).not.toMatch(/fail/i);
  });

  it("Connect and Scan now say they may still be running after the long limit (M2)", async () => {
    const stillRunning = () => {
      throw new RpcError(
        "Kepler's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    host.handlers.applyConnection = stillRunning;
    host.handlers.scanNow = stillRunning;
    const user = userEvent.setup();
    renderSheet();
    const code = await section("Claude");
    await user.click(await within(code).findByRole("button", { name: "Connect to Claude" }));
    expect(
      await within(code).findByText(/Connecting Claude Code may still be running/),
    ).toBeTruthy();

    const imports = await section("Import");
    await user.click(await within(imports).findByRole("button", { name: "Scan now" }));
    expect(await within(imports).findByText(/scan may still be running/)).toBeTruthy();
    for (const s of [code, imports]) {
      expect(within(s).queryByRole("alert")).toBeNull();
      expect(s.textContent).not.toMatch(/fail/i);
    }
  });

  it("Back up now stays disabled and says it is working until the host answers", async () => {
    const answer = deferred<{ path: string }>();
    host.handlers.backupNow = () => answer.promise;
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    await user.click(await within(backups).findByRole("button", { name: "Back up now" }));
    const working = await within(backups).findByRole("button", { name: "Backing up…" });
    expect((working as HTMLButtonElement).disabled).toBe(true);
    await user.click(working);
    expect(called("backupNow")).toHaveLength(1);
    await act(async () => answer.resolve({ path: `${BACKUPS}\\kepler-20261204-130000-000.db` }));
    expect(
      await within(backups).findByText(/Backed up to kepler-20261204-130000-000\.db/),
    ).toBeTruthy();
  });
});

describe("What leaves this PC", () => {
  it("What leaves this PC lists the last outbound calls from logs\\network.log", async () => {
    renderSheet();
    const outbound = await section("What leaves this PC");
    expect(await within(outbound).findByText("summary of session abc via claude -p")).toBeTruthy();
    expect(within(outbound).getByText("model download start: Xenova/bge-m3")).toBeTruthy();
    expect(called("outboundLog").length).toBeGreaterThan(0);
  });
});

describe("fresh reads", () => {
  it("reads the log, backups and import counts again each time Settings opens: other processes write them", async () => {
    const visit = async () => {
      await section("What leaves this PC");
      await screen.findByText("summary of session abc via claude -p");
      await section("Backup");
      await section("Import");
    };
    const first = renderSheet();
    await visit();
    first.unmount();
    const before = {
      outbound: called("outboundLog").length,
      backups: called("listBackups").length,
      imports: called("importStatus").length,
    };
    renderSheet();
    await visit();
    await waitFor(() => expect(called("outboundLog").length).toBeGreaterThan(before.outbound));
    await waitFor(() => expect(called("listBackups").length).toBeGreaterThan(before.backups));
    await waitFor(() => expect(called("importStatus").length).toBeGreaterThan(before.imports));
  });
});

describe("About", () => {
  it("About lists the texture credit: Solar System Scope, CC BY 4.0, with a link", async () => {
    renderSheet();
    const about = await section("About");
    const credit = await within(about).findByRole("link", { name: "Solar System Scope" });
    expect(credit.getAttribute("href")).toMatch(/^https:\/\/www\.solarsystemscope\.com\//);
    expect(credit.getAttribute("target")).toBe("_blank");
    const licence = within(about).getByRole("link", { name: "CC BY 4.0" });
    expect(licence.getAttribute("href")).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(await within(about).findByText(/Version 0\.0\.0/)).toBeTruthy();
  });

  it("credits every source in the texture manifest, each with its licence", async () => {
    renderSheet();
    const about = await section("About");
    await within(about).findByRole("link", { name: "Solar System Scope" });
    expect(textureManifest.credits.length).toBeGreaterThan(0);
    for (const { source, licence } of textureManifest.credits) {
      const link = within(about).getByRole("link", { name: source });
      expect(link.getAttribute("href")).toMatch(/^https:\/\//);
      // The licence sits in the same sentence as its source.
      expect(link.closest("p")?.textContent ?? "").toContain(licence);
    }
  });

  it("opens the log folder", async () => {
    const user = userEvent.setup();
    renderSheet();
    const about = await section("About");
    await act(async () => {});
    await user.click(await within(about).findByRole("button", { name: "Open log folder" }));
    expect(kepler.openFolder).toHaveBeenCalledWith(String.raw`C:\Users\me\Kepler\logs`);
  });
});
