// One line over the space when the scene has nothing to draw: the scene couldn't be read (with Try
// again, SP-7), or the store is empty and no client is connected yet (how memories arrive, SP-38).
// Never both: a failed read is not an empty store.
import type { ConnectionStatus } from "@kepler/backend/protocol";
import styles from "./SpaceStatus.module.css";

export type SpaceStatusKind = "error" | "empty" | null;

/**
 * What the line says, from the scene query and the connect store: an error wins; empty only once
 * the scene is read, and only while no client is connected, with that known (null: not read yet).
 * Once any client is connected, memories arrive as Claude saves them: no "Connect Claude" line.
 */
export function spaceStatus(
  scene: {
    isError: boolean;
    data?: { planets: readonly unknown[]; moons: readonly unknown[] };
  },
  connection: ConnectionStatus | null,
): SpaceStatusKind {
  if (scene.isError) return "error";
  if (!scene.data || scene.data.planets.length > 0 || scene.data.moons.length > 0) return null;
  if (!connection) return null;
  const clients = [connection.claudeCode, connection.claudeDesktop, connection.codex];
  return clients.some((c) => c.state === "connected") ? null : "empty";
}

export function SpaceStatus({
  kind,
  hidden,
  retrying,
  onRetry,
  onConnect,
}: {
  kind: SpaceStatusKind;
  /** A sheet or dialog is over the space. */
  hidden: boolean;
  retrying: boolean;
  onRetry(): void;
  onConnect(): void;
}) {
  if (kind === null || hidden) return null;
  if (kind === "error")
    return (
      <p className={styles.line} role="alert">
        <span>Memento couldn't read your memories.</span>
        <button type="button" className={styles.action} onClick={onRetry} disabled={retrying}>
          Try again
        </button>
      </p>
    );
  return (
    <p className={styles.line}>
      <button type="button" className={styles.guide} onClick={onConnect}>
        Nothing here yet. Connect Claude in Settings, or save a memory from a chat.
      </button>
    </p>
  );
}
