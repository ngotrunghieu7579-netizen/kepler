import { createContext, type ReactNode, useContext, useEffect, useId, useRef } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon } from "../components/icons";
import { useAppState } from "../state/app-state";
import styles from "./SheetFrame.module.css";

/**
 * Tells the surface a sheet sits in how much room it wants. The dock's stage (List, Sessions,
 * Projects) grows to the wide size for grids and pages; the Settings window ignores it.
 */
export const SheetSizeContext = createContext<(wide: boolean) => void>(() => {});

/**
 * What every sheet sits in: a title, a close button, and its content. It takes focus when it
 * opens and gives it back when it closes. The surface around it (the dock's stage, or the
 * Settings window) is the shell's; this is only what is inside.
 *
 * It is a labelled region (`<main>`), not a modal dialog: the dock, the reading panel and the
 * palette stay usable beside it, so there is no focus trap and no `aria-modal`. Esc is not handled
 * here: the window's one Esc listener (useShortcuts) closes the sheet, after anything above it.
 * `wide` asks for the large size, for sheets that need columns.
 */
export function SheetFrame({
  title,
  children,
  wide = false,
}: {
  title: string;
  children?: ReactNode;
  wide?: boolean;
}) {
  const [state, dispatch] = useAppState();
  const setWide = useContext(SheetSizeContext);
  // Without WebGL the List is the base layer: there is nothing to close it to.
  const closable = state.webgl || state.sheet !== "list";
  const titleId = useId();
  const sheet = useRef<HTMLElement>(null);

  useEffect(() => {
    setWide(wide);
  }, [wide, setWide]);

  useEffect(() => {
    const before = document.activeElement;
    const own = sheet.current;
    own?.focus({ preventScroll: true });
    return () => {
      // A closing sheet lingers while it folds away; by then focus may have moved on (the
      // palette, another sheet). Give it back only if it is still here or nowhere.
      const now = document.activeElement;
      const stranded = now === null || now === document.body || (own?.contains(now) ?? false);
      if (stranded && before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  return (
    <main ref={sheet} className={styles.sheet} aria-labelledby={titleId} tabIndex={-1}>
      <header className={styles.header}>
        <h1 className={styles.title} id={titleId}>
          {title}
        </h1>
        {closable && (
          <button
            type="button"
            className={controls.icon}
            aria-label={`Close ${title}`}
            onClick={() => dispatch({ type: "closeSheet" })}
          >
            <ClearIcon />
          </button>
        )}
      </header>
      {children}
    </main>
  );
}
