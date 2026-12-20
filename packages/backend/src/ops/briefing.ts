// The briefing as an operation: resolves the project, then builds the same text the hook prints.
import { z } from "zod";
import { buildBriefing } from "../briefing/briefing.js";
import { memoriesIn, recordBriefing } from "../db/briefing-record.js";
import { matchProjectForCwd, normalizeFolder } from "../db/folders.js";
import { type Store, writeTx } from "../db/open.js";
import { guessProject } from "../db/project-guess.js";
import { callScope } from "../provenance/scope.js";
import type { Caller } from "../types.js";
import { resolveProject } from "./projects.js";

export const getBriefingInput = z.object({
  project: z.string().trim().min(1).optional().describe("Project name or id"),
  path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "The absolute folder you are working in, when you don't know the project: Memento finds it from the folders linked to projects",
    ),
});
export type GetBriefingInput = z.input<typeof getBriefingInput>;

/**
 * A named project wins. Otherwise a folder finds its project as Claude Code's start hook does:
 * the longest linked folder, nothing for an ignored one, else a guess that the briefing marks
 * and asks the user to confirm.
 */
/** memory_briefing. A Claude Code session Kepler resolved itself gets the text recorded with it. */
export function getBriefing(store: Store, client: Caller, raw: GetBriefingInput = {}): string {
  const text = briefingText(store, client, raw);
  const sessionId = callScope().automaticSession;
  if (sessionId) {
    try {
      writeTx(store, () =>
        recordBriefing(store, {
          sessionId,
          source: "memory_briefing",
          text,
          memories: memoriesIn(store.db, text),
          at: new Date(),
        }),
      );
    } catch {} // the record is a convenience: the briefing is what matters
  }
  return text;
}

function briefingText(store: Store, client: Caller, raw: GetBriefingInput): string {
  const input = getBriefingInput.parse(raw);
  if (input.project) {
    return buildBriefing(store, { client, projectId: resolveProject(store, input.project).id });
  }
  if (!input.path) return buildBriefing(store, { client, projectId: null });
  const folder = normalizeFolder(input.path).path;
  const match = matchProjectForCwd(store.db, folder);
  if (match && "projectId" in match) {
    return buildBriefing(store, { client, projectId: match.projectId, folder });
  }
  if (match) return buildBriefing(store, { client, projectId: null, folder }); // an ignored folder
  const guess = guessProject(store.db, folder);
  return buildBriefing(store, {
    client,
    projectId: guess?.projectId ?? null,
    guessed: guess !== null,
    folder,
  });
}
