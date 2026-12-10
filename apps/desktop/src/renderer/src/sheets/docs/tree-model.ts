// The Documents tree as plain data: folders made from document paths, the names a person may
// type, and where a link inside a document leads. No React.
import type { DocListEntry } from "@kepler/backend/protocol";

export interface FolderNode {
  type: "folder";
  /** Full path inside the project, '/'-separated, no trailing slash. */
  path: string;
  name: string;
  children: TreeNode[];
  /** Made in this window and holding nothing yet: it becomes a real folder with its first document. */
  pending: boolean;
}

export interface DocNode {
  type: "doc";
  path: string;
  /** The file name without .md. */
  name: string;
  doc: DocListEntry;
}

export type TreeNode = FolderNode | DocNode;

const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;

/** Windows treats names that differ only in case as one name. */
const fold = (path: string) => path.normalize("NFC").toLowerCase();

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** The folder a path is in; "" for the top of the project. */
export const parentOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
export const joinPath = (folder: string, name: string) =>
  folder === "" ? name : `${folder}/${name}`;
export const withoutMd = (name: string) => name.replace(/\.md$/i, "");

/**
 * The live documents as a tree: folders first, then documents, each by name. `pendingFolders`
 * are folders made in this window that have no document yet.
 */
export function buildTree(docs: DocListEntry[], pendingFolders: string[] = []): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, FolderNode>();
  const folderAt = (path: string, pending: boolean): TreeNode[] => {
    if (path === "") return root;
    const known = folders.get(fold(path));
    if (known) {
      if (!pending) known.pending = false;
      return known.children;
    }
    const node: FolderNode = {
      type: "folder",
      path,
      name: baseName(path),
      children: [],
      pending,
    };
    folders.set(fold(path), node);
    folderAt(parentOf(path), pending).push(node);
    return node.children;
  };

  for (const doc of docs) {
    if (doc.recycled) continue;
    folderAt(parentOf(doc.path), false).push({
      type: "doc",
      path: doc.path,
      name: withoutMd(baseName(doc.path)),
      doc,
    });
  }
  for (const path of pendingFolders) folderAt(path, true);

  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      a.type === b.type ? compare(a.name, b.name) : a.type === "folder" ? -1 : 1,
    );
    for (const node of nodes) if (node.type === "folder") sort(node.children);
  };
  sort(root);
  return root;
}

/** The recycled documents, most recently deleted first. */
export function recycledDocs(docs: DocListEntry[]): DocListEntry[] {
  return docs.filter((d) => d.recycled).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Why a typed name can't be used, or null. The back end checks again; this answers while typing. */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return "Give it a name.";
  if (/[<>:"|?*\\/]/.test(trimmed)) return "A name can't contain < > : \" | ? * / or \\.";
  if (/^\./.test(trimmed)) return "A name can't start with a dot.";
  if (/[. ]$/.test(withoutMd(trimmed))) return "A name can't end in a dot or a space.";
  return null;
}

/** The file name for a typed document name: ".md" is added unless it is there. */
export const docFileName = (name: string) => `${withoutMd(name.trim())}.md`;

/** Whether a document or folder already has this path, whatever the case. */
export function pathTaken(docs: DocListEntry[], path: string): boolean {
  const wanted = fold(path);
  return docs.some(
    (d) => !d.recycled && (fold(d.path) === wanted || fold(d.path).startsWith(`${wanted}/`)),
  );
}

/** Whether `path` is `folder` itself or inside it. */
export const isWithin = (path: string, folder: string) =>
  fold(path) === fold(folder) || fold(path).startsWith(`${fold(folder)}/`);

/**
 * Where a link in a document leads. A relative link to a Markdown file gives the path of that
 * document inside the project (as the tree spells it, if it is there); anything else, a web
 * address included, gives null: the app opens no URLs.
 */
export function resolveDocLink(from: string, href: string, docs: DocListEntry[]): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("#")) {
    return null;
  }
  let target: string;
  try {
    target = decodeURIComponent(href.split(/[?#]/)[0] ?? "");
  } catch {
    return null;
  }
  if (!/\.md$/i.test(target)) return null;
  const parts = target.startsWith("/") ? [] : parentOf(from).split("/").filter(Boolean);
  for (const part of target.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null; // above the project
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const path = parts.join("/");
  const found = docs.find((d) => !d.recycled && fold(d.path) === fold(path));
  return found?.path ?? null;
}

/** How the Projects sheet is told to open a document: a project id and a path in one `sheetTarget`. */
const DOC_TARGET = "doc\u0000";
export const docTarget = (projectId: string, path: string | null) =>
  `${DOC_TARGET}${projectId}\u0000${path ?? ""}`;
export function parseDocTarget(target: string): { projectId: string; path: string | null } | null {
  if (!target.startsWith(DOC_TARGET)) return null;
  const [projectId = "", path = ""] = target.slice(DOC_TARGET.length).split("\u0000");
  return { projectId, path: path === "" ? null : path };
}
