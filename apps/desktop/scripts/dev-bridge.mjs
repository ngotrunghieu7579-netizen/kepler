// The renderer in a plain browser tab, on a real back end (dev only, never packaged).
// It seeds a fresh temporary data folder with the e2e sample data (Claude's folders redirected,
// no real `claude`), starts the back-end host through a windowless Electron (dev-bridge-main.cjs),
// and serves the renderer with Vite, told where the bridge is. Stopping it deletes the folder.
// Run `pnpm build` first (it needs packages/backend/dist). Started from .claude/launch.json
// ("renderer-live"), or: node apps/desktop/scripts/dev-bridge.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");
const HOST_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "host.js");
const VITE_PORT = Number(process.env.KEPLER_VITE_PORT ?? 5199);
const BRIDGE_PORT = Number(process.env.KEPLER_BRIDGE_PORT ?? 5198);

if (!existsSync(KEPLER_JS) || !existsSync(HOST_JS)) {
  console.error("The back end isn't built. Run `pnpm build` from the repo root first.");
  process.exit(1);
}

// seed.ts is TypeScript; Node 24 strips the types.
const { makeSandbox, seed, connect, call } = await import(
  pathToFileURL(join(APP_DIR, "test", "e2e", "seed.ts")).href
);
const box = makeSandbox();
let cleaned = false;
const cleanUp = () => {
  if (cleaned) return;
  cleaned = true;
  bridge?.kill();
  try {
    box.remove();
  } catch (error) {
    console.error(`[bridge] couldn't delete ${box.root}: ${error.message}`);
  }
};

let bridge;
try {
  const counts = await seed(KEPLER_JS, box.env);
  console.log(
    `[bridge] sample data: ${counts.memories} memories, ${counts.sessions} sessions in ${box.dataDir}`,
  );
  // The browser demo has its own temporary database. Keep product branding out of the
  // sample project and exercise both the project list and the handoff reader.
  const sample = await connect(KEPLER_JS, box.env, "claude-code");
  try {
    await call(sample, "project_update", {
      project: "Kepler",
      name: "Desktop app",
      surface: "code",
      color: "slate-blue",
    });
    await call(sample, "project_update", {
      project: "Hanoi trip",
      surface: "plane",
      color: "steel-teal",
    });
    await call(sample, "project_update", { project: "Garden", surface: "leaf", color: "sage" });
    await call(sample, "handoff_create", {
      project: "Desktop app",
      status: "draft",
      title: "Review project navigation",
      objective: "Check how people move between projects, sessions and saved knowledge.",
      summary: "The project overview and session feed are connected.",
      tasks: [
        { text: "Check the session list", done: true },
        { text: "Open a fact and inspect its history" },
        { text: "Check keyboard navigation" },
      ],
      continuation_prompt:
        "Review project navigation in a narrow window. Check that opening a saved fact shows its history.",
    });
    await call(sample, "handoff_create", {
      project: "Hanoi trip",
      status: "open",
      title: "Finish the Hanoi itinerary",
      objective: "Plan a day around the Old Quarter and the lake.",
      questions: ["Which afternoon should we reserve for the food tour?"],
      tasks: [
        { text: "Choose a day for the tour" },
        { text: "Add the meeting point to the itinerary" },
      ],
      continuation_prompt:
        "Use the saved travel preferences and the food list to plan the remaining afternoon. Confirm the tour date before making any bookings.",
    });
  } finally {
    await sample.close();
  }
  const { writeSampleSkills } = await import("./sample-skills.mjs");
  const skills = await writeSampleSkills(KEPLER_JS, box.env, join(APP_DIR, "..", ".."));
  console.log(
    `[bridge] sample skills: ${skills.skills}${skills.model ? ", embedding model copied" : ", no embedding model (uncategorised)"}`,
  );

  const electron = createRequire(join(APP_DIR, "package.json"))("electron");
  bridge = spawn(electron, [join(APP_DIR, "scripts", "dev-bridge-main.cjs")], {
    env: {
      ...box.env,
      KEPLER_BRIDGE_HOST_JS: HOST_JS,
      // The bridge watches this process and quits when it is gone, so it never outlives it.
      KEPLER_BRIDGE_PARENT: String(process.pid),
      KEPLER_BRIDGE_PORT: String(BRIDGE_PORT),
      KEPLER_BRIDGE_ORIGINS: [
        `http://localhost:${VITE_PORT}`,
        `http://127.0.0.1:${VITE_PORT}`,
      ].join(","),
    },
    stdio: "inherit",
  });
  bridge.on("exit", (code) => {
    console.error(`[bridge] stopped (${code})`);
    cleanUp();
    process.exit(code ?? 1);
  });

  process.env.VITE_KEPLER_BRIDGE = `http://127.0.0.1:${BRIDGE_PORT}`;
  const { createServer } = await import(
    pathToFileURL(createRequire(join(APP_DIR, "package.json")).resolve("vite")).href
  );
  const server = await createServer({
    configFile: false,
    root: join(APP_DIR, "src", "renderer"),
    server: { port: VITE_PORT, strictPort: true },
  });
  await server.listen();
  server.printUrls();
} catch (error) {
  console.error(error);
  cleanUp();
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(0);
  });
}
process.on("exit", cleanUp);
