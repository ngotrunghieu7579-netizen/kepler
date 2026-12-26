import type { MenuEntry } from "../../components/ActionMenu";
import { EditIcon, ExternalIcon, FolderIcon, TrashIcon } from "../../components/icons";

const folderChoices = (
  folders: readonly string[],
  here: string,
  move: (folder: string) => void,
) => ({
  label: "Move to",
  icon: <FolderIcon />,
  choices: folders.map((f) => ({
    label: f || "Top of the project",
    icon: <FolderIcon />,
    checked: f === here,
    run: () => {
      if (f !== here) move(f);
    },
  })),
});

/** A document's menu: the ••• button of an open document, and a tap on its row. */
export function docMenu(doc: {
  missing: boolean;
  ready: boolean;
  deleting: boolean;
  folder: string;
  folders: readonly string[];
  onOpenOutside: () => void;
  onRename: () => void;
  onMove: (folder: string) => void;
  onDelete: () => void;
}): MenuEntry[] {
  return [
    ...(!doc.missing
      ? [
          {
            label: "Open in editor",
            icon: <ExternalIcon />,
            disabled: !doc.ready,
            run: doc.onOpenOutside,
          },
        ]
      : []),
    { label: "Rename", icon: <EditIcon />, run: doc.onRename },
    folderChoices(doc.folders, doc.folder, doc.onMove),
    {
      label: "Delete",
      icon: <TrashIcon />,
      danger: true,
      separator: true,
      disabled: doc.deleting,
      run: doc.onDelete,
    },
  ];
}

export function folderMenu(folder: {
  parent: string;
  folders: readonly string[];
  onNewDoc: () => void;
  onNewFolder: () => void;
  onRename: () => void;
  onMove: (folder: string) => void;
}): MenuEntry[] {
  return [
    { label: "New document here", run: folder.onNewDoc },
    { label: "New folder here", run: folder.onNewFolder },
    { label: "Rename", separator: true, run: folder.onRename },
    folderChoices(folder.folders, folder.parent, folder.onMove),
  ];
}
