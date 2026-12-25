import { type ReactNode, useState } from "react";
import { currentPlatform } from "../data/platform";
import { useLinger } from "../shell/useLinger";

/** The --dur token: how long the section takes to fold before it leaves the page. */
const FOLD_MS = 240;

/**
 * A section under its header. On Mac it folds open and closed (glass-motion.css: [data-collapse])
 * and leaves the page once folded. What is closing is inert at once. It never animates as the
 * page first appears. `still` cuts instead, for a list too long to lay out on every frame.
 * On Windows this is the plain condition.
 */
export function Collapse({
  open,
  still = false,
  children,
}: {
  open: boolean;
  still?: boolean;
  children: ReactNode;
}) {
  const mac = currentPlatform() === "darwin";
  const [first] = useState(open);
  const [moved, setMoved] = useState(false);
  if (!moved && open !== first) setMoved(true);
  const present = useLinger(mac && open ? true : null, FOLD_MS);
  if (!mac || still) return open ? children : null;
  if (!present) return null;
  return (
    <div
      data-collapse={open ? "open" : "closed"}
      data-moved={moved || undefined}
      inert={!open || undefined}
    >
      <div>{children}</div>
    </div>
  );
}
