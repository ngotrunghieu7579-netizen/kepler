// `kepler mcp`: the MCP server over stdio. Nothing but the protocol may be written to stdout.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openStore } from "../db/open.js";
import { kickWorkerIfRunnable } from "../jobs/kick.js";
import { createMcpServer } from "./server.js";

export async function serveStdio(): Promise<void> {
  const store = openStore();
  const server = createMcpServer({
    store,
    kickWorker: () => kickWorkerIfRunnable(store, process.argv[1] as string),
  });
  const close = () => {
    store.close();
    process.exit(0);
  };
  process.stdin.on("end", close);
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  await server.connect(new StdioServerTransport());
}
