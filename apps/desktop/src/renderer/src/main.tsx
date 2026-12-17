// Chakra Petch and Martian Mono (SIL OFL), bundled. Chakra Petch is static (400 to 700, italic
// 400); Martian Mono is variable in weight and width.
import "@fontsource/chakra-petch/400.css";
import "@fontsource/chakra-petch/400-italic.css";
import "@fontsource/chakra-petch/500.css";
import "@fontsource/chakra-petch/600.css";
import "@fontsource/chakra-petch/700.css";
import "@fontsource-variable/martian-mono/standard.css";
import "./tokens.css";
import "./base.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { connectLiveUpdates, createQueryClient } from "./data/queries";
import { rpc } from "./host";
import { AppErrorBoundary, CrashScreen } from "./recovery/CrashScreen";
import { contrast } from "./theme/contrast";

// The saved interface contrast, before the first paint.
contrast.init();

/** Matches main/window-guards.ts. */
const RENDERER_GONE_HASH = "renderer-gone";

const queryClient = createQueryClient();

// Main hands over a MessagePort to the back-end host on every load (via the preload), and
// again after restarting a host that died.
window.addEventListener("message", (event) => {
  if (event.source === window && event.data === "kepler:port" && event.ports[0]) {
    rpc.attach(event.ports[0]);
  }
});

// Any change from any process refreshes what's on screen; a restarted back end refetches all of it.
connectLiveUpdates(rpc, queryClient);

// In a plain browser tab started by scripts/dev-bridge.mjs, the back end comes over HTTP instead
// (dev only: the packaged app never sets VITE_KEPLER_BRIDGE). It must be in place before render.
const bridge = import.meta.env.VITE_KEPLER_BRIDGE;
const ready = bridge
  ? import("./dev-bridge").then(({ connectBridge }) => connectBridge(bridge, rpc))
  : Promise.resolve();

const root = document.getElementById("root");
if (root) {
  void ready.then(() => render(root));
}

function render(root: HTMLElement) {
  createRoot(root).render(
    <StrictMode>
      {/* Main loads the page with #renderer-gone after the page's process ended (window-guards.ts). */}
      {window.location.hash === `#${RENDERER_GONE_HASH}` ? (
        <CrashScreen title="Kepler's window stopped, so it was opened again." />
      ) : (
        <AppErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </AppErrorBoundary>
      )}
    </StrictMode>,
  );
}
