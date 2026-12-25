import type { LinkView, Memory, SearchHit } from "@kepler/backend/protocol";
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon, MemoryKindIcon, PlusIcon } from "../components/icons";
import { ProjectIcon } from "../components/ProjectIcon";
import { SideHandle } from "../components/ResizeHandle";
import { ListGlide, SelectionGlide } from "../components/SelectionGlide";
import { useElementWidth, useStoredSize } from "../components/sizes";
import {
  isChangedElsewhere,
  useLinkMemories,
  useSaveMemory,
  useUpdateMemory,
} from "../data/mutations";
import { ariaShortcut, modifier } from "../data/platform";
import { useProjects } from "../data/queries";
import { clearDraft, type Draft, loadDraft, saveDraft } from "../panel/drafts";
import { CHOOSABLE_KINDS, KIND, quoted } from "../panel/labels";
import { MemoryPicker } from "../panel/MemoryPicker";
import { type AppState, focusedProjectId, NEW_PROJECT, useAppState } from "../state/app-state";
import { ABOUT_ME } from "./BulkBar";
import { Markdown } from "./docs/Markdown";
import styles from "./NewMemoryPage.module.css";

import { outline, useKnowledge } from "./project/knowledge/api";
import { SheetFrame } from "./SheetFrame";

type Kind = (typeof CHOOSABLE_KINDS)[number];

/** What each kind is for, in a line: the tiles say it so nobody has to guess. */
const KIND_HELP: Record<Kind, string> = {
  fact: "Something true about you or the work.",
  preference: "How you like things done.",
  decision: "A choice made, and why.",
  event: "Something that happened, and when.",
  note: "Anything else worth keeping.",
};

const LINK_KINDS: { value: LinkView["kind"]; label: string }[] = [
  { value: "related", label: "Related" },
  { value: "supersedes", label: "Replaces" },
  { value: "derived_from", label: "Derived from" },
  { value: "depends_on", label: "Depends on" },
  { value: "supports", label: "Supported by" },
];
const LINK_LABEL = Object.fromEntries(LINK_KINDS.map((k) => [k.value, k.label])) as Record<
  LinkView["kind"],
  string
>;

/** A link chosen before the memory exists: made right after it is saved. */
interface PendingLink {
  id: string;
  title: string;
  kind: LinkView["kind"];
}

type NewDraft = Draft & { sectionId?: string; links?: PendingLink[] };

const TITLE_MAX = 200;
const BODY_MAX = 20_000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Where a new memory goes unless chosen: the project whose page (or whose sessions) it was started
 * from, About me for the personal page, else the focused planet. A project that is not in the
 * list yet (it is still loading) is trusted; one that is there but gone from it (archived) is not.
 */
export function defaultProject(
  state: Pick<AppState, "sheet" | "sheetTarget" | "sessionParent" | "focus">,
  projects: readonly { id: string }[] | undefined,
): string | null {
  const from =
    state.sheet === "projects"
      ? state.sheetTarget
      : state.sheet === "sessions"
        ? state.sessionParent
        : undefined;
  if (from === ABOUT_ME) return null;
  if (from && from !== NEW_PROJECT && (!projects || projects.some((p) => p.id === from))) {
    return from;
  }
  return focusedProjectId(state);
}

/**
 * A new memory, on its own wide page (2026-12-11, replacing the reading panel's small form). The
 * writing takes the left; what it is, where it goes, whether it is pinned and what it links to sit
 * on the right as visible choices. Nothing exists until Save (or Ctrl+Enter); every keystroke is
 * kept as a draft meanwhile, and Esc asks before throwing written text away (app-state).
 */
export function NewMemoryPage() {
  const [state, dispatch] = useAppState();
  const [page, measure] = useState<HTMLDivElement | null>(null);
  const aside = useRef<HTMLElement>(null);
  const sideMax = Math.max(260, Math.min(560, (useElementWidth(page) ?? 1200) - 400));
  const [side, resizeSide, resetSide] = useStoredSize("memory.choices", {
    min: 260,
    max: sideMax,
  });
  const projects = useProjects();
  const save = useSaveMemory();
  const update = useUpdateMemory();
  const link = useLinkMemories();
  const [draft, setDraft] = useState<NewDraft>(
    () =>
      (loadDraft("new") as NewDraft | undefined) ?? {
        title: "",
        body: "",
        kind: "note",
        project:
          state.newProjectId !== undefined
            ? state.newProjectId
            : defaultProject(state, projects.data),
        sectionId: state.newSectionId,
        pinned: false,
        links: [],
      },
  );
  const knowledge = useKnowledge(draft.project ?? null);
  const sections = outline(knowledge.data?.sections ?? []);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [picking, setPicking] = useState(false);
  const [linkKind, setLinkKind] = useState<LinkView["kind"]>("related");
  const [duplicate, setDuplicate] = useState<Memory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const busy = save.isPending || update.isPending || link.isPending;

  useEffect(() => titleRef.current?.focus(), []);

  const blank = draft.title.trim() === "" && draft.body.trim() === "";
  useEffect(() => {
    dispatch({ type: "setDraftDirty", dirty: !blank });
  }, [blank, dispatch]);

  const change = (patch: Partial<NewDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setError(null);
    setDuplicate(null);
    const empty =
      next.title.trim() === "" && next.body.trim() === "" && (next.links ?? []).length === 0;
    if (empty) clearDraft("new");
    else saveDraft("new", next);
  };

  const links = draft.links ?? [];
  const ready = draft.title.trim() !== "" && draft.body.trim() !== "";

  /**
   * Makes the chosen links from the saved memory, then opens it in the reading panel. A link that
   * fails (its memory was deleted meanwhile) doesn't hold the memory back: the panel's Links list
   * shows what was made, and a missing one can be added there.
   */
  const finish = async (memoryId: string) => {
    await Promise.allSettled(
      links.map((l) => link.mutateAsync({ from: memoryId, to: l.id, kind: l.kind })),
    );
    clearDraft("new");
    dispatch({ type: "setDraftDirty", dirty: false });
    dispatch({ type: "selectMemory", id: memoryId });
  };

  const saveNew = async (force: boolean) => {
    if (!ready || busy) return;
    try {
      const result = await save.mutateAsync({
        title: draft.title.trim(),
        body: draft.body.trim(),
        kind: draft.kind ?? "note",
        project: draft.project ?? undefined,
        ...(draft.sectionId ? { section_id: draft.sectionId } : {}),
        pinned: draft.pinned ?? false,
        ...(force ? { force: true } : {}),
      });
      if (result.status === "duplicate") {
        setDuplicate(result.existing);
        return;
      }
      await finish(result.memory.id);
    } catch (err) {
      setError(`Couldn't save. ${message(err)}`);
    }
  };

  const updateExisting = async (existing: Memory) => {
    try {
      await update.mutateAsync({
        id: existing.id,
        title: draft.title.trim(),
        body: draft.body.trim(),
        expected_updated_at: existing.updatedAt,
      });
      await finish(existing.id);
    } catch (err) {
      setError(
        isChangedElsewhere(err)
          ? `${quoted(existing.title)} changed meanwhile. Open it to see what it says now.`
          : `Couldn't update it. ${message(err)}`,
      );
    }
  };

  // Ctrl+Enter saves from anywhere on the page; the picker keeps Enter for its own results.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !picking) {
      event.preventDefault();
      if (duplicate === null) void saveNew(false);
    }
  };

  const addLink = (hit: SearchHit) => {
    if (!links.some((l) => l.id === hit.id)) {
      change({ links: [...links, { id: hit.id, title: hit.title, kind: linkKind }] });
    }
    setPicking(false);
  };

  return (
    <SheetFrame title="New memory" wide>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter is a shortcut over the page's own Save button */}
      <div
        ref={measure}
        className={styles.page}
        data-arrive="dialog"
        style={side ? ({ "--side-width": `${side}px` } as CSSProperties) : undefined}
        onKeyDown={onKeyDown}
      >
        <div className={styles.writing}>
          <label htmlFor={titleId} className={styles.srOnly}>
            Title
          </label>
          <input
            ref={titleRef}
            id={titleId}
            className={styles.title}
            type="text"
            placeholder="Title"
            maxLength={TITLE_MAX}
            value={draft.title}
            onChange={(e) => change({ title: e.target.value })}
          />

          <div className={styles.bodyHead}>
            <fieldset className={styles.modes}>
              <legend className={styles.srOnly}>Text view</legend>
              <SelectionGlide />
              <button
                type="button"
                className={styles.mode}
                aria-pressed={mode === "write"}
                onClick={() => setMode("write")}
              >
                Write
              </button>
              <button
                type="button"
                className={styles.mode}
                aria-pressed={mode === "preview"}
                onClick={() => setMode("preview")}
              >
                Preview
              </button>
            </fieldset>
            <span className={styles.hint}>Markdown works: **bold**, lists, `code`.</span>
          </div>

          {mode === "write" ? (
            <>
              <label htmlFor={bodyId} className={styles.srOnly}>
                Text
              </label>
              <textarea
                id={bodyId}
                className={styles.body}
                placeholder="What should Claude remember?"
                maxLength={BODY_MAX}
                value={draft.body}
                onChange={(e) => change({ body: e.target.value })}
              />
            </>
          ) : (
            <div className={styles.preview}>
              {draft.body.trim() === "" ? (
                <p className={styles.previewEmpty}>Nothing written yet.</p>
              ) : (
                <Markdown content={draft.body} resolve={() => null} onOpen={() => {}} />
              )}
            </div>
          )}
        </div>

        <SideHandle
          pane={aside}
          min={260}
          max={sideMax}
          onChange={resizeSide}
          onReset={resetSide}
          label="Resize the choices"
        />
        <aside ref={aside} className={styles.side} aria-label="About this memory">
          <fieldset className={styles.group}>
            <legend className={styles.groupTitle}>Kind</legend>
            <div className={styles.kinds}>
              {CHOOSABLE_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={styles.kind}
                  aria-pressed={(draft.kind ?? "note") === k}
                  onClick={() => change({ kind: k })}
                >
                  <span className={styles.kindName}>
                    <MemoryKindIcon kind={k} /> {KIND[k]}
                  </span>
                  <span className={styles.kindHelp}>{KIND_HELP[k]}</span>
                </button>
              ))}
              <ListGlide />
            </div>
          </fieldset>

          <fieldset className={styles.group}>
            <legend className={styles.groupTitle}>Project</legend>
            <div className={styles.projects}>
              <ProjectChip
                name="About me"
                project={null}
                on={(draft.project ?? null) === null}
                onPick={() => change({ project: null, sectionId: undefined })}
              />
              {projects.data
                ?.filter((p) => !p.archived)
                .map((p) => (
                  <ProjectChip
                    key={p.id}
                    name={p.name}
                    project={p}
                    on={draft.project === p.id}
                    onPick={() => change({ project: p.id, sectionId: undefined })}
                  />
                ))}
            </div>
          </fieldset>

          {(sections.length > 0 || draft.sectionId) && (
            <label className={styles.group}>
              <span className={styles.groupTitle}>Knowledge section</span>
              <select
                className={controls.field}
                value={draft.sectionId ?? ""}
                onChange={(e) => change({ sectionId: e.target.value || undefined })}
              >
                <option value="">Automatic placement</option>
                {draft.sectionId && !sections.some((t) => t.node.id === draft.sectionId) && (
                  <option value={draft.sectionId} disabled>
                    {knowledge.isPending ? "Loading section…" : "Section unavailable"}
                  </option>
                )}
                {sections.map(({ node, path }) => (
                  <option key={node.id} value={node.id}>
                    {[...path, node].map((t) => t.name).join(" / ")}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className={styles.group}>
            <label className={styles.pin}>
              <input
                type="checkbox"
                className={styles.tick}
                checked={draft.pinned ?? false}
                onChange={(e) => change({ pinned: e.target.checked })}
              />
              <span>
                <span className={styles.pinName}>Pinned</span>
                <span className={styles.kindHelp}>Always in the briefing.</span>
              </span>
            </label>
          </div>

          <section className={styles.group} aria-labelledby="new-links-h">
            <h3 id="new-links-h" className={styles.groupTitle}>
              Linked memories
            </h3>
            {links.length > 0 && (
              <ul className={styles.links}>
                {links.map((l) => (
                  <li key={l.id} className={styles.link}>
                    <span className={styles.linkKind}>{LINK_LABEL[l.kind]}</span>
                    <span className={styles.linkTitle}>{l.title}</span>
                    <button
                      type="button"
                      className={styles.unlink}
                      aria-label={`Remove the link to ${quoted(l.title)}`}
                      onClick={() => change({ links: links.filter((x) => x.id !== l.id) })}
                    >
                      <ClearIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {picking ? (
              <MemoryPicker
                label="Find a memory to link"
                excludeId=""
                onCancel={() => setPicking(false)}
                onPick={addLink}
              >
                <label className={styles.linkKindPicker}>
                  <span>Link kind</span>
                  <select
                    className={controls.select}
                    aria-label="Link kind"
                    value={linkKind}
                    onChange={(e) => setLinkKind(e.target.value as LinkView["kind"])}
                  >
                    {LINK_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </label>
              </MemoryPicker>
            ) : (
              <button type="button" className={styles.addLink} onClick={() => setPicking(true)}>
                <PlusIcon />
                Add a link
              </button>
            )}
          </section>
        </aside>

        <footer className={styles.foot}>
          {duplicate ? (
            <div className={styles.notice} role="alert">
              <p>
                {quoted(duplicate.title)} already says much the same. Update it with this text, or
                keep both.
              </p>
              <div className={styles.footActions}>
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={busy}
                  onClick={() => void updateExisting(duplicate)}
                >
                  Update it instead
                </button>
                <button
                  type="button"
                  className={controls.primary}
                  disabled={busy}
                  onClick={() => void saveNew(true)}
                >
                  Save as new
                </button>
              </div>
            </div>
          ) : (
            <>
              <p className={styles.footNote}>
                {error ? (
                  <span className={controls.error} role="alert">
                    {error}
                  </span>
                ) : ready ? (
                  "Kept as a draft until you save."
                ) : (
                  "A title and some text, then save."
                )}
              </p>
              <div className={styles.footActions}>
                <button
                  type="button"
                  className={controls.button}
                  disabled={busy}
                  onClick={() => dispatch({ type: "selectMemory", id: null })}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={controls.primary}
                  disabled={busy || !ready}
                  aria-keyshortcuts={ariaShortcut("Enter")}
                  onClick={() => void saveNew(false)}
                >
                  Save
                  <span className={styles.keys} aria-hidden="true">
                    {modifier} Enter
                  </span>
                </button>
              </div>
            </>
          )}
        </footer>
      </div>
    </SheetFrame>
  );
}

function ProjectChip({
  name,
  project,
  on,
  onPick,
}: {
  name: string;
  project: Parameters<typeof ProjectIcon>[0]["project"];
  on: boolean;
  onPick(): void;
}) {
  return (
    <button type="button" className={styles.project} aria-pressed={on} onClick={onPick}>
      <ProjectIcon project={project} />
      {name}
    </button>
  );
}
