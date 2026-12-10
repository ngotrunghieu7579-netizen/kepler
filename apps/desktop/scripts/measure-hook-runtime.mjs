// Times `kepler hook session-start` under system Node and under Electron's own runtime
// (ELECTRON_RUN_AS_NODE=1 Kepler.exe), alternating runs, spawn to exit. The decision behind
// architecture section 4 (the rule: Electron's runtime if its p95 is under 300 ms).
//
//   node scripts/measure-hook-runtime.mjs --kepler-js <kepler.js> --app-exe <Kepler.exe> [--runs 20] [--memories 2000]
//
// e.g. after `pnpm --filter @kepler/desktop check:package`:
//   node scripts/measure-hook-runtime.mjs --kepler-js "<repo>\apps\desktop\release\win-unpacked\resources\kepler\kepler.js"
//     --app-exe "<repo>\apps\desktop\release\win-unpacked\Kepler.exe"
//
// It seeds its own temporary store first, through `kepler mcp` and `memory_save` as Claude would:
// 2,000 memories, every third one pinned (667), each body about 200 characters. Their embedding
// jobs stay queued, as on a PC without the model. The store is deleted at the end; the real
// %USERPROFILE%\Kepler is never touched. Spawn to exit leaves out Git Bash's own start-up, which a
// real hook also pays (Claude Code runs hook commands through it).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    "kepler-js": { type: "string" },
    "app-exe": { type: "string" },
    "node-exe": { type: "string", default: process.execPath },
    runs: { type: "string", default: "20" },
    memories: { type: "string", default: "2000" },
  },
});
for (const key of ["kepler-js", "app-exe"]) {
  if (!values[key] || !isAbsolute(values[key])) {
    console.error(`--${key} must be an absolute path.`);
    process.exit(1);
  }
}
const runs = Number(values.runs);
const memories = Number(values.memories);

const dataDir = mkdtempSync(join(tmpdir(), "kepler-measure-"));
const baseEnv = {
  ...process.env,
  KEPLER_DATA_DIR: dataDir,
  // Nothing here may start the real claude: this names a file that does not exist.
  KEPLER_CLAUDE_BIN: join(dataDir, "no-claude.exe"),
  KEPLER_WORKER_LINGER_MS: "0",
};

/** Saves `count` memories through `kepler mcp` (system Node), one request at a time. */
async function seed(count) {
  const child = spawn(values["node-exe"], [values["kepler-js"], "mcp"], {
    env: { ...baseEnv, KEPLER_CLIENT: "claude-code" },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const waiting = new Map();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "measure-hook-runtime", version: "0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const filler = "The user prefers small, reviewable changes and plain language. ".repeat(3);
  for (let i = 0; i < count; i++) {
    const reply = await request("tools/call", {
      name: "memory_save",
      arguments: {
        title: `Memory ${i}`,
        body: `Body of memory ${i}. ${filler}`,
        kind: "fact",
        pinned: i % 3 === 0,
        force: true,
      },
    });
    if (reply.error || reply.result?.isError) {
      throw new Error(`memory_save ${i} failed: ${JSON.stringify(reply.error ?? reply.result)}`);
    }
  }
  child.stdin.end();
  await new Promise((resolve) => child.on("exit", resolve));
}

const input = JSON.stringify({
  session_id: "measure",
  transcript_path: "C:/nowhere/measure.jsonl",
  cwd: dataDir,
  hook_event_name: "SessionStart",
  source: "startup",
});

function once(exe, extraEnv) {
  const started = performance.now();
  const r = spawnSync(exe, [values["kepler-js"], "hook", "session-start"], {
    input,
    env: { ...baseEnv, ...extraEnv },
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  const ms = performance.now() - started;
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  return ms;
}

try {
  const seeding = performance.now();
  await seed(memories);
  console.log(
    `Seeded ${memories} memories in ${dataDir} (${Math.round(performance.now() - seeding)} ms).`,
  );

  const times = { node: [], electron: [] };
  for (let i = 0; i < runs; i++) {
    times.node.push(once(values["node-exe"], {}));
    times.electron.push(once(values["app-exe"], { ELECTRON_RUN_AS_NODE: "1" }));
  }

  // Nearest rank: with 20 runs, p95 is the 19th fastest.
  const pct = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  const rows = Object.entries(times).map(([name, list]) => {
    const sorted = [...list].sort((a, b) => a - b);
    return {
      runtime:
        name === "node"
          ? `System Node ${process.versions.node}`
          : "Electron, ELECTRON_RUN_AS_NODE=1",
      "p50 ms": Math.round(pct(sorted, 0.5)),
      "p95 ms": Math.round(pct(sorted, 0.95)),
      "slowest ms": Math.round(sorted.at(-1)),
      "first run ms": Math.round(list[0]),
    };
  });
  console.table(rows);
} finally {
  // A worker the hooks started (the embedding jobs are due) holds the store until it exits.
  let lastError = null;
  for (let waited = 0; waited <= 120; waited++) {
    try {
      rmSync(dataDir, { recursive: true, force: true });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      if (waited === 0) console.log("Waiting for the store's worker to exit before deleting it…");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  if (lastError)
    console.error(`Could not delete ${dataDir} (${lastError.code}). Delete it by hand.`);
}
