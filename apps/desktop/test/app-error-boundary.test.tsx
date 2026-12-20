// G-3: a render error outside the space shows the crash screen, never a blank window.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "../src/renderer/src/recovery/CrashScreen";

function Broken(): never {
  throw new Error("boom");
}

describe("AppErrorBoundary", () => {
  it("shows the crash screen with Reload and Copy diagnostics", async () => {
    const reloadWindow = vi.fn(() => Promise.resolve());
    const copyDiagnostics = vi.fn((_extra?: string) => Promise.resolve());
    Object.assign(window, { kepler: { reloadWindow, copyDiagnostics } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <AppErrorBoundary>
        <Broken />
      </AppErrorBoundary>,
    );
    expect(
      screen.getByRole("heading", { name: "Something in Memento's window went wrong." }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloadWindow).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await screen.findByText("Diagnostics copied.", undefined, { timeout: 3000 });
    expect(copyDiagnostics.mock.calls[0]?.[0]).toMatch(/Window error: boom/);
  });
});
