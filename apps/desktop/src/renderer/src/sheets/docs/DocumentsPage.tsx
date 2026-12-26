import type { DocListEntry } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import controls from "../../components/controls.module.css";
import { ChevronIcon, DocIcon, FolderIcon, PlusIcon, SearchIcon } from "../../components/icons";
import { contextMenu } from "../../components/native";
import { PaneToggle } from "../../components/PaneToggle";
import { PaneSplitter } from "../../components/ResizeHandle";
import { SearchInput } from "../../components/SearchInput";
import { useElementWidth, useStoredOpen, useStoredSize } from "../../components/sizes";
import {
  isDocChangedElsewhere,
  useDeleteDoc,
  useEmptyDocRecycle,
  useMoveDoc,
  useRestoreDoc,
  useWriteDoc,
} from "../../data/mutations";
import { useDocs } from "../../data/queries";
import { rpc } from "../../host";
import { formatDay } from "../../panel/labels";
import { ToolSlot, useProjectValue } from "../project/ProjectBrowser";
import { DocPane } from "./DocPane";
import styles from "./DocumentsPage.module.css";
import { flushDocEditors, moveDocDrafts } from "./doc-drafts";
import { docMenu, folderMenu } from "./docMenu";
import {
  baseName,
  buildTree,
  docFileName,
  type FolderNode,
  isWithin,
  joinPath,
  nameProblem,
  parentOf,
  pathTaken,
  recycledDocs,
  type TreeNode,
  withoutMd,
} from "./tree-model";

type Selection = { type: "doc" | "folder"; path: string } | null;

/** What the name form is for. `in`: the folder the new thing goes in. */
type Naming =
  | { what: "new-doc"; in: string }
  | { what: "new-folder"; in: string }
  | { what: "rename"; type: "doc" | "folder"; path: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * A project's documents: the folder tree on the left with the recycle folder under it, and the
 * selected document on the right. Documents are real Markdown files in the project's folder;
 * Claude reads and writes the same ones.
 */
/** The tree's default width, and how far the edge beside it may be dragged. */
const TREE_WIDTH = 264;
const TREE_MIN = 180;
const TREE_MAX = 480;
/** The document keeps at least this much. */
const DOC_MIN = 360;

export function DocumentsPage({
  projectId,
  initialPath,
}: {
  projectId: string;
  /** The document to open first, if any. */
  initialPath: string | null;
}) {
  const docs = useDocs(projectId);
  // Esc goes back to the project page; an open editor saves as it closes (DocEditor).

  const [split, setSplit] = useState<HTMLDivElement | null>(null);
  const treeMax = Math.max(
    TREE_MIN,
    Math.min(TREE_MAX, (useElementWidth(split) ?? 1200) - DOC_MIN),
  );
  const [storedTreeWidth, setTreeWidth, resetTreeWidth] = useStoredSize("documents.tree", {
    min: TREE_MIN,
    max: treeMax,
  });
  const treeWidth = storedTreeWidth ?? Math.min(TREE_WIDTH, treeMax);
  const [showTree, setShowTree] = useStoredOpen("documents.tree");
  const slot = useContext(ToolSlot);
  const treePane = useRef<HTMLElement>(null);
  const write = useWriteDoc();
  const move = useMoveDoc();
  const [selected, setSelected] = useProjectValue<Selection>(
    projectId,
    "docs.selection",
    null,
    initialPath ? { type: "doc", path: initialPath } : undefined,
  );
  const [expanded, setExpanded] = useProjectValue<Set<string>>(
    projectId,
    "docs.expanded",
    new Set(),
  );
  const [pending, setPending] = useState<string[]>([]);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [justMade, setJustMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The palette may name another document while this page is open.
  useEffect(() => {
    if (initialPath) setSelected({ type: "doc", path: initialPath });
  }, [initialPath, setSelected]);

  const all = docs.data ?? [];
  const [term, find] = useState("");
  const tree = useMemo(() => buildTree(docs.data ?? [], pending), [docs.data, pending]);
  const recycled = useMemo(() => recycledDocs(docs.data ?? []), [docs.data]);
  const folders = useMemo(() => ["", ...allFolders(tree)], [tree]);

  // A selected document's folders are open, so it can be seen in the tree.
  const selectedPath = selected?.path;
  useEffect(() => {
    if (!selectedPath) return;
    setExpanded((was) => {
      const next = new Set(was);
      for (let p = parentOf(selectedPath); p !== ""; p = parentOf(p)) next.add(p);
      return next.size === was.size ? was : next;
    });
  }, [selectedPath, setExpanded]);

  const entry =
    selected?.type === "doc"
      ? (all.find((d) => !d.recycled && d.path === selected.path) ?? null)
      : null;
  /** New things go in the selected folder, or beside the selected document. */
  const targetFolder =
    selected === null ? "" : selected.type === "folder" ? selected.path : parentOf(selected.path);

  const select = (next: Selection) => {
    setError(null);
    setJustMade(null);
    setSelected(next);
  };
  const toggle = (path: string) =>
    setExpanded((was) => {
      const next = new Set(was);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  /** Moves or renames; the selection follows. */
  const moveTo = async (type: "doc" | "folder", from: string, to: string) => {
    if (from === to) return;
    setError(null);
    try {
      // Whatever is typed in an editor on what moves is saved first, and what can't be saved
      // (a conflict) goes with it; an open editor opens again at the new place.
      const editing = await flushDocEditors(projectId, from);
      await move.mutateAsync({ project: projectId, from, to });
      moveDocDrafts(projectId, from, to);
      const reopen = editing.find((path) => selected?.type === "doc" && path === selected.path);
      if (reopen) setJustMade(to + reopen.slice(from.length));
      setSelected((was) =>
        was && isWithin(was.path, from) ? { ...was, path: to + was.path.slice(from.length) } : was,
      );
      if (type === "folder") {
        setExpanded(
          (was) =>
            new Set([...was].map((p) => (isWithin(p, from) ? to + p.slice(from.length) : p))),
        );
      }
    } catch (err) {
      setError(`Couldn't move it. ${message(err)}`);
    }
  };

  const moveFolder = (folder: FolderNode, parent: string) => {
    const from = folder.path;
    const to = joinPath(parent, folder.name);
    if (pathTaken(all, to) || pending.includes(to)) {
      setError("A folder or document with that name is already there.");
    } else if (folder.pending) {
      // Not on disk yet: only the tree's own note of it moves.
      setPending((was) => was.map((p) => (p === from ? to : p)));
      setSelected({ type: "folder", path: to });
    } else {
      void moveTo("folder", from, to);
    }
  };

  // ---- A row's menu, on a Mac ----
  const remove = useDeleteDoc();
  const openOutside = async (path: string) => {
    setError(null);
    try {
      const { file } = await rpc.call("readDoc", { project: projectId, path });
      await window.kepler.openDocument(file);
    } catch (err) {
      setError(message(err));
    }
  };
  const menuOfDoc = (doc: DocListEntry) => {
    select({ type: "doc", path: doc.path });
    return docMenu({
      missing: doc.missing,
      ready: true,
      deleting: remove.isPending,
      folder: parentOf(doc.path),
      folders,
      onOpenOutside: () => void openOutside(doc.path),
      onRename: () => setNaming({ what: "rename", type: "doc", path: doc.path }),
      onMove: (folder) => void moveTo("doc", doc.path, joinPath(folder, baseName(doc.path))),
      onDelete: () =>
        remove.mutate(
          { project: projectId, path: doc.path },
          {
            onSuccess: () => select(null),
            onError: (e) => setError(`Couldn't delete it. ${e.message}`),
          },
        ),
    });
  };
  const menuOfFolder = (folder: FolderNode) => {
    select({ type: "folder", path: folder.path });
    return folderMenu({
      parent: parentOf(folder.path),
      folders: folders.filter((f) => !isWithin(f, folder.path)),
      onNewDoc: () => setNaming({ what: "new-doc", in: folder.path }),
      onNewFolder: () => setNaming({ what: "new-folder", in: folder.path }),
      onRename: () => setNaming({ what: "rename", type: "folder", path: folder.path }),
      onMove: (parent) => moveFolder(folder, parent),
    });
  };

  const submitName = async (name: string): Promise<string | null> => {
    if (!naming) return null;
    const problem = nameProblem(name);
    if (problem) return problem;
    if (naming.what === "new-folder") {
      const path = joinPath(naming.in, name.trim());
      if (pathTaken(all, path) || pending.includes(path)) return "That name is taken here.";
      setPending((was) => [...was, path]);
      setExpanded((was) => new Set(was).add(path).add(naming.in));
      setSelected({ type: "folder", path });
    } else if (naming.what === "new-doc") {
      const path = joinPath(naming.in, docFileName(name));
      try {
        // 0: only if nothing is there yet, so an existing document is never replaced.
        const made = await write.mutateAsync({
          project: projectId,
          path,
          content: `# ${withoutMd(name.trim())}\n\n`,
          expected_version: 0,
        });
        setPending((was) => was.filter((p) => !isWithin(made.path, p)));
        setJustMade(made.path);
        setSelected({ type: "doc", path: made.path });
      } catch (err) {
        return isDocChangedElsewhere(err) ? "That name is taken here." : message(err);
      }
    } else {
      const isDoc = naming.type === "doc";
      const to = joinPath(parentOf(naming.path), isDoc ? docFileName(name) : name.trim());
      if (
        to !== naming.path &&
        to.toLowerCase() !== naming.path.toLowerCase() &&
        pathTaken(all, to)
      ) {
        return "That name is taken here.";
      }
      if (!isDoc && pending.includes(naming.path)) {
        setPending((was) => was.map((p) => (p === naming.path ? to : p)));
        setSelected({ type: "folder", path: to });
      } else {
        await moveTo(naming.type, naming.path, to);
      }
    }
    setNaming(null);
    return null;
  };

  // ---- Drag to move ----
  const [dragging, setDragging] = useState<{ type: "doc" | "folder"; path: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const canDrop = (folder: string) =>
    dragging !== null &&
    parentOf(dragging.path) !== folder &&
    !(dragging.type === "folder" && isWithin(folder, dragging.path));
  const dropProps = (folder: string) => ({
    onDragOver: (event: DragEvent) => {
      if (!canDrop(folder)) return;
      event.preventDefault();
      event.stopPropagation();
      setOver(folder);
    },
    onDragLeave: () => setOver((was) => (was === folder ? null : was)),
    onDrop: (event: DragEvent) => {
      if (!dragging || !canDrop(folder)) return;
      event.preventDefault();
      event.stopPropagation();
      setOver(null);
      void moveTo(dragging.type, dragging.path, joinPath(folder, baseName(dragging.path)));
      setDragging(null);
    },
  });

  const renderNodes = (nodes: TreeNode[], depth: number) => (
    <ul className={styles.nodes} aria-label={depth === 0 ? "Folders and documents" : undefined}>
      {nodes.map((node) => {
        const isSelected = selected?.type === node.type && selected.path === node.path;
        const open = node.type === "folder" && expanded.has(node.path);
        return (
          <li
            key={`${node.type}:${node.path}`}
            {...(node.type === "folder" ? dropProps(node.path) : {})}
          >
            <button
              type="button"
              className={styles.node}
              style={{ paddingLeft: 8 + depth * 16 }}
              aria-expanded={node.type === "folder" ? open : undefined}
              aria-current={isSelected ? "true" : undefined}
              data-selected={isSelected ? "" : undefined}
              data-over={node.type === "folder" && over === node.path ? "" : undefined}
              data-missing={node.type === "doc" && node.doc.missing ? "" : undefined}
              draggable={!(node.type === "folder" && node.pending)}
              onDragStart={() => setDragging({ type: node.type, path: node.path })}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onClick={() => {
                if (node.type === "folder") toggle(node.path);
                select({ type: node.type, path: node.path });
              }}
              {...contextMenu(() =>
                node.type === "doc" ? menuOfDoc(node.doc) : menuOfFolder(node),
              )}
            >
              {node.type === "folder" ? (
                <span className={styles.chevron} data-open={open ? "" : undefined}>
                  <ChevronIcon />
                </span>
              ) : (
                <span className={styles.chevron} />
              )}
              {node.type === "folder" ? <FolderIcon /> : <DocIcon />}
              <span className={styles.nodeName}>{node.name}</span>
              {node.type === "doc" && node.doc.missing && (
                <span className={styles.flag}>File missing</span>
              )}
            </button>
            {node.type === "folder" && open && renderNodes(node.children, depth + 1)}
          </li>
        );
      })}
    </ul>
  );

  const selectedFolder = selected?.type === "folder" ? findFolder(tree, selected.path) : null;
  const folderMoveId = useId();

  return (
    <div className={styles.page}>
      {slot &&
        createPortal(
          <PaneToggle
            name="Documents list"
            side="left"
            open={showTree}
            toggle={(show) => {
              // The name form is in the list, so it goes with it.
              setNaming(null);
              setShowTree(show);
            }}
          />,
          slot,
        )}
      <div
        ref={setSplit}
        className={styles.split}
        data-tree={showTree ? undefined : "closed"}
        style={{ "--pane-width": `${treeWidth}px` } as CSSProperties}
      >
        <PaneSplitter
          pane={treePane}
          width={treeWidth}
          min={TREE_MIN}
          max={treeMax}
          onChange={setTreeWidth}
          onReset={resetTreeWidth}
          label="Resize the documents list"
          className={styles.splitter}
        />
        <nav ref={treePane} className={styles.side} aria-label="Documents of this project">
          <div className={styles.toolbar}>
            <button
              type="button"
              className={controls.secondary}
              onClick={() => setNaming({ what: "new-doc", in: targetFolder })}
            >
              <PlusIcon />
              New document
            </button>
            <button
              type="button"
              className={controls.button}
              onClick={() => setNaming({ what: "new-folder", in: targetFolder })}
            >
              <FolderIcon />
              New folder
            </button>
          </div>
          {naming && (
            <NameForm
              key={JSON.stringify(naming)}
              naming={naming}
              onSubmit={submitName}
              onCancel={() => setNaming(null)}
            />
          )}
          {error && (
            <p className={controls.error} role="alert">
              {error}
            </p>
          )}

          <div className={styles.tree} data-over={over === "" ? "" : undefined} {...dropProps("")}>
            {docs.isError ? (
              <p className={styles.help} role="alert">
                {`Couldn't list the documents. ${docs.error.message}`}
              </p>
            ) : !docs.data ? (
              <p className={styles.help}>Loading…</p>
            ) : tree.length === 0 ? (
              <p className={styles.help}>
                No documents yet. Make one here, or ask Claude to write a plan or notes into this
                project.
              </p>
            ) : (
              renderNodes(tree, 0)
            )}
          </div>

          <Recycle project={projectId} docs={recycled} />
        </nav>

        <div className={styles.main}>
          {selectedPath && (
            <nav className={styles.crumbs} aria-label="Document path">
              <button type="button" onClick={() => select(null)}>
                Docs
              </button>
              {selectedPath.split("/").map((part, i, parts) => {
                const path = parts.slice(0, i + 1).join("/");
                return (
                  <span key={path}>
                    <ChevronIcon />
                    {i === parts.length - 1 ? (
                      <span>{part}</span>
                    ) : (
                      <button type="button" onClick={() => select({ type: "folder", path })}>
                        {part}
                      </button>
                    )}
                  </span>
                );
              })}
            </nav>
          )}
          {entry ? (
            <DocPane
              project={projectId}
              entry={entry}
              docs={all}
              folders={folders}
              startEditing={justMade === entry.path}
              onOpen={(path) => select({ type: "doc", path })}
              onRename={() => setNaming({ what: "rename", type: "doc", path: entry.path })}
              onMove={(folder) =>
                void moveTo("doc", entry.path, joinPath(folder, baseName(entry.path)))
              }
              onDeleted={() => select(null)}
            />
          ) : selectedFolder ? (
            <div className={styles.folderPane}>
              <h2 className={styles.folderName}>{selectedFolder.name}</h2>
              <p className={styles.help}>
                {selectedFolder.pending
                  ? "This folder is empty. It is kept once it has a document."
                  : plural(countDocs(selectedFolder), "document", "documents")}
              </p>
              <div className={controls.row}>
                <button
                  type="button"
                  className={controls.secondary}
                  onClick={() => setNaming({ what: "new-doc", in: selectedFolder.path })}
                >
                  <PlusIcon />
                  New document here
                </button>
                <button
                  type="button"
                  className={controls.button}
                  onClick={() =>
                    setNaming({ what: "rename", type: "folder", path: selectedFolder.path })
                  }
                >
                  Rename
                </button>
                <label className={styles.move} htmlFor={folderMoveId}>
                  <span className={controls.hidden}>Move to</span>
                  <select
                    id={folderMoveId}
                    className={controls.select}
                    value={parentOf(selectedFolder.path)}
                    onChange={(event) => moveFolder(selectedFolder, event.target.value)}
                  >
                    {folders
                      .filter((f) => !isWithin(f, selectedFolder.path))
                      .map((f) => (
                        <option key={f} value={f}>
                          {f === "" ? "Top of the project" : f}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            </div>
          ) : selected?.type === "doc" && docs.data && docs.isFetching ? (
            // The list is on its way (the app's own write just changed it): not known to be missing.
            <p className={styles.help}>Loading…</p>
          ) : selected?.type === "doc" && docs.data ? (
            <p className={styles.help}>
              {`There is no document at ${selected.path} any more. It may have been moved or deleted.`}
            </p>
          ) : all.some((d) => !d.recycled) ? (
            <section className={styles.index} aria-label="Project documents">
              <header>
                <h2>Documents</h2>
                <label>
                  <SearchIcon />
                  <SearchInput
                    layout="group"
                    type="search"
                    aria-label="Find a document"
                    placeholder="Find a document"
                    value={term}
                    onValue={find}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && term) {
                        e.stopPropagation();
                        find("");
                      }
                    }}
                  />
                </label>
              </header>
              <div className={styles.docHeading}>
                <span>Name</span>
                <span>Last edited</span>
              </div>
              <div className={styles.files}>
                {all
                  .filter(
                    (d) =>
                      !d.recycled &&
                      `${d.title} ${d.path}`.toLowerCase().includes(term.trim().toLowerCase()),
                  )
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
                  .map((d) => (
                    <button
                      type="button"
                      key={d.path}
                      onClick={() => select({ type: "doc", path: d.path })}
                      aria-label={`Open document ${d.path}`}
                      {...contextMenu(() => menuOfDoc(d))}
                    >
                      <DocIcon />
                      <span>{d.title || withoutMd(baseName(d.path))}</span>
                      <small>{d.missing ? "File missing" : parentOf(d.path)}</small>
                      <time dateTime={d.updatedAt}>{formatDay(d.updatedAt)}</time>
                    </button>
                  ))}
              </div>
              <p className={styles.noMatch}>
                No matching documents.{" "}
                <button type="button" className={controls.button} onClick={() => find("")}>
                  Clear search
                </button>
              </p>
            </section>
          ) : (
            <p className={styles.help}>
              {docs.isPending
                ? "Loading documents…"
                : docs.isError
                  ? "Couldn’t load documents."
                  : "Create a Markdown document to keep project notes and plans alongside your sessions."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function allFolders(nodes: TreeNode[]): string[] {
  return nodes.flatMap((n) => (n.type === "folder" ? [n.path, ...allFolders(n.children)] : []));
}

function findFolder(nodes: TreeNode[], path: string): FolderNode | null {
  for (const node of nodes) {
    if (node.type !== "folder") continue;
    if (node.path === path) return node;
    const inside = findFolder(node.children, path);
    if (inside) return inside;
  }
  return null;
}

const countDocs = (folder: FolderNode): number =>
  folder.children.reduce((n, c) => n + (c.type === "doc" ? 1 : countDocs(c)), 0);

// ---- Naming: new document, new folder, rename ----

function NameForm({
  naming,
  onSubmit,
  onCancel,
}: {
  naming: Naming;
  /** Why the name was refused, or null when it was taken. */
  onSubmit(name: string): Promise<string | null>;
  onCancel(): void;
}) {
  const id = useId();
  const [name, setName] = useState(
    naming.what === "rename" ? withoutMd(baseName(naming.path)) : "",
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const where = naming.what === "rename" ? null : naming.in;
  const label =
    naming.what === "new-doc"
      ? "Name of the new document"
      : naming.what === "new-folder"
        ? "Name of the new folder"
        : `New name for ${baseName(naming.path)}`;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      setProblem(await onSubmit(name));
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={styles.nameForm}
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        // Esc closes the form first; with no form, Esc is the window's again.
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <label htmlFor={id}>{label}</label>
      {where !== null && where !== "" && <p className={styles.help}>{`In ${where}`}</p>}
      <input
        id={id}
        className={controls.field}
        value={name}
        // biome-ignore lint/a11y/noAutofocus: the person just asked for this form
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
          setProblem(null);
        }}
      />
      {problem && (
        <p className={controls.error} role="alert">
          {problem}
        </p>
      )}
      <div className={controls.row}>
        <button type="submit" className={controls.primary} disabled={busy || name.trim() === ""}>
          {naming.what === "rename" ? "Rename" : "Create"}
        </button>
        <button type="button" className={controls.button} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- Recycle folder ----

function Recycle({ project, docs }: { project: string; docs: DocListEntry[] }) {
  const restore = useRestoreDoc();
  const empty = useEmptyDocRecycle();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  return (
    <section className={styles.recycle} aria-label="Recycle folder">
      <button
        type="button"
        className={styles.recycleHead}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={styles.chevron} data-open={open ? "" : undefined}>
          <ChevronIcon />
        </span>
        Recycle folder
        <span className={styles.count}>{docs.length}</span>
      </button>
      {open && (
        <div id={listId} className={styles.recycleBody}>
          {docs.length === 0 ? (
            <p className={styles.help}>Deleted documents wait here until you empty it.</p>
          ) : (
            <>
              <ul className={styles.recycled}>
                {docs.map((d) => (
                  // Two deleted documents can share a path (not a moment); the newest comes back first.
                  <li key={`${d.path}:${d.updatedAt}`} className={styles.recycledRow}>
                    <span className={styles.recycledName}>
                      {d.path}
                      <span className={styles.when}>{`Deleted ${formatDay(d.updatedAt)}`}</span>
                    </span>
                    <button
                      type="button"
                      className={controls.button}
                      aria-label={`Restore ${d.path}`}
                      disabled={restore.isPending}
                      onClick={() => {
                        setError(null);
                        restore.mutate(
                          { project, path: d.path },
                          { onError: (e) => setError(`Couldn't restore it. ${e.message}`) },
                        );
                      }}
                    >
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className={controls.button} onClick={() => setAsking(true)}>
                Empty…
              </button>
            </>
          )}
          {error && (
            <p className={controls.error} role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title={`Delete ${plural(docs.length, "document", "documents")} forever?`}
          destructive
          confirmLabel="Delete forever"
          busy={empty.isPending}
          error={empty.isError ? `Couldn't empty it. ${empty.error.message}` : null}
          onCancel={() => {
            empty.reset();
            setAsking(false);
          }}
          onConfirm={() => empty.mutate({ project }, { onSuccess: () => setAsking(false) })}
        >
          The files and their whole history are removed from this computer. This can't be undone.
        </ConfirmDialog>
      )}
    </section>
  );
}
