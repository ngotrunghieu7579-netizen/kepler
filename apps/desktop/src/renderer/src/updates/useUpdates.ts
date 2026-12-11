import { useCallback, useEffect, useState } from "react";
import type { UpdateSnapshot } from "../../../shared/updates";

/**
 * What main's updater is doing, kept current by its pushes. Null until main has answered, and
 * always null where the bridge has no usable `updates` (tests that don't give one).
 */
export function useUpdates(): {
  snapshot: UpdateSnapshot | null;
  check: () => Promise<void>;
  restart: () => Promise<void>;
  download: () => Promise<void>;
  dismiss: () => void;
} {
  // The notice must never take the shell down: without a whole bridge, there are no updates to show.
  const candidate = typeof window === "undefined" ? undefined : window.kepler?.updates;
  const bridge =
    typeof candidate?.onChange === "function" && typeof candidate.get === "function"
      ? candidate
      : undefined;
  const [snapshot, setSnapshot] = useState<UpdateSnapshot | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    const off = bridge.onChange((s) => {
      if (live) setSnapshot(s);
    });
    bridge
      .get()
      .then((s) => {
        // A push that arrived first is newer: keep it.
        if (live) setSnapshot((current) => current ?? s);
      })
      .catch(() => {});
    return () => {
      live = false;
      off();
    };
  }, [bridge]);

  const check = useCallback(async () => {
    if (!bridge) return;
    setSnapshot(await bridge.check());
  }, [bridge]);
  const restart = useCallback(async () => {
    await bridge?.restart();
  }, [bridge]);
  const download = useCallback(async () => {
    await bridge?.download?.();
  }, [bridge]);
  const dismiss = useCallback(() => {
    void bridge?.dismiss();
  }, [bridge]);

  return { snapshot, check, restart, download, dismiss };
}
