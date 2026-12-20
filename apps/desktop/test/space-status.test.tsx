// SP-7 and SP-38: a scene that couldn't be read says so with Try again (never the empty store's
// line), and an empty store says how memories arrive, opening Settings → Claude.
import type { ConnectionStatus } from "@kepler/backend/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpaceStatus, spaceStatus } from "../src/renderer/src/space/SpaceStatus";

afterEach(cleanup);

const EMPTY = { planets: [], moons: [] };

const CLIENT = { present: true, state: "not_connected", verified: null, matches: null } as const;
/** No client connected, as read from the back end. */
function connection(over: Partial<ConnectionStatus> = {}): ConnectionStatus {
  return {
    claudeCode: { ...CLIENT, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
    claudeDesktop: { ...CLIENT, needsFirstStart: false, running: false },
    codex: { ...CLIENT, present: false },
    run: null,
    ...over,
  };
}
const NONE = connection();

describe("spaceStatus", () => {
  it("is an error when the read failed, even with no data", () => {
    expect(spaceStatus({ isError: true }, NONE)).toBe("error");
    expect(spaceStatus({ isError: true, data: EMPTY }, NONE)).toBe("error");
  });

  it("is empty only once the scene is read and has nothing", () => {
    expect(spaceStatus({ isError: false }, NONE)).toBeNull();
    expect(spaceStatus({ isError: false, data: EMPTY }, NONE)).toBe("empty");
    expect(spaceStatus({ isError: false, data: { planets: [], moons: [{}] } }, NONE)).toBeNull();
    expect(spaceStatus({ isError: false, data: { planets: [{}], moons: [] } }, NONE)).toBeNull();
  });

  it("asks to connect only when no client is connected, and only once that is known (final wave 13)", () => {
    const empty = { isError: false, data: EMPTY };
    // Nothing known yet about the clients: no line.
    expect(spaceStatus(empty, null)).toBeNull();
    // Any client connected: memories arrive as Claude saves them, no Connect line.
    const code = connection({ claudeCode: { ...NONE.claudeCode, state: "connected" } });
    expect(spaceStatus(empty, code)).toBeNull();
    const codex = connection({ codex: { ...NONE.codex, present: true, state: "connected" } });
    expect(spaceStatus(empty, codex)).toBeNull();
    // A failed scene read still says so, whatever the clients.
    expect(spaceStatus({ isError: true }, code)).toBe("error");
  });
});

describe("<SpaceStatus>", () => {
  const view = (kind: "error" | "empty" | null, hidden = false) => {
    const onRetry = vi.fn();
    const onConnect = vi.fn();
    render(
      <SpaceStatus
        kind={kind}
        hidden={hidden}
        retrying={false}
        onRetry={onRetry}
        onConnect={onConnect}
      />,
    );
    return { onRetry, onConnect };
  };

  it("offers Try again on a failed read", async () => {
    const { onRetry } = view("error");
    expect(screen.getByRole("alert").textContent).toContain("Memento couldn't read your memories.");
    expect(screen.queryByText(/Nothing here yet/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("guides an empty store to Settings → Claude", async () => {
    const { onConnect } = view("empty");
    await userEvent.click(
      screen.getByRole("button", {
        name: "Nothing here yet. Connect Claude in Settings, or save a memory from a chat.",
      }),
    );
    expect(onConnect).toHaveBeenCalledOnce();
  });

  it("says nothing under a sheet, or when the scene has something to draw", () => {
    view("empty", true);
    view(null);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
