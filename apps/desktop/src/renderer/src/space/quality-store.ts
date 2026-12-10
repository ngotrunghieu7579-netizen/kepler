// The quality setting and the tier Auto picked, shared by the space (which draws with them and
// measures) and Settings (which sets one and shows the other). A small store rather than app
// state: this is not "what is open on screen", and a reducer would need the async read in it.
// The setting is the stored one; the picked tier is never stored: every session starts at high.
import { useSyncExternalStore } from "react";
import { effectiveTier, type QualitySetting, type Tier } from "./quality";

export interface QualityState {
  /** The stored setting, or null until it has been read. */
  setting: QualitySetting | null;
  /** The tier Auto picked this session. */
  picked: Tier;
}

const INITIAL: QualityState = { setting: null, picked: "high" };

let state = INITIAL;
/** Bumped by every write, so a read that was already in flight doesn't overwrite a newer pick. */
let writes = 0;
const listeners = new Set<() => void>();

function update(next: QualityState): void {
  if (next.setting === state.setting && next.picked === state.picked) return;
  state = next;
  for (const l of listeners) l();
}

export const quality = {
  get: (): QualityState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** A setting just saved (or picked): in effect at once. */
  setSetting(setting: QualitySetting): void {
    writes++;
    update({ ...state, setting });
  },
  /** Auto stepped down. */
  setPicked(picked: Tier): void {
    update({ ...state, picked });
  },
  /** Reads the stored setting. A failed read leaves it as it was: the space then draws as Auto. */
  async load(): Promise<void> {
    const before = writes;
    try {
      const setting = await window.kepler.getGraphicsQuality();
      if (writes === before) update({ ...state, setting });
    } catch {}
  },
  /** Back to a new session. Tests only. */
  reset(): void {
    writes++;
    update(INITIAL);
  },
};

export function useQuality(): QualityState {
  return useSyncExternalStore(quality.subscribe, quality.get);
}

/** The tier in effect. Until the setting has been read the space draws as Auto does. */
export function useEffectiveTier(): Tier {
  const { setting, picked } = useQuality();
  return effectiveTier(setting ?? "auto", picked);
}
