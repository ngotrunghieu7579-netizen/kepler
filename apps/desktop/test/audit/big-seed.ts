// A large store for the space's frame-time check (area 4, SP-8/9/12): `projects` projects and
// `memories` memories spread over them (a tenth on About me), written by the real built
// `kepler.js mcp` over stdio, as Claude would. No SQL by hand. Run `pnpm build` first.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const KINDS = ["decision", "fact", "preference", "event", "note"] as const;

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text?: string }[];
  };
  const text = result.content.map((c) => c.text ?? "").join("");
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text);
}

export async function seedBig(
  keplerJs: string,
  env: Record<string, string>,
  { projects = 30, memories = 5000 }: { projects?: number; memories?: number } = {},
): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [keplerJs, "mcp"],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(transport);
  try {
    const names = Array.from(
      { length: projects },
      (_, i) => `Project ${String(i + 1).padStart(2, "0")}`,
    );
    for (const name of names)
      await call(client, "project_create", { name, description: `Seeded project ${name}.` });
    for (let i = 0; i < memories; i++) {
      // A tenth on About me, the rest round the projects, a few more on the first ones.
      const project =
        i % 10 === 0 ? undefined : names[(i * 7) % Math.max(1, (i % 3) + projects - 2)];
      const result = (await call(client, "memory_save", {
        title: `Seeded memory ${i}`,
        body: `Body of seeded memory number ${i}.`,
        kind: KINDS[i % KINDS.length],
        project,
        pinned: i % 97 === 0,
        force: true,
      })) as { status?: string };
      if (result.status !== "saved") throw new Error(`memory ${i} wasn't saved`);
    }
  } finally {
    await client.close();
  }
}
