import { FirstRunGate } from "./first-run/FirstRun";
import { useHostState } from "./recovery/host-state";
import { RecoveryScreen } from "./recovery/RecoveryScreen";
import { Shell } from "./shell/Shell";
import { AppStateProvider } from "./state/AppStateProvider";
import { initialState } from "./state/app-state";

/**
 * The redesign (2026-12-18) has no 3D space: the window opens on All projects, and a project opens
 * as its own page. The app state keeps its no-WebGL path for that (`webgl: false`).
 */
export function App() {
  // The back end can't serve the app (its data can't be opened, or it keeps stopping): say so.
  const host = useHostState();
  if (host.status === "failed") return <RecoveryScreen problem={host.problem} />;
  return (
    <AppStateProvider initial={initialState(false, true)}>
      <FirstRunGate />
      <Shell />
    </AppStateProvider>
  );
}
