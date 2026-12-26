import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PANEL_RADIUS, type PanelName } from "../../../shared/panels";
import { currentPlatform } from "../data/platform";
import s from "./GlassPanel.module.css";
import { watchSize } from "./realm";

/** Parts of the page float in windows of their own: on a Mac, with a preload that can place them. */
export const nativePanels = () =>
  currentPlatform() === "darwin" && window.kepler?.placePanel !== undefined;

const watchers = new Set<(view: Window) => () => void>();
const views = new Set<Window>();
/** Runs for each panel window there is and will be (keyboard shortcuts, zoom). Returns a stop. */
export function watchPanels(watch: (view: Window) => () => void): () => void {
  const stops = new Map<Window, () => void>();
  const add = (view: Window) => {
    const stop = watch(view);
    stops.set(view, stop);
    return () => {
      stop();
      stops.delete(view);
    };
  };
  for (const view of views) add(view);
  watchers.add(add);
  return () => {
    watchers.delete(add);
    for (const stop of stops.values()) stop();
  };
}

/** The document that has the keyboard: a panel's, or the main window's. */
export const focusedPage = (): Document =>
  [...views].find((view) => view.document.hasFocus())?.document ?? document;

interface Host {
  view: Window;
  root: HTMLElement;
}

/** Opens the panel's empty window and gives it the page's styles, theme and contrast. */
async function openHost(name: PanelName): Promise<Host | null> {
  const view = window.open("about:blank", name);
  if (!view) return null;
  const doc = view.document;
  const html = doc.documentElement;
  const dress = () => {
    for (const { name: key, value } of document.documentElement.attributes)
      html.setAttribute(key, value);
    html.dataset.panel = name;
    html.style.setProperty("--panel-radius", `${PANEL_RADIUS[name]}px`);
  };
  dress();
  const attributes = new MutationObserver(dress);
  attributes.observe(document.documentElement, { attributes: true });

  // The same sheets, by the same address; in development Vite writes them into the page and adds more.
  const loading: Promise<unknown>[] = [];
  const copies = new Map<Node, HTMLElement>();
  const copy = (node: Node) => {
    if (!(node instanceof HTMLStyleElement || node instanceof HTMLLinkElement)) return;
    if (node instanceof HTMLLinkElement && node.rel !== "stylesheet") return;
    const twin = doc.importNode(node, true);
    if (node instanceof HTMLLinkElement) {
      twin.setAttribute("href", node.href);
      loading.push(
        new Promise((done) => {
          twin.addEventListener("load", done);
          twin.addEventListener("error", done);
        }),
      );
    }
    copies.get(node)?.remove();
    copies.set(node, twin);
    doc.head.append(twin);
  };
  document.head.childNodes.forEach(copy);
  const sheets = new MutationObserver((changes) => {
    for (const change of changes) {
      change.addedNodes.forEach(copy);
      const style = change.target.nodeType === 3 ? change.target.parentNode : change.target;
      if (style && copies.has(style)) copy(style);
    }
  });
  sheets.observe(document.head, { childList: true, subtree: true, characterData: true });
  view.addEventListener("pagehide", () => {
    attributes.disconnect();
    sheets.disconnect();
  });

  const root = doc.createElement("div");
  root.id = "panel";
  doc.body.append(root);
  await Promise.all(loading);
  return view.closed ? null : { view, root };
}

/**
 * Draws its children in a glass window of their own on a Mac, and in place everywhere else. State,
 * data and context are shared: only the document is another one (see realm.ts).
 *
 * Without `standalone` the window covers the space this element takes in the page: as wide as its
 * container (`fill`) or as its content, and as tall as its content. With it, the window is the
 * person's to move and size.
 */
export function GlassPanel({
  name,
  open,
  fill = false,
  focus = false,
  standalone = false,
  ready = false,
  onClose,
  onBlur,
  children,
}: {
  name: PanelName;
  open: boolean;
  fill?: boolean;
  focus?: boolean;
  standalone?: boolean;
  /** Makes the window before it is needed, so it opens at once. */
  ready?: boolean;
  /** The person closed the window itself. */
  onClose?(): void;
  /** Another window took the keyboard. */
  onBlur?(): void;
  children: ReactNode;
}) {
  const [native] = useState(nativePanels);
  const [host, setHost] = useState<Host | null>(null);
  const [failed, setFailed] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const live = useRef({ onClose, onBlur });
  live.current = { onClose, onBlur };

  // One window from the first time it is wanted for as long as this is mounted: hidden, not made
  // again, between uses. When the person closes it, another takes its place.
  const [used, setUsed] = useState(false);
  if (open && !used) setUsed(true);
  const wanted = native && !failed && (ready || used);
  const [closed, setClosed] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `closed` asks for a new window
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    let mine: Host | null = null;
    let stops: (() => void)[] = [];
    // After this pass: a mount that is undone at once (StrictMode, in development) asks for no window.
    // It would share this one, which goes by name, and take it away again.
    const timer = setTimeout(() => {
      void openHost(name).then((made) => {
        if (gone) return made?.view.close();
        if (!made) return setFailed(true);
        mine = made;
        const { view } = made;
        views.add(view);
        stops = [...watchers].map((watch) => watch(view));
        const blur = () => live.current.onBlur?.();
        if (name === "memento-search" && window.kepler.onPaletteBlur)
          stops.push(window.kepler.onPaletteBlur(blur));
        else view.addEventListener("blur", blur);
        view.addEventListener("pagehide", () => {
          if (gone) return;
          views.delete(view);
          for (const stop of stops) stop();
          mine = null;
          setHost(null);
          live.current.onClose?.();
          setClosed((n) => n + 1);
        });
        setHost(made);
      });
    });
    return () => {
      gone = true;
      clearTimeout(timer);
      for (const stop of stops) stop();
      if (mine) {
        views.delete(mine.view);
        mine.view.close();
      }
      setHost(null);
    };
  }, [wanted, name, closed]);

  useLayoutEffect(() => {
    if (!host) return;
    const send = (bounds?: { x: number; y: number; width: number; height: number }) =>
      window.kepler.placePanel?.({ name, open: true, focus: !sent && focus, bounds });
    let sent = false;
    if (!open) {
      window.kepler.placePanel?.({ name, open: false });
      return;
    }
    const spot = place.current;
    if (standalone || !spot) {
      send();
      return;
    }
    const slot = spot.parentElement ?? spot;
    let last = "";
    const measure = () => {
      const { root } = host;
      // All the room there is: a slot in a corner is only as wide as what is in it.
      if (!fill) spot.style.width = "100vw";
      const room = spot.clientWidth;
      root.style.width = fill ? `${spot.clientWidth}px` : "max-content";
      root.style.maxWidth = fill ? "" : `${room}px`;
      root.style.setProperty("--page-height", `${window.innerHeight}px`);
      const { width, height } = root.getBoundingClientRect();
      if (!height) return;
      if (!fill) spot.style.width = `${width}px`;
      spot.style.height = `${height}px`;
      const at = spot.getBoundingClientRect();
      const bounds = { x: at.left, y: at.top, width, height };
      const now = Object.values(bounds).map(Math.round).join();
      if (now === last) return;
      last = now;
      send(bounds);
      sent = true;
    };
    measure();
    const stops = [watchSize(slot, measure), watchSize(host.root, measure)];
    window.addEventListener("resize", measure);
    return () => {
      for (const stop of stops) stop();
      window.removeEventListener("resize", measure);
    };
  }, [host, open, name, fill, focus, standalone]);

  if (!native || failed) return children;
  return (
    <>
      {!standalone && <div ref={place} className={s.place} data-fill={fill || undefined} />}
      {host && createPortal(children, host.root)}
    </>
  );
}
