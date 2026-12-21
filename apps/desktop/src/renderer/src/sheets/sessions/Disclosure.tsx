import { ChevronIcon } from "../../components/icons";
import styles from "./Disclosure.module.css";
import { subagentLabel } from "./families";

export function Disclosure({
  count,
  open,
  toggle,
  tree = false,
}: {
  count: number;
  open: boolean;
  toggle: () => void;
  tree?: boolean;
}) {
  if (!count) return <span aria-hidden="true" className={styles.space} />;
  return (
    <button
      className={styles.toggle}
      type="button"
      tabIndex={tree ? -1 : 0}
      aria-label={subagentLabel(count)}
      title={subagentLabel(count)}
      aria-expanded={open}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        toggle();
      }}
    >
      <ChevronIcon />
    </button>
  );
}
