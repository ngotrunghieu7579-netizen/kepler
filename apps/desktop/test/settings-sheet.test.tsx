import type { BackupInfo, HostMethod, ImportStatus, JobStatus } from "@kepler/backend/protocol";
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
import { resetConnectStore } from "../src/renderer/src/data/connect";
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

const backup = (name: string, time: string): BackupInfo => ({
  path: `${BACKUPS}\\${name}`,
  time,
  size: 2_400_000,
});

/** What the host answers; a test overrides single handlers after. */
function serve() {
  let backups = [backup("kepler-20261203-080000-000.db", "2026-12-03T08:00:00.000Z")];
  host.handlers = {
    detectorStatus: () => ({
      model: "off",
      small: false,
      multi: false,
      search: true,
      running: false,
      queued: 0,
      failed: false,
    }),
    jobStatus: () => STATUS,
    importStatus: () => IMPORT,
    getSummaryModel: () => ({ model: "haiku", choices: ["haiku", "sonnet"] }),
    setSummaryModel: (p) => ({ model: p.model, choices: ["haiku", "sonnet"] }),
    desktopInstructions: () => "I keep my memory in Memento.",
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
    connectionStatus: () => ({
      claudeCode: {
        present: true,
        state: "not_connected",
        verified: null,
        matches: null,
        claudePath: String.raw`C:\Users\me\.local\bin\claude.exe`,
        viaShim: false,
        gitBash: true,
      },
      claudeDesktop: {
        present: true,
        state: "connected",
        verified: true,
        matches: true,
        needsFirstStart: false,
        running: false,
      },
      codex: { present: false, state: "not_connected", verified: null, matches: null },
      run: null,
    }),
    connectRun: () => null,
    retryFailedJobs: () => 2,
    setSummariesPaused: () => undefined,
    scanNow: () => ({ copied: 4, waiting: 0 }),
    importBacklog: () => 38,
    exportEverything: () => ({ files: 120 }),
    countAll: () => ({ memories: 0, sessions: 0, projects: 0 }),
    listMemoryRows: () => [],
    handoff: (p) =>
      p.action === "policy" ? { revision: "1", restricted: false, connections: [], hours: 24 } : [],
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
  // The connect store outlives components: each test starts with a fresh one.
  resetConnectStore();
});

describe("the Settings sheet", () => {
  it("has every section, in order, in the searchable index, each its own page, with no all-caps headings", async () => {
    renderSheet();
    expect(SETTINGS.map((s) => s.section)).toEqual([
      "agents",
      "handoff-access",
      "appearance",
      "summaries",
      "background-work",
      "search-model",
      "conflicts",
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
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(SETTINGS[0]?.title);
    for (const s of SETTINGS) {
      await section(s.title);
      expect(
        within(index)
          .getByRole("button", { name: s.short ?? s.title })
          .getAttribute("aria-current"),
      ).toBe("page");
      const headings = await screen.findAllByRole("heading", { level: 2 });
      expect(headings.map((h) => h.textContent)).toEqual([s.title]);
      expect(s.title).not.toBe(s.title.toUpperCase());
    }
  });

  it("names each group's list by its heading, and the index is one Tab stop moved with the arrow keys", async () => {
    const user = userEvent.setup();
    renderSheet();
    const index = await screen.findByRole("navigation", { name: "Settings sections" });
    for (const list of within(index).getAllByRole("list")) {
      const labelledBy = list.getAttribute("aria-labelledby") ?? "";
      expect(labelledBy).not.toMatch(/\s/);
      expect(document.getElementById(labelledBy)?.tagName).toBe("H3");
    }
    const entries = within(index).getAllByRole("button");
    expect(entries.map((b) => b.tabIndex)).toEqual(entries.map((_, i) => (i === 0 ? 0 : -1)));
    entries[0]?.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(entries[1]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(entries.at(-1));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(entries.at(-1));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(entries[0]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(entries[0]);
    // Enter opens the page, and that entry becomes the one Tab stop.
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Handoff permissions", level: 2 }),
    ).toBeTruthy();
    const returned = within(
      screen.getByRole("navigation", { name: "Settings sections" }),
    ).getAllByRole("button");
    expect(returned.map((b) => b.tabIndex)).toEqual(returned.map((_, i) => (i === 1 ? 0 : -1)));
    expect(returned[1]?.getAttribute("aria-current")).toBe("page");
  });

  it("renders through the shell's Settings slot", async () => {
    renderSheet({ sheetTarget: "agents" }, true);
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Connected agents", level: 2 })).toBeTruthy();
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
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Import history" })),
    );
  });
});

it("does not expose scene settings in the sidebar or palette", () => {
  renderSheet();
  expect(screen.queryByText("Graphics quality")).toBeNull();
  expect(SETTINGS.some((s) => s.section === "graphics")).toBe(false);
  expect(kepler.setGraphicsQuality).not.toHaveBeenCalled();
});
describe("Summaries", () => {
  it("offers haiku and sonnet and writes the choice", async () => {
    const user = userEvent.setup();
    renderSheet();
    const summaries = await section("Summaries");
    const select = (await within(summaries).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("haiku"));
    expect([...select.options].map((o) => o.value)).toEqual(["haiku", "sonnet"]);
    // Shown by their names, not their ids.
    expect([...select.options].map((o) => o.textContent)).toEqual(["Haiku", "Sonnet"]);
    await user.selectOptions(select, "sonnet");
    await waitFor(() => expect(called("setSummaryModel")).toHaveLength(1));
    expect(called("setSummaryModel")[0]?.params).toEqual({ model: "sonnet" });
  });

  it("shows a model set by hand and writes nothing until another is chosen", async () => {
    host.handlers.getSummaryModel = () => ({
      model: "claude-opus-4",
      choices: ["haiku", "sonnet"],
    });
    renderSheet();
    const summaries = await section("Summaries");
    const select = (await within(summaries).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("claude-opus-4"));
    expect(select.selectedOptions[0]?.textContent).toContain("set by hand");
    expect(summaries.textContent).not.toMatch(/config\.json/);
    expect(called("setSummaryModel")).toHaveLength(0);
  });

  it("when Claude isn't ready, says to sign in and then choose Retry, which releases the wait", async () => {
    host.handlers.jobStatus = () => ({ ...STATUS, failed: 0, waitingForClaude: 3 });
    const user = userEvent.setup();
    renderSheet();
    const summaries = await section("Summaries");
    expect(await within(summaries).findByText(/3 sessions are waiting/)).toBeTruthy();
    expect(summaries.textContent).toMatch(/sign in to Claude/i);
    // As the back end does (B-M2): it tries again by itself after a wait; Retry starts them now.
    // No command to run, and no "don't start again by themselves".
    // (the wait's detail is the row's tooltip, not a line on the page)
    expect(summaries.querySelector('[title*="tries again by itself"]')).not.toBeNull();
    expect(summaries.textContent).not.toMatch(/don't start again|in a terminal/);
    await user.click(within(summaries).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(called("retryFailedJobs")).toHaveLength(1));
  });
});

// Settings > Claude and the Claude Desktop paragraph: test/claude-section.test.tsx.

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
    // Each count is a row: its name and line on the left, the number on the right.
    const count = (label: string) =>
      within(work).getByText(label).closest("div")?.parentElement?.lastElementChild?.textContent;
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
    const imports = await section("Import history");
    // Label and value rows: the counts sit beside what they count.
    const value = (el: HTMLElement) =>
      el.closest("div")?.parentElement?.lastElementChild?.textContent;
    expect(value(await within(imports).findByText("Sessions imported"))).toBe("214");
    expect(value(within(imports).getByText("Summarized"))).toBe("170");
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
  it("Data folder never prints the path, and opens it with Open data folder", async () => {
    const user = userEvent.setup();
    renderSheet();
    const data = await section("Data folder");
    expect(await within(data).findByRole("button", { name: "Open data folder" })).toBeTruthy();
    expect(data.textContent).not.toContain(DATA_DIR);
    await waitFor(() =>
      expect(
        (within(data).getByRole("button", { name: "Open data folder" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    await user.click(within(data).getByRole("button", { name: "Open data folder" }));
    expect(kepler.openFolder).toHaveBeenCalledWith(DATA_DIR);
  });

  it("says why Explorer couldn't open it", async () => {
    kepler.openFolder.mockRejectedValue(new Error("That folder isn't there any more."));
    const user = userEvent.setup();
    renderSheet();
    const data = await section("Data folder");
    await waitFor(() =>
      expect(
        (within(data).getByRole("button", { name: "Open data folder" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    await user.click(within(data).getByRole("button", { name: "Open data folder" }));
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
    // It says what a backup leaves out, with no file name.
    expect(backups.textContent).toMatch(/not .*documents.*transcripts|documents or transcripts/i);
    expect(backups.textContent).not.toMatch(/kepler\.db|\.json/);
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
    // It reports the backup it made of what was there before, without its file name.
    expect(
      await within(backups).findByText(/What you had before is kept as the newest backup/),
    ).toBeTruthy();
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

  it("sends the same number again after a save that failed", async () => {
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    const keep = (await within(backups).findByLabelText("Backups to keep")) as HTMLInputElement;
    await waitFor(() => expect(keep.value).toBe("7"));
    host.handlers.setBackupSettings = () => {
      throw new Error("The settings file is locked.");
    };
    await user.clear(keep);
    await user.type(keep, "3");
    await user.tab();
    await waitFor(() => expect(called("setBackupSettings")).toHaveLength(1));
    await within(backups).findByRole("alert");
    keep.focus();
    await user.tab();
    await waitFor(() => expect(called("setBackupSettings")).toHaveLength(2));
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
    expect(restoreButton().getAttribute("aria-disabled")).toBe("true");
    await user.click(restoreButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(called("restoreBackup")).toHaveLength(1);

    // Settings closed and opened again meanwhile: the restore is still known to be running.
    first.unmount();
    renderSheet();
    backups = await section("Backup");
    expect(await within(backups).findByText(/Restoring/)).toBeTruthy();
    await waitFor(() => expect(restoreButton().getAttribute("aria-disabled")).toBe("true"));

    // Long after 10 s the host answers: the safety backup is reported.
    await act(async () =>
      answer.resolve({ safetyBackup: `${BACKUPS}\\kepler-20261204-120000-000.db` }),
    );
    expect(
      await within(backups).findByText(/What you had before is kept as the newest backup/),
    ).toBeTruthy();
    expect(restoreButton().getAttribute("aria-disabled")).toBeNull();
    expect(called("restoreBackup")).toHaveLength(1);
  });

  it("when even the long limit runs out, it says the restore is still running while the host says so, not that it failed (G-26)", async () => {
    host.handlers.restoreBackup = () => {
      throw new RpcError(
        "Memento's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    host.handlers.restoreRunning = () => true;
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
    await waitFor(() => expect(called("restoreRunning").length).toBeGreaterThan(0));
    expect(within(backups).getByText(/^Restoring/)).toBeTruthy();
    expect(within(backups).queryByText(/fail/i)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Back up now, Export and Summarize older sessions say they may still be running after the long limit", async () => {
    const stillRunning = () => {
      throw new RpcError(
        "Memento's back end hasn't answered yet. It may still be working.",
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

    const imports = await section("Import history");
    await user.click(
      await within(imports).findByRole("button", { name: "Summarize older sessions" }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Summarize" }),
    );
    expect(await within(imports).findByText(/may still be running/)).toBeTruthy();
    for (const s of [backups, imports]) expect(s.textContent).not.toMatch(/fail/i);
  });

  // Connect past the long limit is followed by its run now (claude-section.test.tsx).
  it("Scan now says it may still be running after the long limit (M2)", async () => {
    host.handlers.scanNow = () => {
      throw new RpcError(
        "Memento's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    const user = userEvent.setup();
    renderSheet();
    const imports = await section("Import history");
    await user.click(await within(imports).findByRole("button", { name: "Scan now" }));
    expect(await within(imports).findByText(/scan may still be running/)).toBeTruthy();
    expect(within(imports).queryByRole("alert")).toBeNull();
    expect(imports.textContent).not.toMatch(/fail/i);
  });

  it("Back up now stays disabled and says it is working until the host answers", async () => {
    const answer = deferred<{ path: string }>();
    host.handlers.backupNow = () => answer.promise;
    const user = userEvent.setup();
    renderSheet();
    const backups = await section("Backup");
    await user.click(await within(backups).findByRole("button", { name: "Back up now" }));
    const working = await within(backups).findByRole("button", { name: "Backing up…" });
    expect(working.getAttribute("aria-disabled")).toBe("true");
    await user.click(working);
    expect(called("backupNow")).toHaveLength(1);
    await act(async () => answer.resolve({ path: `${BACKUPS}\\kepler-20261204-130000-000.db` }));
    expect(await within(backups).findByText("Backed up.")).toBeTruthy();
  });
});

describe("What leaves this PC", () => {
  it("What leaves this PC lists the last outbound calls from logs\\network.log", async () => {
    renderSheet();
    const outbound = await section("What leaves this PC");
    // The log's lines sit under a quiet row, shut until it is pressed.
    const recent = await within(outbound).findByRole("button", { name: /Recent calls/ });
    expect(recent.getAttribute("aria-expanded")).toBe("false");
    expect(within(outbound).queryByText("summary of session abc via claude -p")).toBeNull();
    await userEvent.click(recent);
    expect(recent.getAttribute("aria-expanded")).toBe("true");
    expect(await within(outbound).findByText("summary of session abc via claude -p")).toBeTruthy();
    expect(within(outbound).getByText("model download start: Xenova/bge-m3")).toBeTruthy();
    expect(called("outboundLog").length).toBeGreaterThan(0);
  });
});

describe("fresh reads", () => {
  it("reads the log, backups and import counts again each time Settings opens: other processes write them", async () => {
    const visit = async () => {
      const outbound = await section("What leaves this PC");
      const recent = await within(outbound).findByRole("button", { name: /Recent calls/ });
      if (recent.getAttribute("aria-expanded") === "false") await userEvent.click(recent);
      await screen.findByText("summary of session abc via claude -p");
      await section("Backup");
      await section("Import history");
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

describe("no code in Settings", () => {
  // A person never has to read a file, a path, JSON or a command to use Settings. The only paths
  // that may show are their own folders (ignored folders, a project's folder), and none are seeded.
  const KEPLER_PATH =
    /[A-Za-z]:\\|\.json\b|\\Kepler|kepler\.db|\.log\b|config\.|\.local\\|\bkepler (mcp|connect|import)\b/i;

  it("every page, opened with its data in, has no <pre>, no <code> and no Kepler file or path", async () => {
    host.handlers.listIgnoredPaths = () => [];
    renderSheet();
    for (const s of SETTINGS) {
      await section(s.title);
      const heading = await screen.findByRole("heading", { name: s.title, level: 2 });
      const page = heading.closest("section") as HTMLElement;
      // Let the page's own reads come back before looking.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(page.querySelectorAll("pre, code"), `${s.title}: <pre> or <code>`).toHaveLength(0);
      expect(page.textContent ?? "", `${s.title}: a Memento path, file or command`).not.toMatch(
        KEPLER_PATH,
      );
    }
  });

  it("the data folder's location is a button, not text: About and Data folder", async () => {
    renderSheet();
    for (const name of ["Data folder", "About"]) {
      const page = await section(name);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(page.textContent).not.toContain(DATA_DIR);
      expect(within(page).getByRole("button", { name: "Open data folder" })).toBeTruthy();
    }
  });

  it("More options stay shut, inert and out of the accessibility tree until pressed, and press again to fold", async () => {
    const user = userEvent.setup();
    renderSheet();
    const summaries = await section("Summaries");
    const more = within(summaries).getByRole("button", { name: /More options/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // Shut: the rarely used control isn't reachable.
    expect(within(summaries).queryByRole("button", { name: "Locate claude.exe…" })).toBeNull();
    await user.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(within(summaries).getByRole("button", { name: "Locate claude.exe…" })).toBeTruthy();
    await user.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(within(summaries).queryByRole("button", { name: "Locate claude.exe…" })).toBeNull();
  });
});
