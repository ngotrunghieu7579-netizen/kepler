import { useSyncExternalStore } from "react";
import { currentPlatform } from "../data/platform";

// A Mac display preference. Keep the actual project colour intact for other clients.
const key = (id: string) => `kepler.showIconColor.${id}`;
const listeners = new Set<() => void>();
const session = new Map<string, boolean>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function showsProjectIconColor(id: string) {
  if (currentPlatform() !== "darwin") return true;
  if (!id) return false;
  const fallback = session.get(id);
  if (fallback !== undefined) return fallback;
  try {
    return localStorage.getItem(key(id)) === "1";
  } catch {
    return false;
  }
}

export function setProjectIconColorShown(id: string, shown: boolean) {
  if (!id || currentPlatform() !== "darwin") return;
  try {
    if (shown) localStorage.setItem(key(id), "1");
    else localStorage.removeItem(key(id));
    session.delete(id);
  } catch {
    session.set(id, shown);
  }
  for (const listener of listeners) listener();
}

export function useProjectIconColor(id?: string) {
  return useSyncExternalStore(subscribe, () => showsProjectIconColor(id ?? ""));
}
