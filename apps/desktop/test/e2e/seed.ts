// Seeds a temporary data folder for the smoke test (and for a dev-check capture run) through the
// back end's own code: the real built `kepler.js mcp`, over stdio, as Claude Code and Claude Desktop
// would. No SQL by hand. Run `pnpm build` first.
//
// Everything that could reach Claude's real folders is pointed at the sandbox: KEPLER_CLAUDE_HOME
// and KEPLER_DESKTOP_CONFIG at temporary paths, KEPLER_CLAUDE_BIN at a file that isn't there (which
// the back end reads as "claude not found", never as the real program).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/** The one seeded memory the smoke test searches for ("cà phê" appears in no other). */
export const COFFEE_TITLE = "Cà phê sữa đá every morning";

export interface Sandbox {
  root: string;
  dataDir: string;
  /** The environment for every process started on this sandbox: seeder, app and worker. */
  env: Record<string, string>;
  /** Deletes the sandbox. Windows can hold a file a moment after its process ends, so it retries. */
  remove(): void;
}

/** Variables that would make the app or the back end do something else than the test wants. */
const DROP = [
  "KEPLER_CAPTURE_DIR",
  "KEPLER_WAIT_FOR",
  "KEPLER_CHECK_QUIT",
  "KEPLER_MOTION",
  "KEPLER_DATA_DIR",
  "KEPLER_FONTS_DIR",
  "KEPLER_CLIENT",
  "KEPLER_SUMMARIZER",
  "KEPLER_APP_EXE",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_RENDERER_URL",
];

/**
 * Deletes a test's folder, waiting up to 5 s for a worker that still has the database open. Node
 * 24's rmSync ignores maxRetries on Windows and fails at once.
 */
function removeFolder(root: string): void {
  for (let left = 20; ; left--) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (e) {
      if (left === 0) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

export function makeSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), "kepler-e2e-"));
  const dataDir = join(root, "data");
  const claudeHome = join(root, "claude-home");
  for (const dir of [dataDir, claudeHome]) mkdirSync(dir, { recursive: true });
  // First-run setup and the Get started card would cover the window; the tests are about the app after them.
  // The fixture's user lets agents create topics, so seed() can build its topics through the real MCP.
  writeFileSync(
    join(dataDir, "config.json"),
    `${JSON.stringify({ firstRunDone: true, onboarding: { checklistDismissed: true }, topics: { agentsMayCreate: true } })}\n`,
  );

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !DROP.includes(key)) env[key] = value;
  }
  Object.assign(env, {
    KEPLER_DATA_DIR: dataDir,
    KEPLER_CLAUDE_HOME: claudeHome,
    KEPLER_CLAUDE_DATA_DIR: join(root, "Claude-Data"),
    KEPLER_DESKTOP_CONFIG: join(root, "claude-desktop", "claude_desktop_config.json"),
    KEPLER_CODEX_HOME: join(root, "codex-home"),
    // Cursor, Copilot, Gemini CLI, Antigravity and Zed: their files live under it, never the real profile's.
    KEPLER_AGENTS_HOME: join(root, "agents-home"),
    KEPLER_CLAUDE_BIN: join(root, "no-claude-here.exe"),
    KEPLER_WORKER_LINGER_MS: "0",
  });
  return {
    root,
    dataDir,
    env,
    remove: () => removeFolder(root),
  };
}

const PROJECTS = [
  {
    name: "Kepler",
    description: "The desktop app and memory server that gives Claude one shared memory.",
  },
  { name: "Hanoi trip", description: "Two weeks in Vietnam in March: places, food, bookings." },
  { name: "Garden", description: "The vegetable beds behind the house." },
];

type Seed = {
  topic?: string;
  title: string;
  body: string;
  kind: string;
  project?: string;
  pinned?: boolean;
};

/** 50 memories: general ones about the user and some in each project, in English and Vietnamese. */
function memories(): Seed[] {
  const general: Seed[] = [
    {
      title: COFFEE_TITLE,
      body: "One cà phê sữa đá before work, strong, with condensed milk. Weekends at the café by the lake.",
      kind: "preference",
      pinned: true,
    },
    {
      title: "Works on Windows 11 with PowerShell",
      body: "Main machine is a Windows 11 desktop. Uses PowerShell, not cmd.",
      kind: "fact",
      pinned: true,
    },
    {
      title: "Prefers short answers",
      body: "Wants the conclusion first, then the detail only if asked.",
      kind: "preference",
    },
    {
      title: "Học tiếng Nhật mỗi tối",
      body: "Mỗi tối học tiếng Nhật ba mươi phút trước khi ngủ.",
      kind: "fact",
    },
    {
      title: "Runs on Saturday mornings",
      body: "A 10 km run along the river most Saturdays at seven.",
      kind: "fact",
    },
    {
      title: "Allergic to peanuts",
      body: "Mild peanut allergy; avoid satay sauces.",
      kind: "fact",
      pinned: true,
    },
    {
      title: "Reads on paper",
      body: "Prefers printed books to e-readers for fiction.",
      kind: "preference",
    },
    {
      title: "Birthday in June",
      body: "Birthday is June 14.",
      kind: "fact",
    },
    {
      title: "Uses dark mode at night",
      body: "Switches every app to dark mode after sunset.",
      kind: "preference",
    },
    {
      title: "Bought a new monitor",
      body: "A 27-inch 1440p monitor arrived on December 1.",
      kind: "event",
    },
  ];
  const kepler: Seed[] = [
    [
      "Electron and TypeScript everywhere",
      "One language for the app, the server and a future cloud version.",
      "decision",
    ],
    [
      "The data folder is outside AppData",
      "Store-installed Claude Desktop can redirect AppData writes.",
      "decision",
    ],
    [
      "Summaries run on the subscription",
      "Headless claude -p with haiku; there is no API key.",
      "decision",
    ],
    [
      "The main screen is the space",
      "The cloud is About me. Stars are projects and planets are topics.",
      "decision",
    ],
    ["The app is monochrome", "No accent hue: state is brightness, rings and wording.", "decision"],
    ["pnpm 12 and Node 24", "The workspace pins pnpm 12.25.1; Node 24 runs the CLI.", "fact"],
    [
      "Fonts are never packaged",
      "The Anthropic fonts load from a local folder at run time.",
      "decision",
    ],
    [
      "Milestone 3 is the app shell",
      "Dock, Ctrl+K, reading panel, sheets, first run, installer.",
      "note",
    ],
    [
      "Search keeps working without the model",
      "Exact-word search runs until the embedding model is downloaded.",
      "fact",
    ],
    ["Delete forever is app-only", "Claude can archive, never remove for good.", "decision"],
    [
      "The List sheet is the keyboard fallback",
      "Everything the space does, the List can do.",
      "decision",
    ],
    ["Quality tiers", "Auto, High, Balanced and Low; Auto measures the frame time.", "note"],
    ["Reduced motion is respected", "Glides become cuts and the opening is skipped.", "decision"],
    ["Backups use the SQLite backup API", "Never VACUUM INTO.", "decision"],
    ["Biome for lint and format", "Markdown is excluded from Biome.", "fact"],
  ].map(([title, body, kind]) => ({ title, body, kind, project: "Kepler" }) as Seed);
  const hanoi: Seed[] = [
    ["Flight lands on March 3", "Arrives at Nội Bài at 6:40 in the morning.", "event"],
    ["Hotel in the Old Quarter", "Five nights near Hoàn Kiếm lake, breakfast included.", "fact"],
    ["Phở Bát Đàn for breakfast", "Queue early; it closes when the broth runs out.", "note"],
    [
      "Bún chả at lunch only",
      "Most bún chả places are open at midday, not in the evening.",
      "note",
    ],
    ["Ha Long Bay overnight", "One night on a boat; book the quieter Lan Ha side.", "decision"],
    ["Train to Lào Cai", "Night train on March 8, sleeper cabin.", "event"],
    ["Hike in Sa Pa", "Two days with a local guide from Tả Van.", "decision"],
    ["Learn a few phrases", "Xin chào, cảm ơn, bao nhiêu tiền?", "note"],
    ["Cash for markets", "Small notes for the night market; cards rarely work.", "fact"],
    ["Temple of Literature", "Văn Miếu opens at eight; go before the tour groups.", "note"],
    ["Rain gear", "March is drizzly in the north: pack a light jacket.", "fact"],
    ["Flight home on March 17", "Leaves at 23:55 from Nội Bài.", "event"],
  ].map(([title, body, kind]) => ({ title, body, kind, project: "Hanoi trip" }) as Seed);
  const garden: Seed[] = [
    ["Tomatoes in the south bed", "Six plants of San Marzano, staked.", "fact"],
    ["Water in the evening", "Less evaporation; the hose reaches every bed.", "decision"],
    ["Compost turned monthly", "First weekend of each month.", "note"],
    ["Slugs on the lettuce", "Beer traps worked better than copper tape.", "event"],
    ["Basil beside the tomatoes", "Companion planting; keeps the pests down a little.", "decision"],
    ["Rau muống in pots", "Water spinach grows fast in summer in big pots.", "note"],
    ["Seed order in February", "Order seeds before the first of March.", "note"],
    ["Raised bed size", "1.2 m wide so the middle is reachable from both sides.", "fact"],
    ["Mulch with straw", "Keeps the soil damp through July.", "decision"],
    ["Garlic planted in October", "Harvest in early July.", "event"],
    ["Netting for the berries", "Birds took half the strawberries last year.", "event"],
    ["Rain barrel by the shed", "200 litres; enough for a dry week.", "fact"],
    ["Peas on the north fence", "They climb the fence wire without extra support.", "note"],
  ].map(([title, body, kind]) => ({ title, body, kind, project: "Garden" }) as Seed);
  // Topics are part of the test fixture, never inferred from project names by the renderer.
  const filed = (rows: Seed[], names: string[]) =>
    rows.map((row, i) => ({ ...row, topic: names[i] || undefined }));
  return [
    ...filed(general, [
      "Food",
      "Workspace",
      "Communication",
      "Study",
      "Fitness",
      "Food",
      "Reading",
      "",
      "Display",
      "Workspace",
    ]),
    ...filed(kepler, [
      "Runtime",
      "Storage",
      "Sessions",
      "Renderer",
      "Design",
      "Runtime",
      "Design",
      "",
      "Search",
      "Privacy",
      "Accessibility",
      "Renderer",
      "Accessibility",
      "Storage",
      "",
    ]),
    ...filed(hanoi, [
      "Flights",
      "Stay",
      "Food",
      "Food",
      "Excursions",
      "Rail",
      "Excursions",
      "Language",
      "Markets",
      "Landmarks",
      "",
      "Flights",
    ]),
    ...filed(garden, [
      "Vegetables",
      "Irrigation",
      "Soil",
      "Pests",
      "Herbs",
      "Containers",
      "Seeds",
      "Beds",
      "Soil",
      "",
      "Pests",
      "Irrigation",
      "Vegetables",
    ]),
  ];
}

const SESSIONS = [
  {
    title: "Planning the Hanoi food list",
    summary:
      "Listed the dishes to try in Hanoi and where: phở at Bát Đàn, bún chả at midday, egg coffee near the lake. Left open: whether to book a street-food tour.",
    project: "Hanoi trip",
  },
  {
    title: "Settings sheet layout",
    summary:
      "Agreed the Settings sheet is one long page with an index on the left. Graphics quality comes first.",
    project: "Kepler",
  },
];

export async function connect(
  keplerJs: string,
  env: Record<string, string>,
  clientName: string,
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [keplerJs, "mcp"],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: clientName, version: "1.0.0" });
  await client.connect(transport);
  return client;
}

/** Calls a tool and returns its JSON answer; a tool error throws. */
export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text?: string }[];
  };
  const text = result.content.map((c) => c.text ?? "").join("");
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Three projects, 50 memories and two Claude Desktop sessions, written by the real `kepler mcp`
 * (`keplerJs`, the built packages/backend/dist/kepler.js):
 * the projects and most memories as Claude Code, a few memories and the sessions as Claude Desktop.
 */
export async function seed(
  keplerJs: string,
  env: Record<string, string>,
): Promise<{ memories: number; sessions: number }> {
  const all = memories();
  const fromDesktop = new Set(all.filter((_, i) => i % 7 === 3).map((m) => m.title));
  const code = await connect(keplerJs, env, "claude-code");
  const desktop = await connect(keplerJs, env, "claude-ai");
  try {
    for (const p of PROJECTS) await call(code, "project_create", p);
    const memoryIds: string[] = [];
    // A save never creates a topic (issue #28): each topic is made explicitly, with its memories,
    // in order of first appearance, as the saves used to make them.
    const topics = new Map<string, { project?: string; name: string; ids: string[] }>();
    let saved = 0;
    for (const m of all) {
      const client = fromDesktop.has(m.title) ? desktop : code;
      const result = (await call(client, "memory_save", m)) as {
        status?: string;
        memory: { id: string };
      };
      if (result.status !== "saved")
        throw new Error(`"${m.title}" wasn't saved: ${JSON.stringify(result)}`);
      memoryIds.push(result.memory.id);
      if (m.topic) {
        const key = `${m.project ?? ""}\n${m.topic}`;
        const group = topics.get(key) ?? { project: m.project, name: m.topic, ids: [] };
        group.ids.push(result.memory.id);
        topics.set(key, group);
      }
      saved++;
    }
    const topicIds = new Map<string, string>();
    for (const [key, t] of topics) {
      const made = (await call(code, "topic_edit", {
        action: "new",
        project: t.project,
        name: t.name,
        ids: t.ids,
      })) as { topicId: string };
      topicIds.set(key, made.topicId);
    }
    // A secondary topic (issue #29): this memory's home is Accessibility, and it is listed under
    // Renderer too, without a copy.
    await call(code, "topic_edit", {
      action: "add_secondary",
      project: "Kepler",
      ids: [memoryIds[all.findIndex((m) => m.title === "Reduced motion is respected")]],
      destination: topicIds.get("Kepler\nRenderer"),
    });
    // Real related-memory edges for the sandbox gallery and reader.
    for (const [a, b] of [
      [1, 10],
      [8, 14],
      [9, 21],
      [0, 27],
      [5, 28],
      [4, 31],
      [37 + 5, 27],
      [37 + 4, 28],
      [13, 22],
      [19, 23],
      [30, 31],
      [37, 41],
    ] as const) {
      await call(code, "memory_link", { from: memoryIds[a], to: memoryIds[b], kind: "related" });
    }
    for (const s of SESSIONS) await call(desktop, "session_save_summary", s);
    const listed = (await call(code, "session_list", {})) as { sessions?: unknown[] };
    return {
      memories: saved,
      sessions: Array.isArray(listed.sessions) ? listed.sessions.length : -1,
    };
  } finally {
    await code.close();
    await desktop.close();
  }
}

/** Archives a project as Claude Code would, through the real `kepler mcp`. */
export async function archiveProject(
  keplerJs: string,
  env: Record<string, string>,
  project: string,
): Promise<void> {
  const code = await connect(keplerJs, env, "claude-code");
  try {
    await call(code, "project_archive", { project });
  } finally {
    await code.close();
  }
}
