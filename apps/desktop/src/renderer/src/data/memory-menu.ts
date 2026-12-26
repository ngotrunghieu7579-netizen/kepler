import type { MenuEntry } from "../components/ActionMenu";
import { useAppState } from "../state/app-state";
import { useArchiveMemory } from "./mutations";
import { useCopy } from "./session-actions";
import { useUndo } from "./undo";

/** A memory row's menu, the same in Records, a project's pages and a session's memories. */
export function useMemoryMenu() {
  const [, dispatch] = useAppState();
  const { notify } = useUndo();
  const archive = useArchiveMemory();
  const copy = useCopy();
  return (memory: { id: string; title: string; archived?: boolean }): MenuEntry[] => {
    const { id, title } = memory;
    return [
      { label: "Open", run: () => dispatch({ type: "selectMemory", id }) },
      ...(memory.archived
        ? []
        : [{ label: "Edit", run: () => dispatch({ type: "selectMemory", id, intent: "edit" }) }]),
      { label: "Copy title", run: () => void copy(title) },
      ...(memory.archived
        ? []
        : [
            {
              label: "Archive",
              separator: true,
              run: () =>
                archive.mutate(
                  { id },
                  { onError: (error) => notify(`Couldn't archive it. ${error.message}`) },
                ),
            },
          ]),
    ];
  };
}
