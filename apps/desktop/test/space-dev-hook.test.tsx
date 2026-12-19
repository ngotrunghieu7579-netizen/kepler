// The 3D space is not mounted any more, so the app exposes no `window.__keplerSpace` hook, even
// where WebGL is available.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
const webgl = vi.hoisted(() => ({ available: true }));

vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));
vi.mock("../src/renderer/src/space/webgl", () => ({ isWebGLAvailable: () => webgl.available }));
// The space's chunk is still loading, for the whole test.
vi.mock("../src/renderer/src/space/SpaceCanvas", () => new Promise(() => {}));

import { App } from "../src/renderer/src/App";

const hook = () => (window as { __keplerSpace?: unknown }).__keplerSpace;

beforeEach(() => {
  delete (window as { __keplerSpace?: unknown }).__keplerSpace;
  // The preload's API, as much as this page asks of it: setup was done.
  Object.defineProperty(window, "kepler", {
    value: { getFirstRunDone: () => Promise.resolve(true) },
    configurable: true,
  });
});
afterEach(cleanup);

function renderApp() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <App />
    </QueryClientProvider>,
  );
}

it("the app no longer mounts the space, so there is no hook even where WebGL exists", () => {
  webgl.available = true;
  renderApp();
  expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  expect(hook()).toBeUndefined();
});
