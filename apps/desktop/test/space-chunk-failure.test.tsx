// The space's code is a separate chunk, loaded only with WebGL. If that load fails, the app goes
// on as it does without WebGL instead of going blank. Its own file: the lazy import is resolved
// once per module, and here it must reject.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn(() => new Promise(() => {})));

vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));
vi.mock("../src/renderer/src/space/webgl", () => ({ isWebGLAvailable: () => true }));
vi.mock("../src/renderer/src/space/SpaceCanvas", () => {
  throw new Error("Failed to fetch dynamically imported module: SpaceCanvas.js");
});

import { App } from "../src/renderer/src/App";

beforeEach(() => {
  // The preload's API, as much as this page asks of it: setup was done.
  Object.defineProperty(window, "kepler", {
    value: { getFirstRunDone: () => Promise.resolve(true) },
    configurable: true,
  });
});
afterEach(cleanup);

it("a space chunk that fails to load leaves the List and switches to the no-WebGL behaviour", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <App />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("button", { name: "Space" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Space" })).toBeNull());
  expect(errors.mock.calls.some(([first]) => String(first).startsWith("[space]"))).toBe(true);
  expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
  errors.mockRestore();
});
