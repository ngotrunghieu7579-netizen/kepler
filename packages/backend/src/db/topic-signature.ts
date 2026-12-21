import { createHash } from "node:crypto";
import type { topicRows } from "./topics.js";
// A topic with no old names hashes as it did before migration 0010, and a scope with no
// secondary topics as it did before 0012, so undo tokens issued before an upgrade keep working.
export const topicSignature = ({ refs, ...state }: ReturnType<typeof topicRows>) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        ...state,
        topics: state.topics.map(({ aliases, ...t }) => (aliases?.length ? { ...t, aliases } : t)),
        ...(refs?.length ? { refs } : {}),
      }),
    )
    .digest("hex");
