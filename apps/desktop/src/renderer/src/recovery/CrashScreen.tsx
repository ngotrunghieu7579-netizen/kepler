// What the window shows when the page itself failed (G-3): a render error anywhere outside the
// space (the space has its own boundary and falls back to the List), or the page's process ended
// and main loaded it again on #renderer-gone. Reload and Copy diagnostics.
import { Component, type ReactNode, useState } from "react";
import controls from "../components/controls.module.css";
import { rpc } from "../host";
import { diagnosticsExtra } from "./host-state";
import styles from "./ProblemScreen.module.css";
import { ProblemFrame } from "./RecoveryScreen";

export function CrashScreen({ title, detail }: { title: string; detail?: string }) {
  const [status, setStatus] = useState("");
  return (
    <ProblemFrame title={title} labelledBy="crash-title">
      <p className={styles.text}>Your memories are safe. Reload the window to go on.</p>
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.primary}
          // Main loads the app's page again, without #renderer-gone.
          onClick={() => {
            if (window.kepler.reloadWindow) void window.kepler.reloadWindow();
            else window.location.reload();
          }}
        >
          Reload
        </button>
        <button
          type="button"
          className={controls.secondary}
          onClick={async () => {
            setStatus("");
            try {
              const extra = await diagnosticsExtra(rpc, 1000);
              await window.kepler.copyDiagnostics?.(
                detail ? `Window error: ${detail}\n${extra}` : extra,
              );
              setStatus("Diagnostics copied.");
            } catch (error) {
              setStatus(error instanceof Error ? error.message : String(error));
            }
          }}
        >
          Copy diagnostics
        </button>
      </div>
      <p className={styles.status} role="status">
        {status}
      </p>
    </ProblemFrame>
  );
}

/** The top-level boundary: any render error outside the space shows the crash screen, never a blank window. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown) {
    console.error("[app] the window failed to draw:", error);
  }

  override render() {
    if (this.state.error) {
      return (
        <CrashScreen
          title="Something in Memento's window went wrong."
          detail={this.state.error.message.slice(0, 300)}
        />
      );
    }
    return this.props.children;
  }
}
