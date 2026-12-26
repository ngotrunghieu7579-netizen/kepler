// A panel's window on a Mac. The browser gives one window per name, so two requests share it: a
// development build mounts everything twice, and closing the first one's window closed Settings.
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GlassPanel } from "../src/renderer/src/components/GlassPanel";

const placePanel = vi.fn();
let opened: { closed: boolean; document: Document; close(): void }[] = [];

/** As window.open: the same name is the same window until that one has closed. */
function openWindow() {
  const last = opened.at(-1);
  if (last && !last.closed) return last;
  const events = new EventTarget();
  const view = {
    closed: false,
    document: document.implementation.createHTMLDocument(),
    addEventListener: events.addEventListener.bind(events),
    close() {
      if (this.closed) return;
      this.closed = true;
      events.dispatchEvent(new Event("pagehide"));
    },
  };
  opened.push(view);
  return view;
}

beforeEach(() => {
  opened = [];
  placePanel.mockReset();
  Object.assign(window, { kepler: { platform: "darwin", placePanel } });
  vi.spyOn(window, "open").mockImplementation(openWindow as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "kepler");
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const settings = (onClose: () => void) => (
  <StrictMode>
    <GlassPanel name="memento-settings" open standalone onClose={onClose}>
      <h1>Settings</h1>
    </GlassPanel>
  </StrictMode>
);

it("stays open when it is mounted twice, as in development", async () => {
  const onClose = vi.fn();
  render(settings(onClose));
  await settle();
  expect(opened).toHaveLength(1);
  expect(opened[0]?.closed).toBe(false);
  expect(opened[0]?.document.body.textContent).toBe("Settings");
  expect(onClose).not.toHaveBeenCalled();
});

it("closes its window with it, and says when the person closes it", async () => {
  const onClose = vi.fn();
  const { unmount } = render(settings(onClose));
  await settle();
  unmount();
  expect(opened[0]?.closed).toBe(true);
  expect(onClose).not.toHaveBeenCalled();

  render(settings(onClose));
  await settle();
  act(() => opened[1]?.close());
  expect(onClose).toHaveBeenCalledTimes(1);
});
