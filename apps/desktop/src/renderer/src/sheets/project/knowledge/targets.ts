import { useAppState } from "../../../state/app-state";
import type { KnowledgeView, Navigate } from "./api";

export type Link = KnowledgeView["connections"]["items"][number];

/** Opens whatever a connection points at, in the place that reads it. */
export function useOpenTarget(go: Navigate) {
  const [, dispatch] = useAppState();
  return ({ id, type, path }: Pick<Link["target"], "id" | "type" | "path">) => {
    // A file on disk is named by its path. Nothing here opens it.
    if (type === "file") return;
    if (type === "memory") dispatch({ type: "selectMemory", id });
    else if (type === "skill") dispatch({ type: "openSheet", sheet: "skills", target: id });
    else if (type === "document") go("docs", path);
    else
      dispatch({
        type: "openSheet",
        sheet: type === "handoff" ? "handoffs" : "sessions",
        target: id,
      });
  };
}
