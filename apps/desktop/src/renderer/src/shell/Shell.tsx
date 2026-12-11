import { type ReactNode, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useDockCounts } from "../data/queries";
import { FirstRun } from "../first-run/FirstRun";
import { Palette } from "../palette/Palette";
import { clearDraft } from "../panel/drafts";
import { ReadingPanel } from "../panel/ReadingPanel";
import { MoonMenu } from "../space/MoonMenu";
import { PlanetList } from "../space/PlanetList";
import { useAppState } from "../state/app-state";
import { UpdateNotice } from "../updates/UpdateNotice";
import { SettingsWindow } from "./SettingsWindow";
import styles from "./Shell.module.css";
import { Stage } from "./Stage";
import { Toast } from "./Toast";
import { TopBar } from "./TopBar";
import { useShortcuts } from "./useShortcuts";

/**
 * The window: the space behind (`space`: the canvas, or nothing without WebGL), and over it,
 * bottom to top (the --layer-* tokens): the dim and the Settings window, the planet view's list
 * and the reading panel, the top bar and the dock's stage (List, Sessions and Projects unfold from
 * the dock), the Activity popover, the undo toast and the update notice, first-run setup, the
 * palette, and confirm dialogs. While setup shows, everything under it is inert: no Tab or click
 * reaches the dock or a sheet.
 */
export function Shell({ space }: { space?: ReactNode }) {
  const [state, dispatch] = useAppState();
  const counts = useDockCounts();
  // Bumped when a new memory's draft is thrown away, so the next new memory starts empty.
  const [discards, setDiscards] = useState(0);
  useShortcuts();

  return (
    <div className={styles.window}>
      {/* Under setup the window is inert and hidden from screen readers: the dialog's title is the
          one h1 (aria-hidden too, since not every reader of the page takes inert as hidden). */}
      <div
        className={styles.base}
        inert={state.firstRun !== null}
        aria-hidden={state.firstRun !== null || undefined}
      >
        {space}
        {/* The screen's one h1 while no sheet is open (a sheet has its own): the space, the planet
            view and the reading panel are all parts of this one screen, whatever the camera shows. */}
        {state.sheet === null && <h1 className={styles.srOnly}>Kepler, your memory space</h1>}
        {/* The space dims under a sheet; a click on it closes the sheet. */}
        <div
          className={styles.dim}
          data-on={state.sheet !== null ? "" : undefined}
          aria-hidden="true"
          onClick={() => dispatch({ type: "closeSheet" })}
        />
        <SettingsWindow />
        {/* The planet view's list and the reading panel share a place: one shows at a time. */}
        <PlanetList />
        <ReadingPanel />
        <Stage
          newKey={discards}
          counts={{ list: counts.memories, sessions: counts.sessions, projects: counts.projects }}
        />
        {/* After the stage, on the same layer: the Activity popover drops over an open sheet. */}
        <TopBar />
        <MoonMenu />
        {state.paletteOpen && <Palette />}
        <div className={styles.toastSlot}>
          <Toast />
        </div>
        <div className={styles.updateSlot}>
          <UpdateNotice />
        </div>
      </div>
      {state.firstRun && <FirstRun />}
      {state.confirmDiscard && (
        <ConfirmDialog
          title={
            state.editing === "existing" ? "Discard your changes?" : "Discard this new memory?"
          }
          confirmLabel="Discard"
          cancelLabel={state.editing === "existing" ? "Keep editing" : "Keep writing"}
          onCancel={() => dispatch({ type: "cancelDiscard" })}
          onConfirm={() => {
            if (state.editing === "existing" && state.selectedMemoryId) {
              clearDraft(state.selectedMemoryId);
            } else {
              clearDraft("new");
              setDiscards((n) => n + 1);
            }
            dispatch({ type: "confirmDiscard" });
          }}
        >
          <p>
            {state.editing === "existing"
              ? "The memory stays as it was saved. What you changed isn't saved anywhere."
              : "What you wrote isn't saved anywhere."}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
