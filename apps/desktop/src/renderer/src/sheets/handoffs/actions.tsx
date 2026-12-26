import type { HandoffResults } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { MenuEntry } from "../../components/ActionMenu";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useCopy } from "../../data/session-actions";
import { message, request } from "./api";

export type Action = "complete" | "force" | "archive" | "delete" | "update";
export const actions: Record<Action, string> = {
  complete: "Complete",
  force: "Force release",
  archive: "Archive",
  delete: "Delete forever",
  update: "Publish",
};

/** What each action does, said before it is done. */
export function consequence(action: Action, work: { done: number; total: number }): string {
  switch (action) {
    case "delete":
      return "The handoff and its revisions will be deleted. Backups may retain copies. Referenced originals and linked handoffs are untouched.";
    case "force":
      return "The previous claim will immediately stop working. Saved progress stays in History.";
    case "complete":
      return work.total > work.done
        ? "Unfinished tasks will stay unchecked."
        : "This marks the work as done.";
    default:
      return "You can still find this handoff using the Archived filter.";
  }
}

type Row = HandoffResults["list"]["items"][number];
type RowAction = Exclude<Action, "update">;

/** A handoff row's menu, and the question an action asks first. The version is the row's at the tap. */
export function useHandoffMenu(onOpen: (id: string) => void) {
  const client = useQueryClient();
  const copy = useCopy();
  const [asked, ask] = useState<{ row: Row; action: RowAction }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!asked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await request(asked.action, { id: asked.row.id, expected_version: asked.row.revision });
      await client.invalidateQueries({ queryKey: ["handoffs"] });
      ask(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const menu = (row: Row): MenuEntry[] => {
    const offered: RowAction[] =
      row.status === "open"
        ? ["complete", "archive"]
        : row.status === "in_progress"
          ? ["force"]
          : row.status === "archived"
            ? ["delete"]
            : ["archive"];
    return [
      { label: "Open handoff", run: () => onOpen(row.id) },
      { label: "Copy title", run: () => void copy(row.title) },
      ...offered.map((action, i) => ({
        label: `${actions[action]}…`,
        separator: i === 0,
        danger: action === "delete" || action === "force",
        run: () => {
          setError(null);
          ask({ row, action });
        },
      })),
    ];
  };
  const dialog = asked && (
    <ConfirmDialog
      title={`${actions[asked.action]} this handoff?`}
      destructive={asked.action === "delete" || asked.action === "force"}
      confirmLabel={actions[asked.action]}
      busy={busy}
      error={error}
      onCancel={() => ask(undefined)}
      onConfirm={() => void run()}
    >
      {consequence(asked.action, asked.row)}
    </ConfirmDialog>
  );
  return { menu, dialog };
}
