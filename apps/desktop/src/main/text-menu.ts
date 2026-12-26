// A two-finger tap on text, on a Mac: Look Up, spelling, and Cut, Copy and Paste, as in any Mac app.
// Rows with a menu of their own never get here: the page takes that tap itself.
import {
  type BrowserWindow,
  type ContextMenuParams,
  clipboard,
  Menu,
  type MenuItemConstructorOptions,
} from "electron";

type Params = Pick<
  ContextMenuParams,
  "isEditable" | "selectionText" | "linkURL" | "misspelledWord" | "dictionarySuggestions"
> & {
  editFlags: Pick<
    ContextMenuParams["editFlags"],
    "canCut" | "canCopy" | "canPaste" | "canSelectAll"
  >;
};

interface Actions {
  replace(word: string): void;
  lookUp(): void;
  copy(text: string): void;
}

export function textMenuTemplate(p: Params, actions: Actions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = [];
  const selected = p.selectionText.replace(/\s+/g, " ").trim();
  if (p.isEditable && p.misspelledWord)
    groups.push(
      p.dictionarySuggestions.length
        ? p.dictionarySuggestions.map((word) => ({
            label: word,
            click: () => actions.replace(word),
          }))
        : [{ label: "No Guesses Found", enabled: false }],
    );
  if (/^https?:\/\//.test(p.linkURL))
    groups.push([{ label: "Copy Link", click: () => actions.copy(p.linkURL) }]);
  if (selected) {
    const short = selected.length > 24 ? `${selected.slice(0, 23)}…` : selected;
    groups.push([
      { label: `Look Up “${short.replaceAll("&", "&&")}”`, click: () => actions.lookUp() },
    ]);
  }
  if (p.isEditable)
    groups.push([
      { role: "cut", enabled: p.editFlags.canCut },
      { role: "copy", enabled: p.editFlags.canCopy },
      { role: "paste", enabled: p.editFlags.canPaste },
      { role: "selectAll", enabled: p.editFlags.canSelectAll },
    ]);
  else if (selected) groups.push([{ role: "copy" }]);
  return groups.flatMap((group, i) => (i > 0 ? [{ type: "separator" as const }, ...group] : group));
}

export function addTextMenu(win: BrowserWindow): void {
  if (process.platform !== "darwin") return;
  const contents = win.webContents;
  contents.on("context-menu", (_event, params) => {
    const template = textMenuTemplate(params, {
      replace: (word) => contents.replaceMisspelling(word),
      lookUp: () => contents.showDefinitionForSelection(),
      copy: (text) => clipboard.writeText(text),
    });
    if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
  });
}
