import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";
import { contentSecurityPolicy } from "./src/main/csp";

/** The packaged page carries the strict CSP in a meta tag (file:// has no response headers). */
function cspMeta(): Plugin {
  const csp = contentSecurityPolicy({ dev: false, meta: true });
  return {
    name: "kepler-csp-meta",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html) =>
        html.replace(
          "<head>",
          `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        ),
    },
  };
}

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), cspMeta()],
  },
});
