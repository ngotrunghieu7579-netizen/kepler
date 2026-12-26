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
