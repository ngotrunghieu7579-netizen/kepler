import { useEffect, useLayoutEffect, useRef } from "react";
import { focusedPage, watchPanels } from "../components/GlassPanel";
import { nativeAlertOpen, nativeMenus } from "../components/native";
import { isElement, isInput } from "../components/realm";
import { currentPlatform, shortcutHeld } from "../data/platform";
import { useUndo } from "../data/undo";
import {
  type AppState,
  escapeClosesSheet,
  spaceDimmed,
  tourOpen,
  useAppState,
} from "../state/app-state";
import { stepBack } from "./back-steps";

// On Mac, install the key and menu handlers before the first visible frame.
const useShortcutEffect = currentPlatform() === "darwin" ? useLayoutEffect : useEffect;

/** Input types that take typed text. A checkbox or a select is not a text field. */
const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

/** A field that has its own undo; the window's Ctrl+Z leaves it alone. */
function isTextField(target: EventTarget | null): boolean {
  if (!isElement(target)) return false;
  if (target.closest('textarea, [contenteditable]:not([contenteditable="false"])')) return true;
  return isInput(target) && TEXT_INPUTS.has(target.type);
}

/** Any control that takes keys itself, a select's letters included: E there isn't a shortcut. */
function takesKeys(target: EventTarget | null): boolean {
  return isTextField(target) || (isElement(target) && target.closest("input, select") !== null);
}

/** A menu or dialog has the keys; a letter there isn't a shortcut. */
function inPopup(target: EventTarget | null): boolean {
  return (
    isElement(target) &&
    target.closest('[role="menu"], [role="dialog"], [role="alertdialog"]') !== null
  );
}

const isSpaceKey = (key: string) => key === "Home" || key === "[" || key === "]";

/** A confirm dialog (Delete forever, Empty, Merge) is open: it answers its own Esc and Tab. */
const confirmDialogShown = () =>
  nativeAlertOpen() || document.querySelector('[role="alertdialog"][aria-modal="true"]') !== null;

/**
 * Something modal is over the app: a confirm dialog, the discard question, the palette or the
 * tour. No app shortcut fires behind it; Esc goes to the topmost one only. The one question every
 * key asks.
 */
export function behindModal(s: AppState): boolean {
  return (
    s.sheet === "settings" ||
    s.confirmDiscard ||
    s.paletteOpen ||
    tourOpen(s) ||
    confirmDialogShown()
  );
}

/** Keys pressed on a resize edge or inside the reading panel are theirs: Home there is no shortcut. */
function inPanelOrEdge(target: EventTarget | null): boolean {
  return isElement(target) && target.closest('[role="separator"], [data-reading-panel]') !== null;
}

/** The Mac's Settings window, which Esc closes whatever is open in the main one. */
const inSettings = (target: HTMLElement) =>
  target.ownerDocument.documentElement.dataset.panel === "memento-settings";

/** Shift+F10 on a Mac opens the row's menu, as a two-finger tap on it would. */
function tapFocusedRow(page: Document): boolean {
  const focused = page.activeElement;
  const row = page.getElementById(focused?.getAttribute("aria-activedescendant") ?? "") ?? focused;
  if (!row || row === page.body) return false;
  const r = row.getBoundingClientRect();
  return !row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: r.left + 24,
      clientY: r.bottom - 4,
    }),
  );
}

/**
 * The app's keyboard shortcuts, and the only global keydown listener: Esc, Ctrl+K, Ctrl+N,
 * Ctrl+, Ctrl+Z (undo the last change, unless focus is in a text field) and E (edit the memory
 * the reading panel shows, unless focus is in a field, a menu or a dialog). The palette, panel
 * Home, [ and ] move around the space (the whole system, the previous and next planet by size);
 * they are the space's only while it has the keys: no sheet, palette, dialog, text field or menu.
 * The palette, panel
 * and sheets never listen for Esc themselves; they dispatch from here. An input that needs its
 * own Esc (clearing a field) calls stopPropagation on purpose.
 * New shortcuts go in this file.
 */
export function useShortcuts(): void {
  const [state, dispatch] = useAppState();
  const { undoLast } = useUndo();
  // Read at key time, so the listener isn't added again on every state change.
  const current = useRef(state);
  current.current = state;

  useShortcutEffect(() => {
    /** The four window shortcuts, from the keyboard or the Mac menu bar. False: left to the field. */
    const run = (key: string, target: EventTarget | null): boolean => {
      // Switch to search instead of opening the palette behind the modal.
      if (
        key === "k" &&
        current.current.sheet === "settings" &&
        !confirmDialogShown() &&
        !current.current.confirmDiscard
      ) {
        dispatch({ type: "closeSheet" });
        dispatch({ type: "openPalette" });
        return true;
      }
      // Nothing happens unseen behind a dialog or the palette (its own Ctrl+K included).
      // A search box in front keeps its own undo of what was typed in it.
      if (behindModal(current.current)) return key !== "z" || !isTextField(target);
      if (key === "k") dispatch({ type: "openPalette" });
      else if (key === "n") dispatch({ type: "newMemory" });
      else if (key === ",") dispatch({ type: "openSheet", sheet: "settings" });
      else {
        // Setup is over everything: an undo of something behind it would happen unseen.
        if (isTextField(target) || current.current.firstRun) return false;
        void undoLast();
      }
      return true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector('dialog[open][aria-modal="true"]')) return;
      if (event.shiftKey && event.key === "F10" && !event.defaultPrevented && nativeMenus()) {
        if (tapFocusedRow(isElement(event.target) ? event.target.ownerDocument : document))
          event.preventDefault();
        return;
      }
      const settings = isElement(event.target) && inSettings(event.target);
      if (event.key === "Escape") {
        if (settings) {
          if (!nativeAlertOpen()) dispatch({ type: "closeSettings" });
          return;
        }
        // A confirm dialog answers Esc itself (and stops it); one that didn't get it is still the
        // topmost thing, so nothing behind it closes. The discard question is the state's own.
        if (!current.current.confirmDiscard && confirmDialogShown()) return;
        // A page inside the sheet goes back one level before the sheet closes.
        if (escapeClosesSheet(current.current) && stepBack()) return;
        dispatch({ type: "escape" });
        return;
      }
      if (
        isSpaceKey(event.key) &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        const s = current.current;
        if (
          event.defaultPrevented ||
          !s.webgl ||
          spaceDimmed(s) ||
          behindModal(s) ||
          takesKeys(event.target) ||
          inPopup(event.target) ||
          inPanelOrEdge(event.target)
        )
          return;
        event.preventDefault();
        if (event.key === "Home") dispatch({ type: "home" });
        else dispatch({ type: "stepPlanet", dir: event.key === "]" ? 1 : -1 });
        return;
      }
      if (
        event.key.toLowerCase() === "e" &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        const s = current.current;
        const reading = s.selectedMemoryId !== null && s.editing === "none" && !behindModal(s);
        if (!reading || takesKeys(event.target) || inPopup(event.target)) return;
        event.preventDefault();
        dispatch({ type: "editMemory" });
        return;
      }
      if (!shortcutHeld(event) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (!["k", "n", ",", "z"].includes(key)) return;
      if (run(key, event.target)) event.preventDefault();
      // Search and a new memory open in the main window: it comes forward.
      if (settings && (key === "k" || key === "n")) void window.kepler.focusMain?.();
    };
    window.addEventListener("keydown", onKeyDown);
    const unwatch = watchPanels((view) => {
      view.addEventListener("keydown", onKeyDown);
      return () => view.removeEventListener("keydown", onKeyDown);
    });
    // Undo in the menu bar takes back typing where there is a field, as Cmd+Z does.
    const stop = !nativeMenus()
      ? undefined
      : window.kepler.onCommand?.((key) => {
          const page = focusedPage();
          const focused = page.activeElement;
          if (!run(key, focused) && key === "z" && isTextField(focused)) page.execCommand("undo");
          if (key === "k" || key === "n") void window.kepler.focusMain?.();
        });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unwatch();
      stop?.();
    };
  }, [dispatch, undoLast]);
}
