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

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}
