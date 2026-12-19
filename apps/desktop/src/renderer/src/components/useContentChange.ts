import { type RefObject, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "../shell/useLinger";

// Changing content should never move the control that owns focus or reset a reader's
// scroll state. Only animate a change of identity, not background refreshes or typing.
export function useContentChange<T extends HTMLElement>(
  ref: RefObject<T | null>,
  identity: string | null | undefined,
) {
  const previous = useRef(identity);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => () => running.current?.cancel(), []);
  useLayoutEffect(() => {
    const node = ref.current;
    const old = previous.current;
    previous.current = identity;
    if (!node || old === identity || !node.animate) return;
    const current = running.current;
    // Repeated arrows replace the text immediately. Never flash back to the start
    // of the fade when a prior transition is still playing.
    const opacity = current?.playState === "running" ? getComputedStyle(node).opacity : "0.72";
    current?.cancel();
    if (identity == null || old == null || document.documentElement.hasAttribute("data-resizing"))
      return;
    const style = getComputedStyle(node);
    const duration = Number.parseFloat(style.getPropertyValue("--dur-switch"));
    if (!duration) return;
    running.current = node.animate(
      [{ opacity: reducedMotion() ? "0.9" : opacity }, { opacity: 1 }],
      {
        duration,
        easing: style.getPropertyValue("--settle").trim(),
      },
    );
  }, [identity, ref]);
}
