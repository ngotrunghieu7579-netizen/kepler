import { ActionMenu, choices } from "./ActionMenu";
import { DisplayIcon } from "./icons";
import styles from "./ViewOptions.module.css";

export function SortMenu<T extends string>({
  name,
  value,
  change,
  options,
}: {
  name: string;
  value: T;
  change: (next: T) => void;
  options: { label: string; value: T }[];
}) {
  return (
    <ActionMenu
      name={name}
      className={styles.sort}
      icon={<DisplayIcon />}
      entries={choices(value, change, options)}
    />
  );
}
