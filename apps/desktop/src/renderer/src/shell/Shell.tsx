import { type ReactNode, useState } from "react";
import { GetStarted } from "../checklist/GetStarted";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useSetupFinishedMark } from "../data/onboarding";
import { useDockCounts, useSkillStats } from "../data/queries";
import { FirstRun } from "../first-run/FirstRun";
import { Palette } from "../palette/Palette";
import { clearDraft } from "../panel/drafts";

import { useHandoffs } from "../sheets/handoffs/api";
import { MoonMenu } from "../space/MoonMenu";
import { tourOpen, useAppState } from "../state/app-state";
import { Tour } from "../tour/Tour";
import { UpdateNotice } from "../updates/UpdateNotice";
import { Rail } from "./Rail";
import { SettingsWindow } from "./SettingsWindow";
import styles from "./Shell.module.css";
import { Stage } from "./Stage";
import { Toast } from "./Toast";
import { TopBar } from "./TopBar";
import { useShortcuts } from "./useShortcuts";

/**
 * The window (Agreed 2026-12-14): the title bar across the top, the rail down the left, and the
 * content area beside it. The content area holds the space (`space`: the canvas, or nothing
 * without WebGL) and over it, bottom to top (the --layer-* tokens): the dim and the Settings
 * window, the stage (including List and its full memory reader),
 * the undo toast and the update notice, and the Get started card. Over the whole window: the
 * palette, first-run setup, the tour and confirm dialogs. While setup or the tour shows,
 * everything under it is inert: no Tab or click reaches the rail or a sheet.
 */
export function Shell({ space }: { space?: ReactNode }) {
  const [state, dispatch] = useAppState();
  const handoffCount = useHandoffs("list", { limit: 1 }).data?.total;
  const counts = useDockCounts();
  const skillCount = useSkillStats().data?.installed;
  // Bumped when a new memory's draft is thrown away, so the next new memory starts empty.
  const [discards, setDiscards] = useState(0);
  useShortcuts();
  useSetupFinishedMark();
  const covered = state.firstRun !== null || tourOpen(state);

  return (
    <div className={styles.window}>
      {/* Under setup or the tour the window is inert and hidden from screen readers: the dialog is
          what is read (aria-hidden too, since not every reader of the page takes inert as hidden). */}
      <div className={styles.base} inert={covered} aria-hidden={covered || undefined}>
        <TopBar />
        <Rail
          counts={{
            list: counts.memories,
            sessions: counts.sessions,
            projects: counts.projects,
            skills: skillCount,
            handoffs: handoffCount,
          }}
        />
        <div className={styles.content}>
          {space}
          {/* The screen's one h1 while no sheet is open (a sheet has its own): the space and its
              views are all parts of this one screen, whatever the camera shows. */}
          {state.sheet === null && <h1 className={styles.srOnly}>Kepler, your memory space</h1>}
          {/* The space dims under a sheet; a click on it closes the sheet. */}
          <div
            className={styles.dim}
            data-on={state.sheet !== null ? "" : undefined}
            aria-hidden="true"
            onClick={() => dispatch({ type: "closeSheet" })}
          />
          <SettingsWindow />

          <Stage newKey={discards} />
          <MoonMenu />
          <div className={styles.toastSlot}>
            <Toast />
          </div>
          <div className={styles.startSlot}>
            <GetStarted />
          </div>
          <div className={styles.updateSlot}>
            <UpdateNotice />
          </div>
        </div>
        {/* Always mounted: it opens out of the title bar's field and folds back into it. */}
        <Palette />
      </div>
      {state.firstRun && <FirstRun />}
      <Tour />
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
