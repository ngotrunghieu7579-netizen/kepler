// The Mac's panel windows: parts of the page that float on glass of their own. The page opens each
// one empty and draws into it (components/GlassPanel.tsx); main gives it glass and puts it in place.

export const PANELS = [
  "memento-search",
  "memento-settings",
  "memento-toast",
  "memento-update",
  "memento-start",
] as const;
export type PanelName = (typeof PANELS)[number];

/** The corner of each floating panel, in points: its glass and its page are cut the same. */
export const PANEL_RADIUS: Record<PanelName, number> = {
  "memento-search": 20,
  // A window with a frame of its own: macOS rounds it.
  "memento-settings": 0,
  "memento-toast": 14,
  "memento-update": 14,
  "memento-start": 16,
};

export const isPanelName = (name: unknown): name is PanelName =>
  (PANELS as readonly unknown[]).includes(name);

export interface PanelPlace {
  name: PanelName;
  open: boolean;
  /** Takes the keyboard as it opens. A notice never does. */
  focus?: boolean;
  /** In the main page's own pixels, from its top left. None: where the window already is. */
  bounds?: { x: number; y: number; width: number; height: number };
}
