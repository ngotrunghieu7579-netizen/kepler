import styles from "./controls.module.css";
import { PaneIcon } from "./icons";

export function PaneToggle({
  name,
  open,
  toggle,
  side = "right",
}: {
  name: string;
  open: boolean;
  toggle: (open: boolean) => void;
  side?: "left" | "right";
}) {
  return (
    <button
      className={styles.paneToggle}
      type="button"
      data-side={side}
      aria-pressed={open}
      aria-label={name}
      title={`${open ? "Hide" : "Show"} ${name.toLowerCase()}`}
      onClick={() => toggle(!open)}
    >
      <PaneIcon />
    </button>
  );
}
