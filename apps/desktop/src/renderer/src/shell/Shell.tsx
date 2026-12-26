import { useState } from "react";
import { GetStarted } from "../checklist/GetStarted";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useSetupFinishedMark } from "../data/onboarding";
import { FirstRun } from "../first-run/FirstRun";
import { Palette } from "../palette/Palette";
import { clearDraft } from "../panel/drafts";
import { ReadingPanel } from "../panel/ReadingPanel";
import { HomePage } from "../sheets/HomePage";
import { ProjectsSheet } from "../sheets/ProjectsSheet";
import {
  AppStateContext,
  NEW_PROJECT,
  type ProjectTab,
  ReportProjectTab,
  tourOpen,
  useAppState,
  workspaceUnderSettings,
} from "../state/app-state";
import { Tour } from "../tour/Tour";
import { UpdateNotice } from "../updates/UpdateNotice";
import { MacSettings, SettingsWindow } from "./SettingsWindow";
import styles from "./Shell.module.css";
import { Sidebar } from "./Sidebar";
import { Stage } from "./Stage";
import { Toast } from "./Toast";
import { useLinger } from "./useLinger";
import { useShortcuts } from "./useShortcuts";

/**
 * The workspace remains mounted behind Settings, with its previous route and pane state.
 * Settings, first run and the tour each make the workspace inert while visible.
 */
export function Shell() {
  const [state, dispatch] = useAppState();
  // Bumped when a new memory's draft is thrown away, so the next new memory starts empty.
  const [discards, setDiscards] = useState(0);
  useShortcuts();
  useSetupFinishedMark();
  const [activeTab, reportTab] = useState<ProjectTab | null>(null);
  const workspace = workspaceUnderSettings(state);
  const settings = state.sheet === "settings";
  // The underlying route regains input immediately. The exiting dialog keeps its
  // own section target instead of briefly switching to the restored project's ID.
  const shownSettings = useLinger(settings ? state : null, 160);
  const covered = state.firstRun !== null || tourOpen(state);

  return (
    <div
      className={styles.window}
      data-drag={
        (!settings && !covered && !state.confirmDiscard && !state.paletteOpen) || undefined
      }
    >
      {/* Under setup or the tour the window is inert and hidden from screen readers: the dialog is
          what is read (aria-hidden too, since not every reader of the page takes inert as hidden). */}
      <AppStateContext.Provider value={[workspace, dispatch]}>
        <div
          className={styles.base}
          inert={covered || settings}
          aria-hidden={covered || settings || undefined}
        >
          <ReportProjectTab.Provider value={reportTab}>
            <Sidebar activeTab={activeTab} />
            <div className={styles.content}>
              {/* All projects: the floor every page opens over, and what closing a page goes back to. */}
              <div
                className={styles.home}
                inert={workspace.sheet !== null || workspace.editing === "new"}
                aria-hidden={workspace.sheet !== null || workspace.editing === "new" || undefined}
              >
                <HomePage />
              </div>
              <ReadingPanel />
              {workspace.sheet === "projects" &&
              workspace.sheetTarget === NEW_PROJECT &&
              state.editing !== "new" ? (
                <ProjectsSheet />
              ) : (
                <Stage newKey={discards} />
              )}
              <div className={styles.toastSlot}>
                <Toast covered={covered} />
              </div>
              <div className={styles.startSlot}>
                <GetStarted />
              </div>
              <div className={styles.updateSlot}>
                <UpdateNotice />
              </div>
            </div>
            {/* Always mounted so the palette can restore its trigger on close. */}
            <Palette />
          </ReportProjectTab.Provider>
        </div>
      </AppStateContext.Provider>
      {shownSettings && (
        <AppStateContext.Provider value={[shownSettings, dispatch]}>
          <SettingsWindow open={settings} />
        </AppStateContext.Provider>
      )}
      <MacSettings />
      {state.firstRun && <FirstRun />}
      <Tour />
      {state.confirmDiscard && (
        <ConfirmDialog
          title={
            state.editing === "existing" ? "Discard your changes?" : "Discard this new memory?"
          }
          destructive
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
