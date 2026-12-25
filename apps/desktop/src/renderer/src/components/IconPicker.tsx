import type { ProjectRamp, ProjectSummary } from "@kepler/backend/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUpdateProject } from "../data/mutations";
import { currentPlatform } from "../data/platform";
import { useMenuPresence } from "../shell/useMenuPresence";

import styles from "./IconPicker.module.css";
import {
  DEFAULT_PROJECT_ICON,
  Glyph,
  PROJECT_ICON_NAMES,
  projectIconColor,
  projectIconName,
} from "./ProjectIcon";

// Stored ramp keys remain stable, including deep-ocean (the second legacy blue).
const colours = [
  ["dusty-rose", "Red"],
  ["mauve", "Orange"],
  ["moss", "Yellow"],
  ["sage", "Green"],
  ["steel-teal", "Teal"],
  ["slate-blue", "Blue"],
  ["iris", "Purple"],
  ["plum", "Pink"],
  ["glacier", "No colour"],
] as const satisfies readonly (readonly [ProjectRamp, string])[];

type Target = Pick<ProjectSummary, "id" | "name" | "color" | "surface">;

/**
 * The project icon picker (redesign Guidelines, Project icons; after ChatGPT's): eight colours and a neutral option,
 * an 8-column grid of icons, Pick for me and Reset. Each choice is saved at once (with Undo),
 * so the icon changes everywhere while the picker stays open. Esc or a click outside closes it.
 */
export function IconPicker({
  project,
  anchor,
  onDraft,
  leaving = false,
  onClose,
}: {
  project: Target;
  anchor: HTMLElement;
  leaving?: boolean;
  onDraft?: (color: ProjectRamp, icon: string) => void;
  onClose: () => void;
}) {
  const update = useUpdateProject();
  const box = useRef<HTMLDivElement>(null);
  // What Reset goes back to: the project as it was when the picker opened.
  const [start] = useState(() => ({
    color: project.color,
    icon: projectIconName(project.surface),
  }));
  const [color, setColor] = useState<ProjectRamp>(project.color);
  const [icon, setIcon] = useState(projectIconName(project.surface));
  const [query, search] = useState("");
  const symbols = PROJECT_ICON_NAMES.filter((name) =>
    name.toLowerCase().includes(query.toLowerCase().trim()),
  );
  const [place, setPlace] = useState<{ left: number; top: number; origin?: string } | null>(null);

  useLayoutEffect(() => {
    const placePicker = () => {
      const r = anchor.getBoundingClientRect();
      const width = box.current?.offsetWidth ?? 272;
      const height = box.current?.offsetHeight ?? 300;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - height - 8));
      // Moved to stay inside the window, it still grows from the icon that opened it.
      const x = Math.max(0, Math.min(width, r.left + r.width / 2 - left));
      const y = Math.max(0, Math.min(height, r.bottom - top));
      setPlace({
        left,
        top,
        ...(currentPlatform() === "darwin" ? { origin: `${x}px ${y}px` } : {}),
      });
    };
    placePicker();
    window.addEventListener("resize", placePicker);
    return () => window.removeEventListener("resize", placePicker);
  }, [anchor]);

  useEffect(() => {
    if (!leaving) box.current?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus();
  }, [leaving]);
  useEffect(() => {
    if (leaving) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onClose();
        anchor.focus();
        return;
      }
      if (e.target instanceof HTMLInputElement && e.key === "ArrowDown") {
        e.preventDefault();
        box.current?.querySelector<HTMLButtonElement>("[data-symbols] button")?.focus();
        return;
      }
      const group = e.target instanceof HTMLElement ? e.target.closest('[role="group"]') : null;
      if (!group || !box.current?.contains(group) || !(e.target instanceof HTMLButtonElement))
        return;
      const buttons = Array.from(group.querySelectorAll("button"));
      const index = buttons.indexOf(e.target);
      const columns = group.hasAttribute("data-symbols") ? 8 : 9;
      const steps: Record<string, number> = {
        ArrowRight: 1,
        ArrowLeft: -1,
        ArrowUp: -columns,
        ArrowDown: columns,
      };
      const step = steps[e.key];
      if (step !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        if (index + step < 0 && e.key === "ArrowUp" && columns === 8)
          box.current?.querySelector("input")?.focus();
        else if (index + step >= buttons.length && e.key === "ArrowDown" && columns === 9)
          box.current?.querySelector("input")?.focus();
        else buttons[index + step]?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose, leaving]);

  const save = (next: { color?: ProjectRamp; icon?: string }) => {
    const c = next.color ?? color;
    const i = next.icon ?? icon;
    setColor(c);
    setIcon(i);
    if (onDraft) return onDraft(c, i);
    update.mutate({
      project: project.id,
      color: c,
      surface: i === DEFAULT_PROJECT_ICON ? null : i,
    });
  };
  const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)] as T;

  return createPortal(
    <div
      ref={box}
      className={styles.picker}
      data-glass="menu"
      inert={leaving || undefined}
      data-leaving={leaving || undefined}
      role="dialog"
      aria-label={`Icon and colour for ${project.name}`}
      style={
        place
          ? { left: place.left, top: place.top, transformOrigin: place.origin }
          : { visibility: "hidden" }
      }
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a form fieldset */}
      <div className={styles.colours} role="group" aria-label="Colour">
        {colours.map(([ramp, label]) => (
          <button
            key={ramp}
            type="button"
            className={styles.swatch}
            style={{ color: projectIconColor(ramp) }}
            aria-label={label}
            title={label}
            data-none={ramp === "glacier" || undefined}
            aria-pressed={ramp === (color === "deep-ocean" ? "slate-blue" : color)}
            onClick={() => save({ color: ramp })}
          />
        ))}
      </div>
      <input
        type="search"
        className={styles.search}
        value={query}
        onChange={(e) => search(e.target.value)}
        placeholder="Search icons"
        aria-label="Search icons"
      />
      {symbols.length === 0 && <p role="status">No matching icons</p>}
      {/* biome-ignore lint/a11y/useSemanticElements: a grid of toggle buttons, not a form fieldset */}
      <div
        className={styles.icons}
        data-symbols=""
        role="group"
        aria-label="Icon"
        style={{ color: projectIconColor(color) }}
      >
        {symbols.map((name) => (
          <button
            key={name}
            type="button"
            className={styles.icon}
            aria-label={name}
            title={name}
            aria-pressed={name === icon}
            onClick={() => save({ icon: name })}
          >
            <Glyph name={name} size={15} />
          </button>
        ))}
      </div>
      <div className={styles.foot}>
        <button
          type="button"
          onClick={() =>
            save({ color: pick(colours.slice(0, -1))[0], icon: pick(PROJECT_ICON_NAMES) })
          }
        >
          Pick for me
        </button>
        <button
          type="button"
          className={styles.reset}
          onClick={() => save({ color: start.color, icon: start.icon })}
        >
          Reset
        </button>
      </div>
    </div>,
    anchor.closest("dialog[open]") ?? document.body,
  );
}

/** Opens the picker from a button: `open(project, button)`; render `picker` once. */
export function useIconPicker() {
  const [open, setOpen] = useState<{ project: Target; anchor: HTMLElement } | null>(null);
  const shown = useMenuPresence(open);
  const picker = shown ? (
    <IconPicker
      key={currentPlatform() === "darwin" ? shown.project.id : undefined}
      leaving={!open}
      project={shown.project}
      anchor={shown.anchor}
      onClose={() => setOpen(null)}
    />
  ) : null;
  return {
    picker,
    open: (project: Target, anchor: HTMLElement) =>
      setOpen((now) => (now?.project.id === project.id ? null : { project, anchor })),
  };
}
