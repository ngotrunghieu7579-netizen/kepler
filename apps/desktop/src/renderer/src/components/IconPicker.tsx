import type { ProjectRamp, ProjectSummary } from "@kepler/backend/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUpdateProject } from "../data/mutations";
import { currentPlatform } from "../data/platform";
import { showsProjectIconColor } from "../state/project-icon-color";
import styles from "./IconPicker.module.css";
import {
  DEFAULT_PROJECT_ICON,
  Glyph,
  PROJECT_ICON_NAMES,
  projectIconColor,
  projectIconName,
} from "./ProjectIcon";
import { SearchInput } from "./SearchInput";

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
  draftColor,
  onClose,
}: {
  project: Target;
  anchor: HTMLElement;
  draftColor?: boolean;
  onDraft?: (color: ProjectRamp, icon: string, showColor: boolean) => void;
  onClose: () => void;
}) {
  const mac = currentPlatform() === "darwin";
  const update = useUpdateProject(mac ? project.id : undefined);
  const box = useRef<HTMLDivElement>(null);
  // What Reset goes back to: the project as it was when the picker opened.
  const [start] = useState(() => ({
    color: project.color,
    show: draftColor ?? showsProjectIconColor(project.id),
    icon: projectIconName(project.surface),
  }));
  const [color, setColor] = useState<ProjectRamp>(project.color);
  const [show, setShow] = useState(start.show);
  const displayed = mac && !show ? "glacier" : color;
  const saved = color === "deep-ocean" ? "slate-blue" : color;
  const [icon, setIcon] = useState<string>(start.icon);
  const [query, search] = useState("");
  const symbols = PROJECT_ICON_NAMES.filter((name) =>
    name.toLowerCase().includes(query.toLowerCase().trim()),
  );
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const placePicker = () => {
      const r = anchor.getBoundingClientRect();
      const width = box.current?.offsetWidth ?? 272;
      setPlace({
        left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
        top: Math.max(
          8,
          Math.min(r.bottom + 6, window.innerHeight - (box.current?.offsetHeight ?? 300) - 8),
        ),
      });
    };
    placePicker();
    window.addEventListener("resize", placePicker);
    return () => window.removeEventListener("resize", placePicker);
  }, [anchor]);

  useEffect(() => {
    box.current?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus();
  }, []);
  useEffect(() => {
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
  }, [anchor, onClose]);

  const save = (next: { color?: ProjectRamp; icon?: string; show?: boolean }) => {
    const visible = next.show ?? (next.color ? next.color !== "glacier" : show);
    const c =
      mac && next.color === "glacier" && next.show === undefined ? color : (next.color ?? color);
    setShow(visible);
    const i = next.icon ?? icon;
    setColor(c);
    setIcon(i);
    if (onDraft) return onDraft(c, i, visible);
    if (mac) {
      // Changing just the symbol preserves the saved ramp, including the legacy blue.
      if (color === c && icon === i && visible === show) return;
      update.mutate({
        project: project.id,
        ...(visible !== show ? { showIconColor: visible } : {}),
        ...(color !== c ? { color: c } : {}),
        ...(icon !== i ? { surface: i === DEFAULT_PROJECT_ICON ? null : i } : {}),
      });
      return;
    }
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
      role="dialog"
      aria-label={`Icon and colour for ${project.name}`}
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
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
            title={
              mac && !show && ramp === saved && ramp !== "glacier"
                ? `${label} (saved colour)`
                : label
            }
            data-none={ramp === "glacier" || undefined}
            aria-pressed={ramp === (displayed === "deep-ocean" ? "slate-blue" : displayed)}
            onClick={() => save({ color: mac && ramp === saved ? color : ramp })}
          />
        ))}
      </div>
      <SearchInput
        arrows
        layout="solo"
        type="search"
        className={styles.search}
        value={query}
        onValue={search}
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
        style={{ color: mac && displayed === "glacier" ? "var(--text)" : projectIconColor(color) }}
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
        <button type="button" className={styles.reset} onClick={() => save(start)}>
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
  const picker = open ? (
    <IconPicker project={open.project} anchor={open.anchor} onClose={() => setOpen(null)} />
  ) : null;
  return {
    picker,
    open: (project: Target, anchor: HTMLElement) =>
      setOpen((now) => (now?.project.id === project.id ? null : { project, anchor })),
  };
}
