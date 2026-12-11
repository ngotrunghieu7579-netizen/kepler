// The wheel over the space zooms it, over the canvas and over the names and lists laid on it
// alike (SP-23). The one exception: a list that scrolls (the legend, marked `data-scrolls`) and
// has more to show takes the wheel itself.

/** Whether a wheel over `target` belongs to a scrolling list under it, not to the zoom. */
export function wheelScrollsList(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-scrolls]") : null;
  return el !== null && el.scrollHeight > el.clientHeight;
}
