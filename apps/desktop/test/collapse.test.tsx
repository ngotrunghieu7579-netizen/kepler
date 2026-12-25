// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Collapse } from "../src/renderer/src/components/Collapse";

const on = (platform: string) => {
  (window as unknown as { kepler?: unknown }).kepler = { platform };
};
const fold = () => document.querySelector("[data-collapse]");
const list = (open: boolean, still = false) => (
  <Collapse open={open} still={still}>
    <button type="button">Row</button>
  </Collapse>
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "matchMedia",
    () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as never,
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  (window as unknown as { kepler?: unknown }).kepler = undefined;
});

it("folds away on Mac: out of reach at once, off the page once folded", () => {
  on("darwin");
  const view = render(list(true));
  // What a page opens with doesn't animate.
  expect(fold()?.hasAttribute("data-moved")).toBe(false);
  view.rerender(list(false));
  expect(fold()?.getAttribute("data-collapse")).toBe("closed");
  expect(fold()?.hasAttribute("inert")).toBe(true);
  act(() => vi.advanceTimersByTime(300));
  expect(fold()).toBeNull();
  view.rerender(list(true));
  expect(fold()?.hasAttribute("data-moved")).toBe(true);
});

it("opens again halfway through closing", () => {
  on("darwin");
  const view = render(list(true));
  view.rerender(list(false));
  act(() => vi.advanceTimersByTime(100));
  view.rerender(list(true));
  act(() => vi.advanceTimersByTime(300));
  expect(fold()?.getAttribute("data-collapse")).toBe("open");
});

it("is the plain condition on Windows, and for a very long list", () => {
  on("win32");
  const view = render(list(true));
  expect(fold()).toBeNull();
  expect(view.queryByRole("button")).not.toBeNull();
  view.rerender(list(false));
  expect(view.queryByRole("button")).toBeNull();
  on("darwin");
  view.rerender(list(true, true));
  expect(fold()).toBeNull();
  view.rerender(list(false, true));
  expect(view.queryByRole("button")).toBeNull();
});
