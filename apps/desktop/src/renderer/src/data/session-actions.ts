import type { SessionRowView } from "@kepler/backend/protocol";
import type { MenuEntry } from "../components/ActionMenu";
import { resumeCommand } from "../sheets/sessions/resume";
import { useArchiveSession, useRestoreSession } from "./mutations";
import { useUndo } from "./undo";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useCopy() {
  const { notify } = useUndo();
  return async (text: string, said = `Copied: ${text}`) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(said);
    } catch {
      notify(`Couldn't copy: ${text}`);
    }
  };
}

/** A session row's menu: what its reading pane offers, without opening it first. */
export function useSessionMenu(onOpen: (id: string) => void, onGone?: (id: string) => void) {
  const { notify } = useUndo();
  const archive = useArchiveSession();
  const restore = useRestoreSession();
  const copy = useCopy();
  return (s: SessionRowView): MenuEntry[] => {
    const resume = resumeCommand(s);
    const act = async (what: "archive" | "restore") => {
      try {
        await (what === "archive" ? archive : restore).mutateAsync({ id: s.id });
        onGone?.(s.id);
      } catch (error) {
        notify(`Couldn't ${what} it. ${message(error)}`);
      }
    };
    return [
      { label: "Open session", run: () => onOpen(s.id) },
      ...(resume ? [{ label: "Copy resume command", run: () => void copy(resume) }] : []),
      { label: "Copy title", run: () => void copy(s.title || "Untitled session") },
      s.archived
        ? { label: "Restore", separator: true, run: () => void act("restore") }
        : { label: "Archive", separator: true, run: () => void act("archive") },
    ];
  };
}
