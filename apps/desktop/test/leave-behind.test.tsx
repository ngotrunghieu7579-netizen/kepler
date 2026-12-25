// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../src/renderer/src/components/ConfirmDialog";

const on = (platform: string) => {
  (window as unknown as { kepler?: unknown }).kepler = { platform };
};
const left = () => document.querySelector<HTMLElement>("[data-left-behind]");
const question = (
  <ConfirmDialog title="Delete it?" confirmLabel="Delete" onConfirm={() => {}} onCancel={() => {}}>
    <input id="reason" defaultValue="old" />
  </ConfirmDialog>
);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  (window as unknown as { kepler?: unknown }).kepler = undefined;
  left()?.remove();
});

it("leaves an inert copy on Mac, with what was typed, and then removes it", async () => {
  on("darwin");
  const trigger = document.body.appendChild(document.createElement("button"));
  trigger.focus();
  const view = render(question);
  const field = document.querySelector<HTMLInputElement>("#reason");
  if (field) field.value = "typed";
  await act(async () => view.unmount());
  // The real dialog is gone and focus is back before the copy has finished.
  expect(document.activeElement).toBe(trigger);
  expect(left()?.inert).toBe(true);
  expect(left()?.getAttribute("aria-hidden")).toBe("true");
  expect(left()?.querySelector("input")?.value).toBe("typed");
  expect(document.querySelector("#reason")).toBeNull();
  vi.advanceTimersByTime(300);
  expect(left()).toBeNull();
  trigger.remove();
});

it("closes at once on Windows", async () => {
  on("win32");
  const view = render(question);
  await act(async () => view.unmount());
  expect(left()).toBeNull();
});
