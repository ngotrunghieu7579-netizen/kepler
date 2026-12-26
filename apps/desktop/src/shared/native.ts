// What the page and the main process say to each other about the Mac's own menus and alerts.

export type MenuRow =
  | { type: "separator" }
  | { label: string; submenu: MenuRow[] }
  | { id: string; label: string; enabled: boolean; checked?: boolean; radio?: boolean };

/** A point in a page's own pixels, and the panel window it is in (none: the main window). */
export interface MenuPoint {
  x: number;
  y: number;
  panel?: string;
}

export interface MenuRequest {
  items: MenuRow[];
  at: MenuPoint;
}

export interface AlertRequest {
  message: string;
  detail?: string;
  /** The last one is the safe answer: Return and Escape both give it. */
  buttons: string[];
  /** Something that can't be taken back: the alert shows the warning symbol. */
  warning?: boolean;
  panel?: string;
}

/** What the Mac menu bar asks the page to do: the key of the same shortcut. */
export type MenuCommand = "," | "n" | "k" | "z";

export type SystemColors = Record<
  "light" | "dark",
  { accent: string; green: string; orange: string; red: string }
>;

/** Geometry in page pixels. An echoed revision prevents a delayed render overwriting fresh typing. */
export type SearchRequest = { id: string; panel?: string } & (
  | { remove: true }
  | {
      x: number;
      y: number;
      width: number;
      height: number;
      value: string;
      placeholder: string;
      label: string;
      focus?: boolean;
      select?: boolean;
      arrows?: boolean;
      activeResult?: string;
      revision: number;
    }
);

export interface SearchEvent {
  id: string;
  type: "change" | "key" | "focus" | "blur";
  value: string;
  revision: number;
  key?: string;
  shift?: boolean;
  meta?: boolean;
  alt?: boolean;
  ctrl?: boolean;
}
