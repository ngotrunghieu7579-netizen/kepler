// One table names and draws every agent (data/agents.ts): Settings, the labels, the project page,
// the chip and Ctrl+K all read it, so a new agent shows up everywhere the first three do.
import type { ClientStatus, ConnectionStatus } from "@kepler/backend/protocol";
import { describe, expect, it } from "vitest";
import {
  AGENT_INFO,
  agentName,
  CONFIG_AGENTS,
  CONNECT_CLIENTS,
  isConfigAgent,
} from "../src/renderer/src/data/agents";
import {
  clientStatus,
  installedToConnect,
  presence,
  staleAgent,
  staleAgents,
} from "../src/renderer/src/data/connect";
import { CLIENT_NAMES, runningText } from "../src/renderer/src/data/connect-copy";
import { COMMANDS, SETTINGS } from "../src/renderer/src/palette/commands";
import { groupResults } from "../src/renderer/src/palette/group";
import { BY, WHO } from "../src/renderer/src/panel/labels";
import { AGENT_NAME, agentOf, chartBand } from "../src/renderer/src/sheets/project-stats";

const s = (over: Partial<ClientStatus> = {}): ClientStatus => ({
  present: true,
  state: "not_connected",
  verified: null,
  matches: null,
  ...over,
});

function status(over: Partial<ConnectionStatus> = {}): ConnectionStatus {
  return {
    claudeCode: {
      ...s({ state: "connected" }),
      claudePath: "C:/claude.exe",
      viaShim: false,
      gitBash: true,
    },
    claudeDesktop: { ...s({ state: "connected" }), needsFirstStart: false, running: false },
    codex: s({ present: false }),
    run: null,
    ...over,
  };
}

describe("the agent table", () => {
  it("names every agent, with an https site and a mark or a monogram", () => {
    expect(CONNECT_CLIENTS).toEqual([
      "claude-code",
      "claude-desktop",
      "codex",
      "cursor",
      "copilot",
      "gemini-cli",
      "antigravity",
      "zed",
    ]);
    // Every agent has a mark now; Antigravity's comes from LobeHub Icons.
    expect(AGENT_INFO.antigravity.mark).not.toBeNull();
    for (const client of CONNECT_CLIENTS) {
      expect(AGENT_INFO[client].name.length).toBeGreaterThan(0);
      expect(AGENT_INFO[client].homepage).toMatch(/^https:\/\//);
      expect(CLIENT_NAMES[client]).toBe(AGENT_INFO[client].name);
    }
    expect(CONFIG_AGENTS.every(isConfigAgent)).toBe(true);
    expect(isConfigAgent("codex")).toBe(false);
  });

  it("every agent has a name in history lines, sentences and the project page", () => {
    for (const client of CONNECT_CLIENTS) {
      expect(WHO[client]).toBe(agentName(client));
      expect(BY[client]).toBe(agentName(client));
      expect(AGENT_NAME[client]).toBe(agentName(client));
    }
  });

  it("a memory saved by a new agent is its own; its chart band is Other agents", () => {
    const row = { source: "cursor" as const, sessionId: null, createdAt: "2026-12-12T09:00:00Z" };
    expect(agentOf(row, new Map())).toBe("cursor");
    expect(chartBand("cursor")).toBe("other");
    expect(chartBand("codex")).toBe("codex");
    expect(AGENT_NAME.other).toBe("Other agents");
  });
});

describe("the store reads every agent's status", () => {
  it("an agent a back end from before it doesn't report is not on this PC", () => {
    const old = status();
    expect(clientStatus(old, "zed")).toMatchObject({ present: false, state: "not_connected" });
    expect(presence(old, "zed")).toBe(false);
  });

  it("Connect all installed names every agent on this PC that isn't connected, in order", () => {
    const st = status({
      codex: s({ state: "out_of_date" }),
      agents: { cursor: s(), zed: s({ state: "connected" }), copilot: s({ present: false }) },
    });
    expect(installedToConnect(st)).toEqual(["codex", "cursor"]);
    expect(installedToConnect(null)).toEqual([]);
  });

  it("leaves Claude Code out while Kepler can't find its program", () => {
    const st = status({
      claudeCode: { ...s(), claudePath: null, viaShim: false, gitBash: true },
      agents: { "gemini-cli": s() },
    });
    expect(installedToConnect(st)).toEqual(["gemini-cli"]);
  });

  it("the chip's news: another agent on this PC that is out of date, by name", () => {
    const st = status({
      agents: {
        copilot: s({ state: "out_of_date" }),
        zed: s({ present: false, state: "out_of_date" }),
      },
    });
    expect(staleAgents(st)).toEqual(["copilot"]);
    expect(staleAgent(st)).toBe("copilot");
    expect(staleAgent(status())).toBeNull();
  });

  it("a run going says which agent, or the Claude apps, or your agents", () => {
    const run = (clients: string[]) =>
      ({
        id: 1,
        kind: "connect",
        state: "running",
        startedAt: "",
        finishedAt: null,
        clients: clients.map((client) => ({ client })),
      }) as unknown as Parameters<typeof runningText>[0];
    expect(runningText(run(["cursor"]))).toBe("Connecting Cursor…");
    expect(runningText(run(["claude-code", "claude-desktop"]))).toBe("Connecting to Claude…");
    expect(runningText(run(["claude-code", "zed"]))).toBe("Connecting your agents…");
  });
});

describe("Ctrl+K", () => {
  it("finds Connect your agents by any agent's name, and the page by its own", () => {
    const base = { hits: [], projects: [], sessions: [], commands: COMMANDS, settings: SETTINGS };
    for (const query of ["cursor", "gemini", "vs code", "claude connect"]) {
      const titles = groupResults({ ...base, query }).flatMap((g) => g.items.map((i) => i.title));
      expect(titles).toContain("Connect your agents");
    }
    const titles = groupResults({ ...base, query: "connected agents" }).flatMap((g) =>
      g.items.map((i) => i.title),
    );
    expect(titles).toContain("Connected agents");
  });
});
