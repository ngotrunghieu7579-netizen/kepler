// Open in editor: the one kind of file the window may ask the shell to open. A project document
// is a Markdown file inside `<data>\projects\<project>\`; nothing else is opened, so a path the
// renderer was tricked into sending can't run a program.
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { shell } from "electron";
import { isNetworkPath } from "./folders";

/**
 * An existing .md file inside a project's folder, outside its recycle folder. Links are followed
 * before the check, so one that points out of the data folder is refused.
 */
export function isOpenableDocument(path: unknown, dataDir: string): path is string {
  if (typeof path !== "string" || path === "" || isNetworkPath(path) || !isAbsolute(path)) {
    return false;
  }
  try {
    const real = realpathSync(path);
    const inside = relative(realpathSync(join(dataDir, "projects")), real);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return false;
    const parts = inside.split(sep);
    // <project>\...\name.md, with no dot folder (.recycle) on the way.
    if (parts.length < 2 || parts.some((part) => part.startsWith("."))) return false;
    return /\.md$/i.test(real) && statSync(real).isFile();
  } catch {
    return false;
  }
}

/** Opens a document in the system's editor for Markdown. Throws, with a sentence for the person, when it can't. */
export async function openDocument(path: unknown, dataDir: string): Promise<void> {
  if (!isOpenableDocument(path, dataDir)) {
    throw new Error("That document's file isn't there any more.");
  }
  const failure = await shell.openPath(realpathSync(path));
  if (failure) throw new Error(failure);
}
