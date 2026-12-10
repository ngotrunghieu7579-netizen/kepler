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
      <div className={styles.base} inert={state.firstRun !== null}>
        {space}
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
        <ReadingPanel newKey={discards} />
        <Stage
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
          title="Discard this new memory?"
          confirmLabel="Discard"
          cancelLabel="Keep writing"
          onCancel={() => dispatch({ type: "cancelDiscard" })}
          onConfirm={() => {
            clearDraft("new");
            setDiscards((n) => n + 1);
            dispatch({ type: "confirmDiscard" });
          }}
        >
          <p>What you wrote isn't saved anywhere.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
