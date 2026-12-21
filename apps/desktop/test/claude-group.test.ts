// Claude Code and Claude Desktop are one agent in Connected agents (sheets/settings/claude-group.ts):
// how many agents a list holds, how many are connected, the one line on the Claude row, and where
// the Claude row sits among the others.
import { describe, expect, it } from "vitest";
import type { ConnectClient } from "../src/renderer/src/data/agents";
import {
  agentCount,
  claudeSummary,
  connectedAgentCount,
  groupRows,
  inClaudeGroup,
  type Shown,
} from "../src/renderer/src/sheets/settings/claude-group";

const apps = (code: Shown, desktop: Shown) => [
  { client: "claude-code" as ConnectClient, shown: code },
  { client: "claude-desktop" as ConnectClient, shown: desktop },
];

describe("claudeSummary, over every Claude Code x Claude Desktop state", () => {
  const CODE = "Claude Code";
  const DESKTOP = "Claude Desktop";
  // [Claude Code, Claude Desktop, the line]
  const table: [Shown, Shown, string][] = [
    ["connected", "connected", "Connected in both Claude apps"],
    ["connected", "out_of_date", `${DESKTOP} needs reconnecting`],
    ["connected", "not_connected", `Connected in ${CODE} only`],
    ["connected", "missing", `Connected in ${CODE}`],
    ["out_of_date", "connected", `${CODE} needs reconnecting`],
    ["out_of_date", "out_of_date", `${CODE} and ${DESKTOP} need reconnecting`],
    ["out_of_date", "not_connected", `${CODE} needs reconnecting`],
    ["out_of_date", "missing", `${CODE} needs reconnecting`],
    ["not_connected", "connected", `Connected in ${DESKTOP} only`],
    ["not_connected", "out_of_date", `${DESKTOP} needs reconnecting`],
    ["not_connected", "not_connected", `${CODE} and ${DESKTOP} share one memory`],
    ["not_connected", "missing", "Not connected"],
    ["missing", "connected", `Connected in ${DESKTOP}`],
    ["missing", "out_of_date", `${DESKTOP} needs reconnecting`],
    ["missing", "not_connected", "Not connected"],
    ["missing", "missing", "Not connected"],
  ];

  it.each(table)("Code %s, Desktop %s: %s", (code, desktop, line) => {
    expect(claudeSummary(apps(code, desktop))).toBe(line);
  });

  it("reads only the rows it is given", () => {
    expect(claudeSummary([{ client: "claude-desktop", shown: "connected" }])).toBe(
      `Connected in ${DESKTOP}`,
    );
  });
});

describe("agentCount and connectedAgentCount", () => {
  it("counts both Claude apps once, and every other agent once", () => {
    expect(agentCount([])).toBe(0);
    expect(agentCount(["claude-code"])).toBe(1);
    expect(agentCount(["claude-desktop"])).toBe(1);
    expect(agentCount(["claude-code", "claude-desktop"])).toBe(1);
    expect(agentCount(["claude-code", "claude-desktop", "codex"])).toBe(2);
    expect(agentCount(["codex", "cursor", "claude-desktop"])).toBe(3);
  });

  it("counts Claude as connected when either app is", () => {
    const rows = (code: Shown, desktop: Shown, codex: Shown = "not_connected") => [
      ...apps(code, desktop),
      { client: "codex" as ConnectClient, shown: codex },
    ];
    expect(connectedAgentCount([])).toBe(0);
    expect(connectedAgentCount(rows("not_connected", "not_connected"))).toBe(0);
    expect(connectedAgentCount(rows("connected", "not_connected"))).toBe(1);
    expect(connectedAgentCount(rows("not_connected", "connected"))).toBe(1);
    expect(connectedAgentCount(rows("connected", "connected"))).toBe(1);
    expect(connectedAgentCount(rows("connected", "connected", "connected"))).toBe(2);
    // A Claude app that needs a look isn't connected.
    expect(connectedAgentCount(rows("out_of_date", "out_of_date"))).toBe(0);
  });
});

describe("inClaudeGroup", () => {
  it("is true for both Claude apps and nothing else", () => {
    expect(inClaudeGroup("claude-code")).toBe(true);
    expect(inClaudeGroup("claude-desktop")).toBe(true);
    expect(inClaudeGroup("codex")).toBe(false);
  });
});

describe("groupRows", () => {
  const rows = (...clients: ConnectClient[]) => clients.map((client) => ({ client }));
  const shape = (clients: ConnectClient[]) =>
    groupRows(rows(...clients)).map((item) =>
      item.kind === "one" ? item.row.client : item.rows.map((r) => r.client),
    );

  it("puts the Claude row where its first app sorted, with both apps under it", () => {
    expect(shape(["codex", "claude-desktop", "cursor", "claude-code", "zed"])).toEqual([
      "codex",
      ["claude-desktop", "claude-code"],
      "cursor",
      "zed",
    ]);
    expect(shape(["claude-code", "codex", "claude-desktop"])).toEqual([
      ["claude-code", "claude-desktop"],
      "codex",
    ]);
  });

  it("keeps the order of the other agents", () => {
    expect(shape(["zed", "cursor", "claude-code", "claude-desktop", "codex"])).toEqual([
      "zed",
      "cursor",
      ["claude-code", "claude-desktop"],
      "codex",
    ]);
  });

  it("groups one Claude app by itself", () => {
    expect(shape(["codex", "claude-desktop"])).toEqual(["codex", ["claude-desktop"]]);
  });

  it("makes no group when no Claude app is in the list", () => {
    expect(shape(["cursor", "codex"])).toEqual(["cursor", "codex"]);
    expect(groupRows([])).toEqual([]);
  });
});
