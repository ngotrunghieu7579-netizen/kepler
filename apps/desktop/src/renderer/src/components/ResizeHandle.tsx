import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";
import styles from "./ResizeHandle.module.css";
import { clampSize } from "./sizes";

/**
 * One axis a handle changes. `measure` gives the surface's size now (in px), so a drag starts
 * from what is on screen even when the size is still the CSS default. `grow` is +1 when moving
 * the pointer right or down makes the surface bigger, -1 when left or up does. `factor` is 2 for
 * a surface that stays centred, where one edge moving widens both sides.
 */
export interface ResizeAxis {
  /** Layout's next width. The DOM measurement still describes the previous render. */
  value?: number;
  measure: () => number;
  min: number;
  /** Read when a drag or key press starts: the room there is now. */
  max: () => number;
  onChange: (px: number) => void;
  grow: 1 | -1;
  factor?: 1 | 2;
}

type Edge = "left" | "right" | "top" | "bottom";

/** Arrow keys move an edge this far; with Shift, four times as far. */
const KEY_STEP = 16;

/**
 * An edge of a resizable pane. Drag it to resize; double click to go back to the default size.
 * It is also a focusable separator:
 * arrow keys resize, Home and End go to the smallest and largest. While a drag runs, the window
 * carries `data-resizing`, which keeps the cursor and stops transitions so the edge tracks the
 * pointer exactly (base.css).
 */
export function ResizeHandle({
  edge,
  x,
  y,
  onReset,
  label,
  className,
}: {
  edge: Edge;
  x?: ResizeAxis;
  y?: ResizeAxis;
  onReset: () => void;
  /** What it resizes, for screen readers: "Resize the reading panel". */
  label: string;
  className?: string;
}) {
  const drag = useRef<{
    pointerId: number;
    px: number;
    py: number;
    w: number;
    h: number;
    maxW: number;
    maxH: number;
  } | null>(null);
  const cursor = x ? "ew" : "ns";
  /** Ends a drag however it ends: pointer up or cancel, Esc, the window losing focus, unmounting. */
  const stopDrag = useRef(() => {});

  // A handle that goes away mid-drag (the panel closed under it) must not leave the window
  // resizing: no cursor stuck, no text selection off, no transitions off.
  useEffect(() => () => stopDrag.current(), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    const handle = e.currentTarget;
    // The window the handle is in: Settings has its own on a Mac.
    const page = handle.ownerDocument;
    const view = page.defaultView ?? window;
    const pointerId = e.pointerId;
    e.preventDefault();
    handle.setPointerCapture(pointerId);
    handle.dataset.dragging = "";
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stopDrag.current();
    };
    const stop = () => {
      drag.current = null;
      delete handle.dataset.dragging;
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      delete page.documentElement.dataset.resizing;
      view.removeEventListener("blur", stop);
      view.removeEventListener("keydown", onKey, true);
      stopDrag.current = () => {};
    };
    stopDrag.current = stop;
    view.addEventListener("blur", stop);
    view.addEventListener("keydown", onKey, true);
    drag.current = {
      pointerId,
      px: e.clientX,
      py: e.clientY,
      w: x?.measure() ?? 0,
      h: y?.measure() ?? 0,
      maxW: x?.max() ?? 0,
      maxH: y?.max() ?? 0,
    };
    page.documentElement.dataset.resizing = cursor;
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (x) {
      const w = d.w + (e.clientX - d.px) * x.grow * (x.factor ?? 1);
      x.onChange(clampSize(w, x.min, d.maxW));
    }
    if (y) {
      const h = d.h + (e.clientY - d.py) * y.grow * (y.factor ?? 1);
      y.onChange(clampSize(h, y.min, d.maxH));
    }
  };

  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === e.pointerId) stopDrag.current();
  };

  const axis = x ?? y;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!axis) return;
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    // Arrow keys move the edge in the direction pressed, as a drag would.
    const toward: Record<string, number> = x
      ? { ArrowLeft: -1, ArrowRight: 1 }
      : { ArrowUp: -1, ArrowDown: 1 };
    let next: number | null = null;
    if (e.key in toward) {
      next = axis.measure() + (toward[e.key] ?? 0) * step * axis.grow * (axis.factor ?? 1);
    } else if (e.key === "Home") next = axis.min;
    else if (e.key === "End") next = axis.max();
    else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onReset();
      return;
    }
    if (next === null) return;
    // The edge's keys are its own: Home here is the smallest size, not the space's Home.
    e.preventDefault();
    e.stopPropagation();
    axis.onChange(clampSize(next, axis.min, axis.max()));
  };

  const classes = [styles.handle, className].filter(Boolean).join(" ");
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is the ARIA pattern for a splitter; <hr> can't take focus
    <div
      className={classes}
      data-edge={edge}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={x ? "vertical" : "horizontal"}
      aria-valuemin={axis?.min}
      aria-valuemax={axis?.max()}
      aria-valuenow={axis ? Math.round(axis.value ?? axis.measure()) : undefined}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * A pane's width as the grid column it fills: its box plus its horizontal margins (a pane that
 * is inset inside its column, like the Settings index, still resizes by the column's width).
 */
function columnWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  const margins =
    (Number.parseFloat(style.marginLeft) || 0) + (Number.parseFloat(style.marginRight) || 0);
  return el.getBoundingClientRect().width + margins;
}

/** Measures an element's width or height, for a ResizeAxis. */
export function measureOf(ref: RefObject<HTMLElement | null>, side: "width" | "height") {
  return () => ref.current?.getBoundingClientRect()[side] ?? 0;
}

/**
 * The edge between a side pane and the content beside it: the Settings index, the documents
 * tree. It sits over the grid's dividing line (`className` places it), stores the pane's width
 * under `storageKey` and gives it back as `--pane-width` on the grid it is in.
 */
export function PaneSplitter({
  pane,
  width,
  min,
  max,
  onChange,
  onReset,
  label,
  className,
}: {
  pane: RefObject<HTMLElement | null>;
  width: number;
  min: number;
  max: number;
  onChange: (px: number) => void;
  onReset: () => void;
  label: string;
  className?: string;
}) {
  return (
    <ResizeHandle
      edge="left"
      label={label}
      className={[styles.splitter, className].filter(Boolean).join(" ")}
      onReset={onReset}
      x={{
        value: width,
        measure: () => (pane.current ? columnWidth(pane.current) : width),
        min,
        max: () => max,
        onChange,
        grow: 1,
      }}
    />
  );
}

/**
 * The edge of a column on the right of a two-column grid (the grid is `position: relative`): the
 * project's resources, a handoff's progress, a new memory's choices. It sits in the gap, whose
 * width the grid gives as `--side-gap`; the grid takes the column's width from `--side-width`.
 */
export function SideHandle({
  pane,
  min,
  max,
  onChange,
  onReset,
  label,
}: {
  pane: RefObject<HTMLElement | null>;
  min: number;
  max: number;
  onChange: (px: number) => void;
  onReset: () => void;
  label: string;
}) {
  return (
    <ResizeHandle
      edge="left"
      label={label}
      className={styles.side}
      onReset={onReset}
      x={{ measure: measureOf(pane, "width"), min, max: () => max, onChange, grow: -1 }}
    />
  );
}
