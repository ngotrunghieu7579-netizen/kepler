import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import controls from "../../../components/controls.module.css";
import { useMemory } from "../../../data/queries";
import { formatDay, KIND } from "../../../panel/labels";
import { useMenuPresence } from "../../../shell/useMenuPresence";
import { useAppState } from "../../../state/app-state";
import s from "./Citation.module.css";

export type Reference = { id: string; title: string; version: number };

/** The start of a memory, cut at a word. */
export function preview(text: string, max = 220) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}

const OPEN_MS = 120;
/** Long enough to cross the gap between the number and its card. */
const CLOSE_MS = 160;

/**
 * A numbered source. Pointing at it, focusing it or clicking it shows what it says. The card is in
 * the browser's top layer, so the scrolling page never cuts it off, and right after the number in
 * the document, so Tab reaches it next.
 */
export function Citation({
  n,
  source,
  earlier,
}: {
  n: number;
  source: Reference;
  /** What the memory said at this version, when its wording has changed since. */
  earlier?: { text: string; at: string };
}) {
  const [, dispatch] = useAppState();
  const [open, show] = useState(false);
  const present = useMenuPresence(open ? true : null);
  const id = useId();
  const anchor = `--source-${id.replace(/[^\w-]/g, "")}`;
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returning = useRef(false);
  const { data, error } = useMemory(present && !earlier ? source.id : null);
  const memory = data?.memory;
  const later = (next: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => show(next), ms);
  };
  const now = (next: boolean) => {
    clearTimeout(timer.current);
    show(next);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (open) card.current?.showPopover?.();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    // Captured, so Escape closes only this card and not the page behind it.
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(timer.current);
      show(false);
      if (!root.current?.contains(document.activeElement)) return;
      returning.current = true;
      button.current?.focus();
      returning.current = false;
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [open]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only watches whether the pointer or focus is on the number or its card
    <span
      ref={root}
      className={s.cite}
      onMouseEnter={() => later(true, OPEN_MS)}
      onMouseLeave={() => {
        if (root.current?.contains(document.activeElement)) clearTimeout(timer.current);
        else later(false, CLOSE_MS);
      }}
      onFocus={() => {
        if (!returning.current) now(true);
      }}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget)) now(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={s.number}
        style={{ anchorName: anchor } as CSSProperties}
        aria-label={`Source ${n}: ${source.title}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => now(true)}
      >
        {n}
      </button>
      {present && (
        <span
          inert={!open || undefined}
          data-leaving={!open || undefined}
          ref={card}
          id={id}
          popover="manual"
          className={s.card}
          style={{ positionAnchor: anchor } as CSSProperties}
        >
          <strong>{source.title}</strong>
          <span className={s.excerpt} aria-live="polite">
            {earlier
              ? earlier.text
              : memory
                ? preview(memory.body)
                : error
                  ? "Couldn’t load a preview."
                  : "Loading…"}
          </span>
          <span className={s.foot}>
            <small>
              {earlier
                ? `Earlier version, ${formatDay(earlier.at)}`
                : memory && `${KIND[memory.kind]}, ${formatDay(memory.updatedAt)}`}
            </small>
            <button
              type="button"
              className={controls.button}
              onClick={() => dispatch({ type: "selectMemory", id: source.id })}
            >
              Open memory
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
