// The dev bridge's Electron side (started by dev-bridge.mjs, never packaged). No window: it forks
// the real back-end host as a utilityProcess, exactly as the app does, and lets a browser tab
// talk to it over HTTP. Each tab opens GET /events (Server-Sent Events) and gets its own host
// port, so answers never cross tabs; it sends calls with POST /rpc?client=<id>.
// Only the Vite origin may call it, and it listens on 127.0.0.1 only.
const http = require("node:http");
const { app, MessageChannelMain, utilityProcess } = require("electron");

const HOST_JS = process.env.KEPLER_BRIDGE_HOST_JS;
const PORT = Number(process.env.KEPLER_BRIDGE_PORT);
const ORIGINS = new Set((process.env.KEPLER_BRIDGE_ORIGINS ?? "").split(","));

// When the launcher goes away (stopped, crashed), so do we. (Electron's main process has no
// usable stdin on Windows, so its process id is watched instead.)
const LAUNCHER = Number(process.env.KEPLER_BRIDGE_PARENT);
setInterval(() => {
  try {
    process.kill(LAUNCHER, 0);
  } catch {
    app.quit();
  }
}, 2000).unref();

app.whenReady().then(() => {
  const host = utilityProcess.fork(HOST_JS, [], {
    serviceName: "Memento back end (dev bridge)",
    stdio: "pipe",
    env: process.env,
  });
  host.stdout?.on("data", (d) => process.stdout.write(`[host] ${d}`));
  host.stderr?.on("data", (d) => process.stderr.write(`[host] ${d}`));
  host.on("message", (m) =>
    console.log(m?.type === "ready" ? "[host] ready" : `[host] ${JSON.stringify(m)}`),
  );
  host.on("exit", (code) => {
    console.error(`[host] exited with code ${code}`);
    app.quit();
  });

  /** Open tabs, by id: their host port and their event stream. */
  const clients = new Map();
  let nextId = 1;

  const cors = (req, res) => {
    const origin = req.headers.origin;
    if (origin && !ORIGINS.has(origin)) {
      res.writeHead(403).end();
      return false;
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
    }
    return true;
  };

  const server = http.createServer((req, res) => {
    if (!cors(req, res)) return;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "OPTIONS") return res.writeHead(204).end();

    if (req.method === "GET" && url.pathname === "/events") {
      const id = String(nextId++);
      const { port1, port2 } = new MessageChannelMain();
      host.postMessage({ type: "connect" }, [port1]);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ id })}\n\n`);
      port2.on("message", (e) => res.write(`data: ${JSON.stringify(e.data)}\n\n`));
      port2.start();
      clients.set(id, port2);
      req.on("close", () => {
        port2.close();
        clients.delete(id);
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/info") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ dataDir: process.env.KEPLER_DATA_DIR ?? "" }));
    }

    if (req.method === "POST" && url.pathname === "/rpc") {
      const port = clients.get(url.searchParams.get("client") ?? "");
      if (!port) return res.writeHead(410).end("That tab's connection is gone; reload.");
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          port.postMessage(JSON.parse(body));
          res.writeHead(202).end();
        } catch {
          res.writeHead(400).end("Not JSON.");
        }
      });
      return;
    }
    res.writeHead(404).end();
  });

  server.on("error", (error) => {
    console.error(`[bridge] ${error.message}`);
    app.quit();
  });
  server.listen(PORT, "127.0.0.1", () => console.log(`[bridge] listening on 127.0.0.1:${PORT}`));
  app.on("will-quit", () => {
    server.close();
    host.kill();
  });
});

// No windows, ever: don't quit for lack of one.
app.on("window-all-closed", () => {});
