// Edge data for audit runs, written through the real `kepler mcp` like e2e/seed.ts: 27 more projects
// (30 with the seed's three), long, unbroken, Vietnamese, CJK, right-to-left and emoji names and titles,
// a body at the 20,000-character limit, an archived memory and a session with a long title.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { KEPLER_JS } from "./harness";

export const LONG_PROJECT =
  "The renovation of the house on the hill, every room and the garden, two thousand twenty seven";
export const CJK_PROJECT = "東京の旅行計画と食べ物のリスト二千二十七年春の桜を見に行く";
export const RTL_PROJECT = "مشروع الحديقة الخلفية والبيت الجديد";
export const UNBROKEN = `Supercalifragilistic${"expialidocious".repeat(12)}`;
export const CJK_TITLE = "東京で寿司を食べた日のことを忘れないように書いておく長いタイトル";

export async function seedEdges(env: Record<string, string>): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [KEPLER_JS, "mcp"],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text?: string }[];
    };
    const text = result.content.map((c) => c.text ?? "").join("");
    if (result.isError) throw new Error(`${name} failed: ${text}`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  try {
    const projects = [LONG_PROJECT, CJK_PROJECT, RTL_PROJECT, "🚀 Launch 🎉 party"];
    for (let i = 5; i <= 27; i++) projects.push(`Side project ${String(i).padStart(2, "0")}`);
    for (const name of projects) {
      await call("project_create", { name, description: `About ${name}.` });
      for (const kind of ["fact", "decision", "note"])
        await call("memory_save", {
          title: `${kind} for ${name}`.slice(0, 120),
          body: `A ${kind} that belongs to ${name}.`,
          kind,
          project: name,
        });
    }
    const edge = [
      { title: UNBROKEN, body: "A title with no place to break.", kind: "note", pinned: true },
      { title: CJK_TITLE, body: "東京で寿司を食べた。とてもおいしかった。", kind: "event" },
      {
        title: "مرحبا بالعالم: ملاحظة بالعربية",
        body: "هذا نص من اليمين إلى اليسار.",
        kind: "note",
      },
      { title: "🎉🚀✨ Emoji only 👨‍👩‍👧‍👦 family", body: "👍🏽 with a skin tone.", kind: "fact" },
      {
        title: "Markdown that tries things",
        body: '# A heading\n\n<script>alert(1)</script>\n\n![x](https://example.com/x.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nconst veryLongLineOfCode = "x".repeat(400) + "no break here at all, the reader must scroll or wrap it";\n```\n\nhttps://example.com/a/very/long/url/that/has/no/spaces/and/keeps/going/and/going/and/going/and/going/for/a/while',
        kind: "note",
      },
      { title: "A very long body", body: "Lorem ipsum dolor sit amet. ".repeat(700), kind: "note" },
      {
        title: "Về việc học tiếng Việt mỗi ngày, đều đặn",
        body: "Mỗi ngày một ít.",
        kind: "preference",
      },
    ];
    for (const m of edge) await call("memory_save", m);
    const gone = await call("memory_save", {
      title: "Archived on purpose",
      body: "This one is archived.",
      kind: "note",
    });
    const goneId = (gone.memory as { id?: string } | undefined)?.id ?? gone.id;
    if (typeof goneId === "string") await call("memory_forget", { id: goneId });
    await call("session_save_summary", {
      title: `A session whose title goes on and on ${"and on ".repeat(20)}`,
      summary: "東京の計画について話した。 مرحبا. Tóm tắt bằng tiếng Việt.",
      project: CJK_PROJECT,
    });
  } finally {
    await client.close();
  }
}
