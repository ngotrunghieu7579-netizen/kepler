import type { MemoryListRow } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { ActionMenu, type MenuEntry } from "../../../components/ActionMenu";
import controls from "../../../components/controls.module.css";
import { BackIcon, ChevronIcon, PlusIcon } from "../../../components/icons";
import { PaneToggle } from "../../../components/PaneToggle";
import { PaneSplitter } from "../../../components/ResizeHandle";
import { ListGlide } from "../../../components/SelectionGlide";
import { useElementWidth, useStoredOpen, useStoredSize } from "../../../components/sizes";
import { useToggled } from "../../../components/useTravel";
import { rpc } from "../../../host";
import { errorSentence } from "../../../rpc";
import { useBackStep } from "../../../shell/back-steps";
import { useAppState } from "../../../state/app-state";
import { ABOUT_ME } from "../../BulkBar";
import { MemoryBrowser } from "../../MemoryBrowser";
import { useProjectValue } from "../ProjectBrowser";
import { type Navigate, outline, pageSize, type TopicEdit, useKnowledge, type View } from "./api";
import s from "./Knowledge.module.css";
import { type Edit, Organize } from "./Organize";
import { SectionPage } from "./SectionPage";
import { Understanding } from "./Understanding";

const NAMES: Record<Exclude<View, "Overview">, string> = {
  Review: "Review",
  Connections: "Connections",
  History: "History",
  Records: "All memories",
};

/** How far the edge beside the sections may be dragged, and what the page beside them keeps. */
const TREE = { min: 150, max: 400 };
const PAGE_MIN = 420;

/** The way back from a list to the page. Esc does the same. */
function Back({ title, focus, back }: { title: string; focus: boolean; back: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useBackStep(back);
  useEffect(() => {
    if (focus) button.current?.focus();
  }, [focus]);
  return (
    <button
      ref={button}
      type="button"
      className={s.back}
      aria-label={`Back to ${title}`}
      onClick={back}
    >
      <BackIcon />
      <span>{title}</span>
    </button>
  );
}

export function Knowledge({
  project,
  rows,
  go,
}: {
  project: string | null;
  rows: MemoryListRow[];
  go: Navigate;
}) {
  const client = useQueryClient();
  const [, dispatch] = useAppState();
  const [section, pick] = useProjectValue(project, "knowledge.section", "");
  const [view, setView] = useProjectValue<View>(project, "knowledge.view", "Overview");
  const [folded, fold] = useProjectValue(project, "knowledge.folded", new Set<string>());
  const [filed, rememberFiling] = useState<string[]>();
  const [offset, setOffset] = useState(0);
  const [subject, focus] = useState("");
  const [statementOffset, statements] = useState(0);
  const [briefOffset, briefs] = useState(0);
  const [timelineLimit, reach] = useState<number>();
  function openSubject(name: string) {
    focus(name);
    statements(0);
  }
  // Changing the view removes the control that had focus, so the new view takes it. Opening the
  // tab or choosing a section leaves focus where it is.
  const [arrived, arrive] = useState(false);
  const [workspace, measure] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(workspace) ?? 1200;
  const treePane = useRef<HTMLElement>(null);
  const treeMax = Math.max(TREE.min, Math.min(TREE.max, width - PAGE_MIN));
  const [treeSize, resizeTree, resetTree] = useStoredSize("knowledge.sections", {
    min: TREE.min,
    max: treeMax,
  });
  const treeWidth = treeSize ?? Math.round(Math.min(248, Math.max(174, width * 0.2)));
  const [showTree, revealTree] = useStoredOpen("knowledge.sections");
  const toggledTree = useToggled(showTree);
  const [edit, organize] = useState<Edit | null>(null);
  const [undo, setUndo] = useProjectValue<string | null>(project, "knowledge.undo", null);
  const [error, warn] = useState("");
  const {
    data,
    error: loadError,
    refetch,
    isPlaceholderData: stale,
  } = useKnowledge(
    project,
    section,
    offset,
    subject,
    statementOffset,
    briefOffset,
    filed,
    timelineLimit,
  );
  // While another section or subject loads, the list stays and its text waits.
  const wanted = JSON.stringify([section, subject, statementOffset]);
  const [loaded, settle] = useState(wanted);
  if (data && !stale && loaded !== wanted) settle(wanted);
  const waiting = stale && loaded !== wanted;
  function show(next: View) {
    setView(next);
    setOffset(0);
    arrive(true);
  }
  function select(id: string) {
    rememberFiling(undefined);
    pick(id);
    openSubject("");
    briefs(0);
    reach(undefined);
    show("Overview");
    arrive(false);
    warn("");
    const path = outline(data?.sections ?? []).find((t) => t.node.id === id)?.path ?? [];
    fold(new Set([...folded].filter((id) => !path.some((n) => n.id === id))));
  }
  const apply = async (input: TopicEdit) => {
    const result = await rpc.call("editTopic", { ...input, project: project ?? undefined });
    organize(null);
    warn("");
    setUndo(result.undoId);
    rememberFiling(undefined);
    if (input.ids?.length && ["move", "new", "add_secondary"].includes(input.action)) {
      select(result.topicId ?? "unfiled");
      rememberFiling(input.ids);
    } else if (input.action === "undo" || input.action === "remove") select("");
    else if (result.topicId && ["merge", "new", "reparent", "rename"].includes(input.action))
      select(result.topicId);
    await Promise.all(
      ["knowledge", "memories"].map((f) => client.invalidateQueries({ queryKey: [f] })),
    );
  };
  if (loadError)
    return (
      <div className={s.article}>
        <p role="alert">{errorSentence(loadError)}</p>
        <button type="button" className={controls.button} onClick={() => void refetch()}>
          Retry
        </button>
        {section && (
          <button type="button" className={controls.button} onClick={() => select("")}>
            All knowledge
          </button>
        )}
      </div>
    );
  if (!data)
    return (
      <p role="status" className={s.article}>
        Loading knowledge…
      </p>
    );
  const tree = outline(data.sections);
  const active = tree.find((t) => t.node.id === section);
  const current = active?.node;
  const title = current?.name ?? (section ? "Unfiled" : "All knowledge");
  const review = data.review.total + data.impacts.total + data.suggestions.length;
  const reading: MenuEntry[] = [
    { label: NAMES.Review, hint: review ? String(review) : undefined, run: () => show("Review") },
    { label: NAMES.Connections, run: () => show("Connections") },
    { label: NAMES.History, run: () => show("History") },
    { label: NAMES.Records, run: () => show("Records") },
  ];
  const organizing: MenuEntry[] = [
    { label: "New section", separator: true, run: () => organize({ action: "new" }) },
    ...(current
      ? [
          { label: "New subsection", run: () => organize({ action: "new", node: current }) },
          { label: "Rename section", run: () => organize({ action: "rename", node: current }) },
          { label: "Move section", run: () => organize({ action: "reparent", node: current }) },
          {
            label: "Merge into…",
            disabled: tree.length < 2,
            run: () => organize({ action: "merge", node: current }),
          },
          {
            label: "Remove section",
            danger: true,
            run: () => organize({ action: "remove", node: current }),
          },
        ]
      : []),
    {
      label: "File memories",
      separator: true,
      run: () => organize({ action: "move", node: current }),
    },
    {
      label: "Also list in section",
      disabled: !tree.length,
      run: () => organize({ action: "add_secondary", node: current }),
    },
    {
      label: "Remove secondary listing",
      disabled: !tree.length,
      run: () => organize({ action: "remove_secondary", node: current }),
    },
  ];
  const choose = (id: string, label: string, count?: number) => (
    <button
      type="button"
      title={label}
      aria-current={section === id ? "page" : undefined}
      onClick={() => select(id)}
    >
      <span>{label}</span>
      <small>{count}</small>
    </button>
  );
  return (
    <div
      ref={measure}
      className={s.workspace}
      data-tree={showTree ? undefined : "closed"}
      style={{ "--pane-width": `${treeWidth}px` } as CSSProperties}
    >
      <nav
        ref={treePane}
        className={s.tree}
        data-pane-in={toggledTree && "left"}
        aria-label="Knowledge sections"
      >
        <header>
          Sections
          {!data.archived && (
            <button
              type="button"
              aria-label="New section"
              title="New section"
              onClick={() => organize({ action: "new" })}
            >
              <PlusIcon />
            </button>
          )}
        </header>
        {choose("", "All knowledge")}
        {tree.map(({ node, path, hasChildren }) =>
          path.some((p) => folded.has(p.id)) ? null : (
            <div
              key={node.id}
              className={s.branch}
              data-picked={section === node.id || undefined}
              data-glide-to={section === node.id || undefined}
              style={{ paddingInlineStart: 12 * path.length }}
            >
              {hasChildren ? (
                <button
                  className={s.disclose}
                  type="button"
                  aria-label={`Subsections of ${node.name}`}
                  aria-expanded={!folded.has(node.id)}
                  onClick={() => {
                    const next = new Set(folded);
                    if (!next.delete(node.id)) next.add(node.id);
                    fold(next);
                  }}
                >
                  <ChevronIcon />
                </button>
              ) : (
                <span className={s.spacer} />
              )}
              {choose(node.id, node.name, node.count)}
            </div>
          ),
        )}
        {choose("unfiled", "Unfiled", data.unfiled)}
        <ListGlide />
      </nav>
      <PaneSplitter
        pane={treePane}
        width={treeWidth}
        min={TREE.min}
        max={treeMax}
        onChange={resizeTree}
        onReset={resetTree}
        label="Resize the sections"
        className={s.splitter}
      />
      <div className={s.body}>
        <header className={s.toolbar}>
          <span className={s.treeToggle}>
            <PaneToggle name="Sections list" side="left" open={showTree} toggle={revealTree} />
          </span>
          {view !== "Overview" && (
            <>
              <Back title={title} focus={arrived} back={() => show("Overview")} />
              <strong className={s.view}>{NAMES[view]}</strong>
            </>
          )}
          <select
            className={s.compact}
            hidden={view !== "Overview"}
            aria-label="Knowledge section"
            value={section}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">All knowledge</option>
            {tree.map(({ node, path }) => (
              <option key={node.id} value={node.id}>
                {[...path, node].map((t) => t.name).join(" / ")}
              </option>
            ))}
            <option value="unfiled">Unfiled</option>
          </select>
          <div className={s.path}>
            {(view === "Overview" ? active?.path : undefined)?.map((t) => (
              <button type="button" key={t.id} title={t.name} onClick={() => select(t.id)}>
                {t.name} /{" "}
              </button>
            ))}
          </div>
          {undo && (
            <button
              type="button"
              className={s.link}
              onClick={() =>
                void apply({ action: "undo", undoId: undo }).catch((e) => {
                  warn(errorSentence(e));
                  setUndo(null);
                })
              }
            >
              Undo
            </button>
          )}
          {!data.archived && (
            <button
              type="button"
              className={s.add}
              onClick={() =>
                dispatch({ type: "newMemory", projectId: project, sectionId: current?.id })
              }
              aria-label="New memory"
              title="New memory"
            >
              <PlusIcon />
              <span>New memory</span>
            </button>
          )}
          <ActionMenu
            name="More"
            entries={data.archived ? reading : [...reading, ...organizing]}
            className={controls.icon}
          />
        </header>
        {filed && !stale && (!!data.linkSuggestions.total || view === "Connections") && (
          <div className={s.filed}>
            <span>{data.linkSuggestions.total} suggested links for the memories you filed</span>
            {view !== "Connections" && (
              <button className={s.link} type="button" onClick={() => show("Connections")}>
                Review links →
              </button>
            )}
            <button
              type="button"
              className={s.link}
              onClick={() => {
                rememberFiling(undefined);
                setOffset(0);
              }}
            >
              {view === "Connections" ? "Show all" : "Dismiss"}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className={controls.error}>
            {error}
          </p>
        )}
        {waiting ? (
          <p role="status" className={s.article}>
            Loading knowledge…
          </p>
        ) : view === "Records" ? (
          <MemoryBrowser
            project={project ?? ABOUT_ME}
            section={section || "all"}
            ids={section ? data.membership?.map((m) => m.id) : undefined}
          />
        ) : view === "Overview" ? (
          <SectionPage
            key={JSON.stringify([section, subject, statementOffset])}
            data={data}
            busy={stale}
            title={title}
            arrived={arrived}
            focus={(name) => {
              openSubject(name);
              arrive(true);
            }}
            statementOffset={statementOffset}
            statements={(next) => {
              statements(next);
              arrive(true);
            }}
            briefOffset={briefOffset}
            briefs={briefs}
            earlier={timelineLimit ? undefined : () => reach(200)}
            select={select}
            go={go}
            organize={() =>
              organize(current ? { action: "move", node: current } : { action: "new" })
            }
            show={show}
          />
        ) : (
          <Understanding
            key={JSON.stringify([section, view, offset])}
            data={data}
            view={view}
            select={select}
            go={go}
            propose={(offer) => organize({ action: "new", offer })}
            offset={offset}
            page={(d) => setOffset(Math.max(0, offset + d * pageSize))}
          />
        )}
      </div>
      {edit && (
        <Organize
          edit={edit}
          data={data}
          rows={rows}
          close={() => organize(null)}
          apply={apply}
          refresh={async () => {
            const [latest] = await Promise.all([
              refetch({ throwOnError: true }),
              client.invalidateQueries({ queryKey: ["memories"] }, { throwOnError: true }),
            ]);
            if (!latest.data) throw new Error("Couldn’t load the latest sections.");
            return latest.data;
          }}
        />
      )}
    </div>
  );
}
