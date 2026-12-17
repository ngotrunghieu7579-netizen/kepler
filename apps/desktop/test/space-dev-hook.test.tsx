// The e2e tests and dev checks reach the space through `window.__keplerSpace`, and take its
// absence to mean "no WebGL here". The space's code is a lazy chunk, so the hook must exist from
// the first render, while that chunk may still be loading: a check made then must not mistake a
// space still loading for no WebGL. Its own file: the lazy import here never resolves.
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

it("with WebGL, the hook exists as soon as the main navigation does, before the space loads", () => {
  webgl.available = true;
  renderApp();
  expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  expect(hook()).toBeDefined();
});

it("without WebGL, there is no hook", () => {
  webgl.available = false;
  renderApp();
  expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  expect(hook()).toBeUndefined();
});
