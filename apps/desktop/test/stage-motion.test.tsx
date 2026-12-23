// With motion on, a closing sheet stays on screen (inert) while the stage folds, then leaves; and
// it never takes focus back from what the person moved to meanwhile. Every other test runs with
// reduced motion (jsdom has no matchMedia), where nothing lingers.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));

import { Stage } from "../src/renderer/src/shell/Stage";
import { useShortcuts } from "../src/renderer/src/shell/useShortcuts";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState, useAppState } from "../src/renderer/src/state/app-state";

function Shortcuts() {
  useShortcuts();
  return null;
}

/** A control outside the stage that opens a page, so there is something to take focus from. */
function Opener() {
  const [, dispatch] = useAppState();
  return (
    <button type="button" onClick={() => dispatch({ type: "openSheet", sheet: "projects" })}>
      Projects
    </button>
  );
}

function SheetState() {
  const [state] = useAppState();
  return <output data-testid="sheet">{state.sheet ?? "space"}</output>;
}

function renderStage(sheet: "projects" | null = "projects") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), sheet }}>
        <Shortcuts />
        <Opener />
        <Stage />
        <SheetState />
        <input aria-label="elsewhere" />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query }));
  call.mockReset();
  call.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const heading = () => screen.queryByRole("heading", { name: "Projects", hidden: true });

describe("the stage with motion on", () => {
  it("keeps the closing sheet, inert, while it folds, then removes it", () => {
    renderStage();
    expect(heading()).not.toBeNull();

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.getByTestId("sheet").textContent).toBe("space");
    const closing = heading();
    expect(closing).not.toBeNull();
    expect(closing?.closest("[inert]")).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(heading()).toBeNull();
  });

  it("doesn't take focus back from what the person moved to while it folded", () => {
    renderStage(null);
    const opener = screen.getByRole("button", { name: "Projects" });
    opener.focus();
    act(() => {
      fireEvent.click(opener);
    });
    expect(heading()).not.toBeNull();
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    const elsewhere = screen.getByRole("textbox", { name: "elsewhere" });
    elsewhere.focus();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(heading()).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });
});
