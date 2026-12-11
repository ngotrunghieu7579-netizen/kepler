// Every code the back end can send for a connect has words in the window (area 1, CF-7): a new
// code in the back end's lists fails here, so nothing ever shows a raw code.
import { describe, expect, it } from "vitest";
import { CONNECT_ACTIONS, CONNECT_WARNINGS } from "../../../packages/backend/src/connect/errors";
import {
  ACTION_LABELS,
  CHIP_TEXT,
  CONNECT_LABELS,
  DISCONNECT_TEXT,
  FAILURE_ACTIONS,
  FAILURE_TEXT,
  failureButton,
  failureText,
  GIT_FOR_WINDOWS_URL,
  NEXT_TEXT,
  normalizeFailure,
  RESTART_LABELS,
  RESTART_TEXT,
  RESULT_TEXT,
  SECTION_TEXT,
  STATUS_TEXT,
  STEP_TEXT,
  UPDATE_CLAUDE_CODE_URL,
  WARNING_ACTIONS,
  WARNING_TEXT,
  warningText,
} from "../src/renderer/src/data/connect-copy";

const codes = Object.keys(CONNECT_ACTIONS) as (keyof typeof CONNECT_ACTIONS)[];

/** Every sentence the copy module holds, flattened. */
function allText(): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (typeof value === "function") out.push(String(value("Claude Code")));
    else if (value && typeof value === "object")
      // A button's kind and link are for the code, not words on screen.
      for (const [k, v] of Object.entries(value)) if (k !== "kind" && k !== "href") walk(v);
  };
  for (const table of [
    FAILURE_TEXT,
    ACTION_LABELS,
    WARNING_TEXT,
    WARNING_ACTIONS,
    STEP_TEXT,
    NEXT_TEXT,
    RESTART_TEXT,
    RESTART_LABELS,
    RESULT_TEXT,
    DISCONNECT_TEXT,
    STATUS_TEXT,
    SECTION_TEXT,
    CONNECT_LABELS,
    CHIP_TEXT,
  ])
    walk(table);
  return out;
}

describe("the words for every connect code", () => {
  it("has one sentence for every error code the back end has, and no others", () => {
    expect(Object.keys(FAILURE_TEXT).sort()).toEqual([...codes].sort());
    for (const code of codes) expect(FAILURE_TEXT[code]).toMatch(/^[A-Z].*\.$/);
  });

  it("offers the back end's one action for each code, with a label for each action", () => {
    expect(FAILURE_ACTIONS).toEqual(CONNECT_ACTIONS);
    for (const action of new Set(Object.values(CONNECT_ACTIONS))) {
      if (action === "none") continue;
      expect(ACTION_LABELS[action]).toBeTruthy();
    }
  });

  it("has a sentence for every warning code the back end has, in a run and in a plan", () => {
    expect(Object.keys(WARNING_TEXT.run).sort()).toEqual([...CONNECT_WARNINGS].sort());
    expect(Object.keys(WARNING_TEXT.plan).sort()).toEqual([...CONNECT_WARNINGS].sort());
    // Every warning has a button but the Mac's "move Kepler to Applications": there's nothing to click.
    expect(Object.keys(WARNING_ACTIONS).sort()).toEqual(
      CONNECT_WARNINGS.filter((w) => w !== "app_not_installed").sort(),
    );
  });

  it("says the user's sentence when Git for Windows is missing", () => {
    expect(warningText("git_bash_missing", "run")).toBe(
      "Connected, but briefings and session capture need Git for Windows.",
    );
    expect(WARNING_ACTIONS.git_bash_missing).toEqual({
      kind: "link",
      label: "Get Git for Windows",
      href: GIT_FOR_WINDOWS_URL,
    });
    expect(GIT_FOR_WINDOWS_URL).toBe("https://git-scm.com/download/win");
  });

  it("never shows a raw code, a command or a file to edit", () => {
    for (const text of allText()) {
      expect(text).not.toMatch(/\b[a-z]+_[a-z_]+\b/); // a code such as config_invalid
      expect(text).not.toMatch(/claude (mcp|plugin|update)|config\.json|settings\.json|\.json\b/i);
      expect(text).not.toMatch(/\b(edit|run this|terminal|command)\b/i);
    }
  });

  it("says each restart result in one plain sentence with at most one thing to do (CF-19)", () => {
    for (const [reason, text] of Object.entries(RESTART_TEXT)) {
      // One sentence: one full stop, at the end.
      expect(text, reason).toMatch(/^[A-Z][^.]*\.$/);
      // Never two steps in a row ("Quit it…, then open it").
      expect(text, reason).not.toMatch(/\bthen\b/);
    }
  });

  it("turns anything it doesn't know into unknown, and never keeps a message", () => {
    expect(normalizeFailure(undefined)).toEqual({ code: "unknown", action: "try_again" });
    expect(normalizeFailure({ code: "made_up", action: "open_file" })).toEqual({
      code: "unknown",
      action: "try_again",
    });
    expect(
      normalizeFailure({ code: "config_invalid", action: "open_file", path: "C:/Users/a/x.json" }),
    ).toEqual({
      code: "config_invalid",
      action: "open_file",
      path: "C:/Users/a/x.json",
    });
    // A missing or wrong action comes from the code.
    expect(normalizeFailure({ code: "claude_too_old" })).toEqual({
      code: "claude_too_old",
      action: "update_claude_code",
    });
    expect(failureText("nonsense")).toBe(FAILURE_TEXT.unknown);
    // The unknown failure shows under any row, Codex's too: it names no app.
    expect(FAILURE_TEXT.unknown).not.toMatch(/Claude|Codex/);
  });

  it("gives each action one button: a link opens https, open_desktop falls back to Check again", () => {
    expect(failureButton({ code: "claude_too_old", action: "update_claude_code" })).toEqual({
      kind: "link",
      label: "Update Claude Code",
      href: UPDATE_CLAUDE_CODE_URL,
    });
    expect(UPDATE_CLAUDE_CODE_URL).toMatch(/^https:\/\//);
    expect(failureButton({ code: "desktop_first_start", action: "open_desktop" })).toEqual({
      kind: "check_again",
      label: "Check again",
    });
    expect(
      failureButton({ code: "config_invalid", action: "open_file", path: "C:/Users/a/a.json" }),
    ).toEqual({
      kind: "open_file",
      label: "Open the file",
      path: "C:/Users/a/a.json",
    });
    // Open the file with no file to open is Try again.
    expect(failureButton({ code: "config_invalid", action: "open_file" })).toEqual({
      kind: "try_again",
      label: "Try again",
    });
    expect(failureButton({ code: "claude_not_found", action: "locate_claude" })).toEqual({
      kind: "locate_claude",
      label: "Locate claude.exe…",
    });
    expect(failureButton({ code: "dev_build", action: "none" })).toBeNull();
  });
});
