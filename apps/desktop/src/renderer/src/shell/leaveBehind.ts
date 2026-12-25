import { currentPlatform } from "../data/platform";

const LEAVE_MS = 100;

/**
 * Let a dialog fade away on Mac after it has closed. Call it as the dialog unmounts, while it is
 * still on the page. The dialog itself goes at once and focus returns at once: what fades is an
 * inert copy, which nothing can reach (glass-motion.css: [data-left-behind]).
 */
export function leaveBehind(node: HTMLElement | null) {
  if (currentPlatform() !== "darwin" || !node?.isConnected) return;
  // A copy of these starts blank, which would flash.
  if (node.querySelector("canvas, video, iframe, embed, object")) return;
  const layer = node.matches("dialog");
  const box = node.getBoundingClientRect();
  // The layout can hang on [open], which the copy does not have.
  const { display, flexDirection } = getComputedStyle(node);
  const copy = node.cloneNode(true) as HTMLElement;
  // What was typed and how far it was scrolled are not part of the markup.
  const from = node.querySelectorAll<HTMLElement>("*");
  const scrolled: [HTMLElement, number][] = [[copy, node.scrollTop]];
  copy.querySelectorAll<HTMLElement>("*").forEach((el, i) => {
    const live = from[i];
    if (!live) return;
    if (
      (el instanceof HTMLInputElement && live instanceof HTMLInputElement) ||
      (el instanceof HTMLTextAreaElement && live instanceof HTMLTextAreaElement) ||
      (el instanceof HTMLSelectElement && live instanceof HTMLSelectElement)
    )
      el.value = live.value;
    if (el instanceof HTMLInputElement && live instanceof HTMLInputElement)
      el.checked = live.checked;
    if (live.scrollTop) scrolled.push([el, live.scrollTop]);
    el.removeAttribute("id");
  });
  copy.removeAttribute("id");
  copy.removeAttribute("open");
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  // Shortcuts look for an open modal, and this isn't one any more.
  for (const el of [copy, ...copy.querySelectorAll("[aria-modal]")])
    el.removeAttribute("aria-modal");
  copy.setAttribute("data-left-behind", "");
  if (layer) {
    copy.setAttribute("popover", "manual");
    Object.assign(copy.style, {
      display,
      flexDirection,
      inset: "auto",
      margin: "0",
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }
  queueMicrotask(() => {
    // Still there: React's development check unmounted and mounted it again.
    if (node.isConnected) return;
    document.body.append(copy);
    if (layer) copy.showPopover();
    for (const [el, top] of scrolled) el.scrollTop = top;
    // Count from the first frame that shows it. The page behind can take a while to render.
    requestAnimationFrame(() => setTimeout(() => copy.remove(), LEAVE_MS));
  });
}
