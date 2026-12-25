import { useState } from "react";
import { currentPlatform } from "../data/platform";

/**
 * Which way a tab or section change went, from the place of the current one in its strip: a page
 * comes in from the side the user moved to (glass-motion.css: [data-from]). Only Mac uses it.
 */
export function useTravel(index: number): "back" | undefined {
  const [seen, setSeen] = useState({ index, back: false });
  if (seen.index !== index) setSeen({ index, back: index < seen.index });
  return currentPlatform() === "darwin" && seen.back ? "back" : undefined;
}

/** True once `value` has been changed on Mac: what a page opens with doesn't animate, a toggle does. */
export function useToggled(value: unknown): true | undefined {
  const [first] = useState(value);
  const [toggled, setToggled] = useState(false);
  if (!toggled && value !== first) setToggled(true);
  return (toggled && currentPlatform() === "darwin") || undefined;
}
