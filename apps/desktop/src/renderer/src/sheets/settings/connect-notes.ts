// The lines under each client in Settings → Claude (area 1, part 2): what it is doing, or how it
// ended, each with at most one thing to do. Pure: they read the connect store's snapshot and give
// back words and buttons; ClaudeSection.tsx draws them. Every sentence is in data/connect-copy.ts.
import type {
  ClientStatus,
  ConnectFailureInfo,
  ConnectionStatus,
  ConnectRunClient,
} from "@kepler/backend/protocol";
import type { ConnectSnapshot, ConnectStore } from "../../data/connect";
import {
  CLIENT_NAMES,
  type ConnectButton,
  type ConnectClient,
  DISCONNECT_TEXT,
  FAILURE_TEXT,
  failureButton,
  failureText,
  GIT_FOR_WINDOWS_URL,
  NEXT_TEXT,
  nextText,
  normalizeFailure,
  RESTART_LABELS,
  RESTART_TEXT,
  RESULT_TEXT,
  restartText,
  SECTION_TEXT,
  STATUS_TEXT,
  STEP_TEXT,
  WARNING_ACTIONS,
  warningButton,
  warningText,
} from "../../data/connect-copy";

/** The store's actions the lines' buttons call. */
export type NoteActions = Pick<
  ConnectStore,
  "connectAll" | "disconnect" | "refreshStatus" | "restartDesktop"
>;

/** A button beside a line: something to do, a file to open, or a page to open in the browser. */
export type NoteButton =
  | {
      kind: "do";
      label: string;
      run: () => void;
      /** Starts something, so it waits while anything else is going (aria-disabled, never disabled). */
      blocked?: boolean;
      /**
       * Never given focus by Kepler itself (Restart Claude Desktop closes Desktop and any open chat,
       * so a repeated Enter must not reach it): its line takes focus instead, one Tab before it.
       */
      noAutoFocus?: boolean;
    }
  | { kind: "open_file"; label: string; path: string }
  | { kind: "link"; label: string; href: string };

/** One line under a client: what it is doing, or how it ended, and at most one thing to do. */
export interface Note {
  key: string;
  text: string;
  tone: "progress" | "done" | "failed";
  buttons: NoteButton[];
  /** Folders to name after the text, in mono (backups). */
  paths?: string[];
}

/** What a failure or warning button does here. */
export interface Handlers {
  tryAgain: () => void;
  checkAgain: () => void;
  locate: () => void;
  busy: boolean;
}

export function toNoteButton(button: ConnectButton, h: Handlers): NoteButton {
  switch (button.kind) {
    case "try_again":
      return { kind: "do", label: button.label, run: h.tryAgain, blocked: h.busy };
    case "check_again":
      return { kind: "do", label: button.label, run: h.checkAgain };
    case "locate_claude":
      return { kind: "do", label: button.label, run: h.locate };
    default:
      return button;
  }
}

export function failureNote(key: string, failure: ConnectFailureInfo | null, h: Handlers): Note {
  const info = failure ?? normalizeFailure(null);
  const button = failureButton(info);
  return {
    key,
    text: failureText(info.code),
    tone: "failed",
    buttons: button ? [toNoteButton(button, h)] : [],
  };
}

export function clientStatus(status: ConnectionStatus, client: ConnectClient): ClientStatus {
  if (client === "claude-code") return status.claudeCode;
  if (client === "claude-desktop") return status.claudeDesktop;
  return status.codex;
}

/** The lines for one client: a Disconnect going or done, else its part of the run, then the status's own. */
export function clientNotes(
  client: ConnectClient,
  snap: ConnectSnapshot,
  actions: NoteActions,
  locate: () => void,
  /** The run just ended and the status hasn't been read since: its lines show as they are. */
  runJustEnded: boolean,
): Note[] {
  const name = CLIENT_NAMES[client];
  const { status, run, disconnect, disconnecting, busy } = snap;
  const checkAgain = () => void actions.refreshStatus();

  if (disconnecting === client) {
    return [
      { key: "disconnecting", text: DISCONNECT_TEXT.working(name), tone: "progress", buttons: [] },
    ];
  }
  if (disconnect?.client === client) {
    switch (disconnect.kind) {
      case "done":
        return [
          { key: "done", text: DISCONNECT_TEXT.done(name), tone: "done", buttons: [] },
          ...backupNote(disconnect.backupFolders),
        ];
      case "nothing":
        return [{ key: "nothing", text: DISCONNECT_TEXT.nothing(name), tone: "done", buttons: [] }];
      case "left":
        return [
          {
            key: "left",
            text: DISCONNECT_TEXT.left(),
            tone: "failed",
            buttons: [{ kind: "do", label: "Locate claude.exe…", run: locate }],
          },
        ];
      case "still_running":
        return [
          {
            key: "still",
            text: DISCONNECT_TEXT.stillRunning(name),
            tone: "progress",
            buttons: [{ kind: "do", label: STATUS_TEXT.checkAgain, run: checkAgain }],
          },
        ];
      case "failed":
        return [
          failureNote("failed", disconnect.failure, {
            tryAgain: () => void actions.disconnect(client),
            checkAgain,
            locate,
            busy,
          }),
        ];
    }
  }

  const notes: Note[] = [];
  const found = run?.clients.find((c) => c.client === client);
  // A silent repair skips a client it may no longer touch (a Disconnect since): no line for it.
  const part = run?.kind === "repair" && found?.state === "skipped" ? undefined : found;
  const handlers: Handlers = {
    // Try again on a client's own line retries that client only (never both Claude apps).
    tryAgain: () => void actions.connectAll([client]),
    checkAgain,
    locate,
    busy,
  };
  // A finished run's "connected" line stands only while the status agrees (a later Disconnect,
  // or a Check again that finds it out of date, would contradict it), except in the moment
  // between the run's end and the status read it starts.
  const contradicted =
    part?.state === "connected" &&
    status !== null &&
    !runJustEnded &&
    clientStatus(status, client).state !== "connected";
  if (part && !contradicted) notes.push(...runNotes(part, snap, actions, handlers));
  if (!status) return notes;

  // Git for Windows, from the status (and the run's warning while the status can't tell): the
  // user's sentence, once (decision 2026-12-08).
  if (client === "claude-code") {
    const code = status.claudeCode;
    const warned = part?.warnings.includes("git_bash_missing") ?? false;
    const missing = code.gitBash === false || (warned && code.gitBash !== true);
    const connected = code.state === "connected" || part?.state === "connected";
    if (missing && connected) {
      const link = WARNING_ACTIONS.git_bash_missing;
      notes.push({
        key: "git",
        text: warningText("git_bash_missing", "run"),
        tone: "failed",
        buttons: [
          link?.kind === "link"
            ? link
            : { kind: "link", label: "Get Git for Windows", href: GIT_FOR_WINDOWS_URL },
          { kind: "do", label: STATUS_TEXT.checkAgain, run: checkAgain },
        ],
      });
    }
  }
  // An MSIX Claude Desktop that was never opened has nowhere for Kepler to write yet.
  if (
    client === "claude-desktop" &&
    status.claudeDesktop.present &&
    status.claudeDesktop.needsFirstStart &&
    part?.failure?.code !== "desktop_first_start"
  ) {
    notes.push({
      key: "first-start",
      text: FAILURE_TEXT.desktop_first_start,
      tone: "failed",
      buttons: [{ kind: "do", label: STATUS_TEXT.checkAgain, run: checkAgain }],
    });
  }
  return notes;
}

export function backupNote(folders: string[]): Note[] {
  return folders.length > 0
    ? [{ key: "backup", text: SECTION_TEXT.backedUp, tone: "done", buttons: [], paths: folders }]
    : [];
}

/** One client's part of the run: its step while it runs, then its result, next step and warnings. */
export function runNotes(
  part: ConnectRunClient,
  snap: ConnectSnapshot,
  actions: NoteActions,
  h: Handlers,
): Note[] {
  const name = CLIENT_NAMES[part.client];
  switch (part.state) {
    case "waiting":
      return [{ key: "step", text: STEP_TEXT.waiting(name), tone: "progress", buttons: [] }];
    case "working":
      return [
        { key: "step", text: STEP_TEXT[part.step ?? "plan"](name), tone: "progress", buttons: [] },
      ];
    case "skipped":
      return [{ key: "result", text: RESULT_TEXT.skipped(name), tone: "done", buttons: [] }];
    case "failed":
      return [failureNote("result", part.failure, h)];
  }

  const notes: Note[] = [
    {
      key: "result",
      text: part.unchanged ? RESULT_TEXT.unchanged(name) : RESULT_TEXT.connected(name),
      tone: "done",
      buttons: [],
    },
  ];
  if (!part.unchanged) {
    if (part.next === "restart_desktop") notes.push(restartNote(snap, actions));
    else {
      const next = nextText(part.client, part.next);
      if (next) notes.push({ key: "next", text: next, tone: "done", buttons: [] });
    }
  }
  for (const warning of part.warnings) {
    if (warning === "git_bash_missing") continue; // said once, from the status (clientNotes)
    const button = warningButton(warning, part.settingsPath);
    notes.push({
      key: `warning-${warning}`,
      text: warningText(warning, "run"),
      tone: "failed",
      buttons: button ? [toNoteButton(button, h)] : [],
    });
  }
  notes.push(...backupNote(part.backupFolders));
  return notes;
}

/**
 * Claude Desktop's next step: Restart Claude Desktop only while it is running (CF-19), then how
 * the restart ended. Not running: it picks the change up when it next starts.
 */
export function restartNote(snap: ConnectSnapshot, actions: NoteActions): Note {
  const { restart, restarting, status } = snap;
  if (restarting) {
    return {
      key: "next",
      text: NEXT_TEXT.restart_desktop(""),
      tone: "progress",
      buttons: [
        {
          kind: "do",
          label: RESTART_LABELS.working,
          run: () => {},
          blocked: true,
          noAutoFocus: true,
        },
      ],
    };
  }
  if (restart) {
    return {
      key: "next",
      text: restart.kind === "result" ? restartText(restart.result) : RESTART_TEXT.unknown,
      // Desktop already closed isn't a failure: it picks up the change when it next starts.
      tone:
        restart.kind === "result" &&
        (restart.result.restarted || restart.result.reason === "not_running")
          ? "done"
          : "failed",
      buttons: [],
    };
  }
  if (!status?.claudeDesktop.running) {
    return { key: "next", text: NEXT_TEXT.desktop_next_start(""), tone: "done", buttons: [] };
  }
  return {
    key: "next",
    text: NEXT_TEXT.restart_desktop(""),
    tone: "done",
    buttons: [
      {
        kind: "do",
        label: RESTART_LABELS.restart,
        run: () => void actions.restartDesktop(),
        blocked: snap.busy,
        noAutoFocus: true,
      },
    ],
  };
}
