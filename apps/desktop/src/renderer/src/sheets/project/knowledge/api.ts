import { useQuery } from "@tanstack/react-query";
import { rpc } from "../../../host";
import type { HostParams, HostResult } from "../../../rpc";

export type KnowledgeView = HostResult<"knowledge">;
export type Section = KnowledgeView["sections"][number];
export type Offer = KnowledgeView["suggestions"][number];
export type TopicEdit = HostParams<"editTopic">;
export type Navigate = (tab: "sessions" | "knowledge" | "handoffs" | "docs", id?: string) => void;
/** The page first, then the lists behind it. */
export type View = "Overview" | "Records" | "Review" | "History" | "Connections";
export const pageSize = 20;

export function useKnowledge(
  project: string | null,
  section = "",
  offset = 0,
  subject = "",
  statementOffset = 0,
  briefOffset = 0,
  linkSources?: string[],
  timelineLimit?: number,
) {
  return useQuery({
    queryKey: [
      "knowledge",
      project,
      section,
      offset,
      subject,
      statementOffset,
      briefOffset,
      linkSources,
      timelineLimit,
    ],
    // Moving inside one project keeps the list on screen, so focus and scrolling stay put.
    placeholderData: (previous, query) => (query?.queryKey[1] === project ? previous : undefined),
    queryFn: () =>
      rpc.call("knowledge", {
        project: project ?? undefined,
        section: section || undefined,
        offset,
        subject: subject || undefined,
        statementOffset,
        briefOffset,
        linkSources,
        timelineLimit,
        limit: pageSize,
      }),
  });
}

export function outline(sections: Section[]) {
  const children = new Map<string | null, Section[]>();
  for (const t of sections) {
    const list = children.get(t.parentId) ?? [];
    list.push(t);
    children.set(t.parentId, list);
  }
  const rows: { node: Section; path: Section[]; hasChildren: boolean }[] = [];
  const visit = (id: string | null, path: Section[]) => {
    for (const node of children.get(id) ?? []) {
      rows.push({ node, path, hasChildren: children.has(node.id) });
      visit(node.id, [...path, node]);
    }
  };
  visit(null, []);
  return rows;
}

export const labels = {
  implementation: "Implementation",
  decisions: "Decisions and reasoning",
  constraints: "Constraints and dependencies",
  limitations: "Known limitations",
  questions: "Open questions",
  changes: "Changes and earlier approaches",
};
