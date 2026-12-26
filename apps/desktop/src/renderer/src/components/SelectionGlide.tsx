import { useLayoutEffect, useRef } from "react";
import { reducedMotion } from "../shell/useLinger";

// Exact critically damped solution. Speed is in pixels/second. Changing the destination
// preserves both the position and velocity of the last frame, even on keyboard auto-repeat.
export function spring(position: number, speed: number, target: number, seconds: number) {
  const omega = 30;
  const offset = position - target;
  const slope = speed + omega * offset;
  const decay = Math.exp(-omega * seconds);
  return {
    position: target + (offset + slope * seconds) * decay,
    speed: (speed - omega * slope * seconds) * decay,
  };
}

type Axis = ReturnType<typeof spring>;
function at(position: number): Axis {
  return { position, speed: 0 };
}

const selection =
  '[data-current],button[aria-current="page"],[aria-selected="true"],button[role="radio"][aria-checked="true"],button[aria-pressed="true"]:not([data-side])';

/** A temporary background behind the real controls. Labels, focus and hit areas never move. */
export function SelectionGlide({
  shape = "pill",
}: {
  shape?: "pill" | "row" | "setting" | "result";
}) {
  const plate = useRef<HTMLSpanElement>(null);
  const last = useRef<HTMLElement | null>(null);
  const flight = useRef<{ axes: Axis[]; stop: () => void } | null>(null);
  useLayoutEffect(() => () => flight.current?.stop(), []);
  // Read geometry only when a different item becomes active, never on a frame or hover.
  useLayoutEffect(() => {
    const el = plate.current;
    const host = el?.parentElement;
    if (!host || !el) return;
    // Its own window's frames: a Mac's Settings moves on while the main window is hidden.
    const page = el.ownerDocument;
    const view = page.defaultView ?? window;
    const next = host.querySelector<HTMLElement>(selection);
    const previous = last.current;
    last.current = next;
    if (previous === next) return;
    const running = flight.current;
    running?.stop();
    if (
      !previous?.isConnected ||
      !next ||
      reducedMotion() ||
      window.matchMedia("(forced-colors: active)").matches ||
      page.documentElement.hasAttribute("data-resizing")
    )
      return;
    const root = host.getBoundingClientRect();
    const bounds = (row: HTMLElement) => {
      const b = row.getBoundingClientRect();
      return [
        b.left - root.left + host.scrollLeft - host.clientLeft,
        b.top - root.top + host.scrollTop - host.clientTop,
        b.width,
        b.height,
      ] as const;
    };
    const from = bounds(previous),
      to = bounds(next);
    // Do not fly across unrelated groups or invisible rows.
    if (
      !from[2] ||
      !to[2] ||
      !from[3] ||
      !to[3] ||
      Math.abs(from[1] - to[1]) > Math.min(root.height, 260)
    )
      return;
    const axes = running?.axes ?? from.map(at);
    let frame = 0;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let clock = view.performance.now();
    const stop = () => {
      view.cancelAnimationFrame(frame);
      el.hidden = true;
      next.removeAttribute("data-gliding");
      flight.current = null;
    };
    const draw = () => {
      const [x, y, w, h] = axes.map((axis) => axis.position);
      el.style.transform = `translate3d(${x}px,${y}px,0) scale(${(w ?? 0) / to[2]},${(h ?? 0) / to[3]})`;
    };
    function tick(now: number) {
      const dt = Math.max(0, (now - clock) / 1000);
      clock = now;
      let done = true;
      to.forEach((goal, i) => {
        const axis = axes[i];
        if (!axis) return;
        const value = spring(axis.position, axis.speed, goal, dt);
        axes[i] = value;
        if (Math.abs(goal - value.position) > 0.18 || Math.abs(value.speed) > 5) done = false;
      });
      if (done || preference.matches || page.documentElement.hasAttribute("data-resizing")) {
        stop();
        return;
      }
      draw();
      frame = view.requestAnimationFrame(tick);
    }
    flight.current = { axes, stop };
    el.style.width = `${to[2]}px`;
    el.style.height = `${to[3]}px`;
    draw();
    next.setAttribute("data-gliding", "");
    el.hidden = false;
    frame = view.requestAnimationFrame(tick);
  });
  return <span aria-hidden="true" data-selection-glide={shape} hidden ref={plate} />;
}
