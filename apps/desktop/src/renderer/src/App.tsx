import { Component, lazy, type ReactNode, Suspense, useState } from "react";
import { FirstRunGate } from "./first-run/FirstRun";
import { Shell } from "./shell/Shell";
import { isWebGLAvailable } from "./space/webgl";
import { AppStateProvider } from "./state/AppStateProvider";
import { initialState, spaceDimmed, useAppState } from "./state/app-state";

// The space is on: the app opens on the planet system. Without WebGL it opens on the List sheet.
const MILESTONE_4 = true;

// three.js loads only when the space can be drawn.
const SpaceCanvas = lazy(() =>
  import("./space/SpaceCanvas").then((m) => ({ default: m.SpaceCanvas })),
);

export function App() {
  // Asked once per launch: the answer doesn't change while the window is open.
  const [webgl] = useState(isWebGLAvailable);
  return (
    <AppStateProvider initial={initialState(webgl, MILESTONE_4)}>
      <FirstRunGate />
      <Shell space={webgl ? <Space /> : undefined} />
    </AppStateProvider>
  );
}

function Space() {
  const [state, dispatch] = useAppState();
  if (!state.webgl) return null;
  return (
    <SpaceBoundary onFail={() => dispatch({ type: "webglLost" })}>
      <Suspense fallback={null}>
        <SpaceCanvas dimmed={spaceDimmed(state)} />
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
