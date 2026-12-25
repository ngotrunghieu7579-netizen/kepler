import { currentPlatform } from "../data/platform";
import { useLinger } from "./useLinger";

/** Keep only the presentation during a Mac menu exit. Listeners, focus and
 * aria-expanded follow the live value. Closing content must be inert. Reduce
 * Motion keeps the fade and drops the movement (glass-motion.css). */
export function useMenuPresence<T>(value: T | null) {
  const mac = currentPlatform() === "darwin";
  const shown = useLinger(mac ? value : null, 100);
  return mac ? shown : value;
}
