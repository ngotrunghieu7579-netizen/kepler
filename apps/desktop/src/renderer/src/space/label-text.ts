// What a body's name in the space says beside it, as in the prototype (Agreed 2026-12-07): its
// memory count, and how many of them are new today. The label's size for placing (label-layout.ts)
// counts this text too.
import type { SpaceScene } from "@kepler/backend/protocol";
import { NEW_FOR_MS } from "./moon-data";

export interface LabelCount {
  memories: number;
  fresh: number;
}

/** Each body's count, by "sun" or project id. */
export function labelCounts(scene: SpaceScene, now: number = Date.now()): Map<string, LabelCount> {
  const counts = new Map<string, LabelCount>([
    ["sun", { memories: scene.sun.memoryCount, fresh: 0 }],
    ...scene.planets.map((p) => [p.projectId, { memories: p.memoryCount, fresh: 0 }] as const),
  ]);
  for (const m of scene.moons) {
    if (now - Date.parse(m.createdAt) >= NEW_FOR_MS) continue;
    const c = counts.get(m.projectId ?? "sun");
    if (c) c.fresh++;
  }
  return counts;
}

/** The label's whole text, for its size: the name, the count and the new pill. */
export const labelText = (name: string, count: LabelCount | undefined): string =>
  count ? `${name}  ${count.memories}${count.fresh > 0 ? `  +${count.fresh}` : ""}` : name;
