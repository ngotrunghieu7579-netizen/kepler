import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Collapse } from "../../components/Collapse";
import {
  BackIcon,
  ChevronIcon,
  CopyTitleIcon,
  ExpandIcon,
  PaneIcon,
  SearchIcon,
} from "../../components/icons";
import { ResizeHandle } from "../../components/ResizeHandle";
import { ListGlide } from "../../components/SelectionGlide";
import { useElementWidth, useStoredSize } from "../../components/sizes";
import { useContentChange } from "../../components/useContentChange";
import { useToggled } from "../../components/useTravel";
import { currentPlatform } from "../../data/platform";
import { useBackStep } from "../../shell/back-steps";
import { useMenuPresence } from "../../shell/useMenuPresence";
import { sessionInset } from "../sessions/families";
import s from "./Workspace.module.css";

// Keep navigation in this window only. Never persist searches, document text or drafts.
const windows = new WeakMap<QueryClient, Map<string, unknown>>();
export function useProjectValue<T>(
  project: string | null,
  key: string,
  fallback: T,
  requested?: T,
) {
  const client = useQueryClient();
  const id = JSON.stringify([project, key]);
  const [value, set] = useState<T>(
    () =>
      requested ?? (windows.get(client)?.has(id) ? (windows.get(client)?.get(id) as T) : fallback),
  );
  useLayoutEffect(() => {
    let cache = windows.get(client);
    if (!cache) {
      cache = new Map();
      windows.set(client, cache);
    }
    cache.set(id, value);
  }, [client, id, value]);
  return [value, set] as const;
}

export function useProjectJump(project: string | null) {
  const client = useQueryClient();
  return (tab: string, id: string) => {
    const cache = windows.get(client);
    if (!cache) return;
    if (tab === "knowledge") {
      cache.set(JSON.stringify([project, "knowledge.section"]), id);
      cache.set(JSON.stringify([project, "knowledge.view"]), "Overview");
      return;
    }
    for (const name of [
      "query",
      "kind",
      "agent",
      "author",
      "topic",
      "archive",
      "status",
      "preview",
      "offset",
      "collapsed",
      "scroll",
    ]) {
      cache.delete(JSON.stringify([project, `${tab}.${name}`]));
    }
    cache.set(JSON.stringify([project, `${tab}.selected`]), id);
  };
}

// Mount view actions next to the tabs without moving search or list state out of its page.
export const ToolSlot = createContext<HTMLDivElement | null>(null);
export type Entry = {
  depth?: number;
  leading?: ReactNode;
  id: string;
  group: string;
  title: string;
  icon: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  open?: () => void;
  action?: string;
  detail: ReactNode;
  extra?: ReactNode;
};
export function Search({
  name,
  value,
  change,
}: {
  name: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <label className={s.search}>
      <SearchIcon />
      <input
        type="search"
        aria-label={name}
        placeholder={name}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}

function Back({ run }: { run: () => void }) {
  useBackStep(run);
  return null;
}

export function ProjectBrowser({
  project,
  name,
  entries,
  tools,
  actions,
  empty,
  explorer,
  footer,
  selected,
  onSelect,
}: {
  project: string | null;
  name: string;
  entries: Entry[];
  tools: ReactNode;
  actions?: ReactNode;
  empty: ReactNode;
  explorer?: ReactNode;
  footer?: ReactNode;
  selected?: string;
  onSelect?: (id: string) => void;
}) {
  // Handoffs also changes selection on save, so its parent owns that key.
  const [stored, setStored] = useProjectValue(
    project,
    selected === undefined ? `${name}.selected` : `${name}.cursor`,
    "",
  );
  const [collapsed, setCollapsed] = useProjectValue<string[]>(project, `${name}.collapsed`, []);
  const [top] = useProjectValue(project, `${name}.scroll`, { value: 0 });

  const populated = entries.length > 0;
  const [container, attach] = useState<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [copyFailed, failCopy] = useState(false);
  const [full, expand] = useState(false);
  const [menu, showMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(container) ?? 920;
  const [preview, setPreview] = useProjectValue(project, `${name}.preview`, true);
  const narrow = width < 650 || !preview;
  const max = Math.max(254, Math.min(540, width - 365));
  const [size, resize, reset] = useStoredSize(`project.${name}`, { min: 254, max });
  const listWidth = size ?? Math.round(Math.min(max, Math.max(278, width * 0.33)));
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.group) ?? [];
    group.push(entry);
    groups.set(entry.group, group);
  }
  const chosen = entries.find((row) => row.id === (selected ?? stored)) ?? entries[0];
  // Match the visible group order even when the source returns interleaved groups.
  const ordered = Array.from(groups.values()).flat();
  const index = chosen ? ordered.indexOf(chosen) : -1;
  function step(offset: number) {
    const next = ordered[index + offset];
    if (!next) return;
    if (collapsed.includes(next.group)) setCollapsed(collapsed.filter((g) => g !== next.group));
    choose(next);
    requestAnimationFrame(() =>
      list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" }),
    );
  }
  const shownMenu = useMenuPresence(menu);
  const context = entries.find((row) => row.id === shownMenu?.id);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (full) backButton.current?.focus({ preventScroll: true });
  }, [full]);
  function choose(row: Entry, focus = false) {
    setStored(row.id);
    onSelect?.(row.id);
    if (narrow || focus) expand(true);
  }
  function back() {
    expand(false);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
    );
  }
  useLayoutEffect(() => {
    const node = list.current;
    if (node && populated) {
      node.scrollTop = top.value;
      const active = node.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      if (active && top.value === 0 && active.offsetTop > node.clientHeight)
        active.scrollIntoView?.({ block: "nearest" });
    }
    // Restore only when this tab mounts or its first rows arrive.
  }, [populated, top]);
  useLayoutEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) showMenu(null);
    };
    const onMenuKey = (e: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
        const actions = Array.from(menuRef.current?.querySelectorAll("button") ?? []);
        const at =
          document.activeElement instanceof HTMLButtonElement
            ? actions.indexOf(document.activeElement)
            : -1;
        const index =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? actions.length - 1
              : (at + actions.length + (e.key === "ArrowUp" ? -1 : 1)) % actions.length;
        e.preventDefault();
        e.stopPropagation();
        actions[index]?.focus();
      }
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        showMenu(null);
        list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close, true);
    document.addEventListener("keydown", onMenuKey, true);
    menuRef.current?.querySelector("button")?.focus();
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close, true);
      document.removeEventListener("keydown", onMenuKey, true);
    };
  }, [menu]);
  const reading = full && !!chosen;
  const detail = useRef<HTMLDivElement>(null);
  const toggledDetail = useToggled(!!chosen && (!narrow || reading));
  useContentChange(detail, chosen && `${reading}/${chosen.id}`);
  const slot = useContext(ToolSlot);
  const switches = (
    <div className={s.switches}>
      {actions}
      {width >= 650 && !reading && populated && (
        <button
          type="button"
          aria-label="Preview pane"
          title={preview ? "Hide preview pane" : "Show preview pane"}
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          <PaneIcon />
        </button>
      )}
    </div>
  );
  return (
    <div
      className={s.browser}
      data-full={reading || undefined}
      data-list-only={(!preview && !reading) || undefined}
    >
      {slot && createPortal(switches, slot)}
      {!slot && (
        <div className={s.globalBar}>
          <div className={s.filters}>{tools}</div>
          {switches}
        </div>
      )}
      <div className={s.body}>
        {!reading && explorer}
        <div className={s.split} ref={attach}>
          <div
            className={s.listPane}
            hidden={reading}
            style={{
              width: narrow || !entries.length ? "100%" : listWidth,
            }}
          >
            {slot && <div className={s.filters}>{tools}</div>}
            <div
              ref={list}
              className={s.list}
              onScroll={(e) => {
                top.value = e.currentTarget.scrollTop;
              }}
            >
              {!entries.length && (
                <div className={s.empty}>
                  <SearchIcon />
                  {empty}
                </div>
              )}
              {Array.from(groups, ([group, items]) => {
                const shut = collapsed.includes(group);
                return (
                  <section key={group}>
                    <div className={s.group}>
                      <h3>
                        <button
                          type="button"
                          aria-expanded={!shut}
                          onClick={() =>
                            setCollapsed(
                              shut ? collapsed.filter((g) => g !== group) : [...collapsed, group],
                            )
                          }
                        >
                          <ChevronIcon />
                          {group}
                          <small>{items.filter((item) => !item.depth).length}</small>
                        </button>
                      </h3>
                    </div>
                    <Collapse open={!shut} still={items.length > 40}>
                      {items.map((row) => (
                        <div
                          key={row.id}
                          className={s.line}
                          data-session={row.leading ? "" : undefined}
                          data-child={row.depth || undefined}
                          data-glide-to={row.leading && chosen?.id === row.id ? "" : undefined}
                          style={
                            row.leading ? { paddingLeft: sessionInset(row.depth ?? 0) } : undefined
                          }
                        >
                          {row.leading}
                          <button
                            type="button"
                            className={s.row}
                            aria-pressed={chosen?.id === row.id}
                            title={row.title}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setStored(row.id);
                              onSelect?.(row.id);
                              showMenu({
                                id: row.id,
                                x: Math.max(4, Math.min(e.clientX, window.innerWidth - 202)),
                                y: Math.max(4, Math.min(e.clientY, window.innerHeight - 100)),
                              });
                            }}
                            onClick={() => choose(row)}
                            onDoubleClick={() => choose(row, true)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                choose(row, true);
                                return;
                              }
                              if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
                              e.preventDefault();
                              const buttons = Array.from(
                                list.current?.querySelectorAll<HTMLButtonElement>(
                                  "button[aria-pressed]",
                                ) ?? [],
                              );
                              const index = buttons.indexOf(e.currentTarget);
                              const button =
                                buttons[
                                  e.key === "Home"
                                    ? 0
                                    : e.key === "End"
                                      ? buttons.length - 1
                                      : index + (e.key === "ArrowUp" ? -1 : 1)
                                ];
                              if (button) {
                                button.focus();
                                if (!narrow) button.click();
                              }
                            }}
                          >
                            <span className={s.symbol}>{row.icon}</span>
                            <span className={s.words}>
                              <strong>{row.title}</strong>
                              {row.subtitle && <span>{row.subtitle}</span>}
                            </span>
                            {row.meta != null && <small>{row.meta}</small>}
                          </button>
                          {row.extra}
                        </div>
                      ))}
                    </Collapse>
                  </section>
                );
              })}
              {footer}
              <ListGlide />
            </div>
            {!narrow && !!entries.length && (
              <ResizeHandle
                edge="right"
                label={`Resize ${name} list`}
                onReset={reset}
                x={{
                  value: listWidth,
                  min: 254,
                  max: () => max,
                  grow: 1,
                  measure: () => list.current?.offsetWidth ?? 300,
                  onChange: resize,
                }}
              />
            )}
          </div>
          {chosen && (!narrow || reading) && (
            <div ref={detail} className={s.detail} data-pane-in={toggledDetail}>
              {reading && <Back run={back} />}

              <div className={s.detailTools}>
                <button
                  type="button"
                  onClick={() => (reading ? back() : expand(true))}
                  ref={backButton}
                  aria-label={reading ? "Back to list" : "Expand"}
                  title={reading ? "Back to list" : "Expand selection"}
                >
                  {reading ? (
                    <>
                      <BackIcon />
                      Back to list
                    </>
                  ) : (
                    <ExpandIcon />
                  )}
                </button>
                <span className={s.detailTitle}>{chosen.group}</span>
                {ordered.length > 1 && (
                  <div className={s.pager}>
                    <span>
                      {index + 1} / {ordered.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Previous item"
                      title="Previous item"
                      disabled={index <= 0}
                      onClick={() => step(-1)}
                    >
                      <ChevronIcon />
                    </button>
                    <button
                      type="button"
                      aria-label="Next item"
                      title="Next item"
                      disabled={index >= ordered.length - 1}
                      onClick={() => step(1)}
                    >
                      <ChevronIcon />
                    </button>
                  </div>
                )}
                {chosen.open && (
                  <button type="button" onClick={chosen.open}>
                    {chosen.action}
                    <ChevronIcon />
                  </button>
                )}
              </div>
              <Fragment key={chosen.id}>{chosen.detail}</Fragment>
            </div>
          )}
          {shownMenu &&
            context &&
            createPortal(
              <div
                key={
                  currentPlatform() === "darwin"
                    ? `${shownMenu.id}:${shownMenu.x}:${shownMenu.y}`
                    : undefined
                }
                data-arrive="menu"
                className={s.menu}
                ref={menuRef}
                inert={!menu || undefined}
                data-leaving={!menu || undefined}
                style={{ left: shownMenu.x, top: shownMenu.y }}
              >
                <button
                  type="button"
                  onClick={() => {
                    showMenu(null);
                    choose(context, true);
                  }}
                >
                  <ExpandIcon /> Expand selection
                </button>
                {context.open && (
                  <button
                    type="button"
                    onClick={() => {
                      showMenu(null);
                      context.open?.();
                    }}
                  >
                    <ChevronIcon />
                    {context.action}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    showMenu(null);
                    void navigator.clipboard.writeText(context.title).catch(() => failCopy(true));
                  }}
                >
                  <CopyTitleIcon /> Copy title
                </button>
              </div>,
              document.body,
            )}
          {copyFailed && (
            <button
              type="button"
              className={s.notice}
              data-glass="notice"
              onClick={() => failCopy(false)}
            >
              Couldn’t copy the title. Dismiss
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
