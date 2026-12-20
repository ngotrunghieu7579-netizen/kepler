import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/renderer/src/host", () => ({ rpc: { call: vi.fn(), onChanges: () => () => {} } }));

import { type UndoApi, useUndo } from "../src/renderer/src/data/undo";
import { TOAST_MS, Toast } from "../src/renderer/src/shell/Toast";

let api: UndoApi;
function Grab() {
  api = useUndo();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <Toast />
      <Grab />
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const region = () => screen.getByRole("status", { name: "Undo" });

describe("undo toast", () => {
  it("shows each change with Undo, and hides after a few seconds", () => {
    expect(region().textContent).toBe("");
    act(() => api.push({ label: "Archived “Cà phê”", undo: async () => {} }));
    expect(region().textContent).toContain("Archived “Cà phê”");
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(region().textContent).toBe("");
  });

  it("shows again for a second change with the same words", () => {
    act(() => api.push({ label: "Edited “A”", undo: async () => {} }));
    act(() => vi.advanceTimersByTime(TOAST_MS));
    act(() => api.push({ label: "Edited “A”", undo: async () => {} }));
    expect(region().textContent).toContain("Edited “A”");
  });

  it("stays while pointed at or focused, and hides once left", () => {
    act(() => api.push({ label: "Pinned “A”", undo: async () => {} }));
    const toast = screen.getByText("Pinned “A”").parentElement as HTMLElement;
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(TOAST_MS * 3));
    expect(region().textContent).toContain("Pinned “A”");
    fireEvent.mouseLeave(toast);
    fireEvent.focus(screen.getByRole("button", { name: "Undo" }));
    act(() => vi.advanceTimersByTime(TOAST_MS * 3));
    expect(region().textContent).toContain("Pinned “A”");
    fireEvent.blur(screen.getByRole("button", { name: "Undo" }));
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(region().textContent).toBe("");
  });

  it("Undo runs the newest entry and doesn't bring back the one before", async () => {
    const undone: string[] = [];
    act(() => api.push({ label: "Edited “A”", undo: async () => void undone.push("A") }));
    act(() => api.push({ label: "Edited “B”", undo: async () => void undone.push("B") }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(undone).toEqual(["B"]);
    // The toast now says what was undone; the earlier entry's offer doesn't come back.
    expect(region().textContent).toContain("Undone: Edited “B”");
    expect(region().textContent).not.toContain("“A”");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a Ctrl+Z after the toast has gone says what it undid, then hides", async () => {
    act(() => api.push({ label: "Archived “Cà phê”", undo: async () => {} }));
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(region().textContent).toBe("");
    await act(async () => api.undoLast());
    expect(region().textContent).toContain("Undone: Archived “Cà phê”");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(region().textContent).toBe("");
  });

  it("says so for each undo, even two with the same words", async () => {
    act(() => api.push({ label: "Pinned “A”", undo: async () => {} }));
    act(() => api.push({ label: "Pinned “A”", undo: async () => {} }));
    await act(async () => api.undoLast());
    expect(region().textContent).toContain("Undone: Pinned “A”");
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(region().textContent).toBe("");
    await act(async () => api.undoLast());
    expect(region().textContent).toContain("Undone: Pinned “A”");
  });

  it("a failed undo says why", async () => {
    act(() =>
      api.push({
        label: "Archived “A”",
        undo: async () => {
          throw new Error("Memento's back end didn't answer.");
        },
      }),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(region().textContent).toContain("Couldn't undo it. Memento's back end didn't answer.");
    expect(region().textContent).not.toContain("Undone");
  });
});
