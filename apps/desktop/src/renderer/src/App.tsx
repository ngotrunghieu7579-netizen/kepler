import { Component, lazy, type ReactNode, Suspense, useState } from "react";
import { FirstRunGate } from "./first-run/FirstRun";
import { useHostState } from "./recovery/host-state";
import { RecoveryScreen } from "./recovery/RecoveryScreen";
import { Shell } from "./shell/Shell";
import { devHook } from "./space/dev-hook";
import { isWebGLAvailable } from "./space/webgl";
import { AppStateProvider } from "./state/AppStateProvider";
import { firstRunWelcome, initialState, spaceDimmed, useAppState } from "./state/app-state";

// The space is on: the app opens on the planet system. Without WebGL it opens on the List sheet.
const MILESTONE_4 = true;

// three.js loads only when the space can be drawn.
const SpaceCanvas = lazy(() =>
  import("./space/SpaceCanvas").then((m) => ({ default: m.SpaceCanvas })),
);

export function App() {
  // Asked once per launch: the answer doesn't change while the window is open.
  const [webgl] = useState(() => {
    const available = isWebGLAvailable();
    // The space's dev hook exists from the first render, while its chunk may still be loading, so
    // a check never takes a space still loading for no WebGL (test/e2e, main/dev-checks.ts).
    if (available) devHook();
    return available;
  });
  // The back end can't serve the app (its data can't be opened, or it keeps stopping): say so.
  const host = useHostState();
  if (host.status === "failed") return <RecoveryScreen problem={host.problem} />;
  return (
    <AppStateProvider initial={initialState(webgl, MILESTONE_4)}>
      <FirstRunGate />
      <Shell space={webgl ? <Space /> : undefined} />
    </AppStateProvider>
  );
}

function Space() {
  const [state, dispatch] = useAppState();
  // A lost context keeps the canvas mounted (hidden) so it hears the context come back.
  if (!state.webgl && !state.spaceStopped) return null;
  return (
    <SpaceBoundary onFail={() => dispatch({ type: "webglLost" })}>
      <Suspense fallback={null}>
        <SpaceCanvas
          dimmed={spaceDimmed(state)}
          welcome={firstRunWelcome(state)}
          stopped={state.spaceStopped === true}
        />
      </Suspense>
    </SpaceBoundary>
  );
}

/**
 * Keeps a failing space from blanking the window. It catches the canvas's render errors, its
 * code failing to load, and fiber's own failures: a WebGL context that can't be made, or an
 * error inside the scene, which fiber's Canvas throws again from its render. Then the space
 * draws nothing and the app goes on as without WebGL (the List as its base layer).
 */
class SpaceBoundary extends Component<{ onFail: () => void; children: ReactNode }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    console.error("[space] the space failed, so Kepler shows the List instead:", error);
    this.props.onFail();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
