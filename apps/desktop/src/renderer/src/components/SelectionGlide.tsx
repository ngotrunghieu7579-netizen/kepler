import { useLayoutEffect, useRef } from "react";
import { currentPlatform } from "../data/platform";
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

type Bounds = readonly [left: number, top: number, width: number, height: number];

// Allow gaps between neighbouring segments, but never sweep across another row or tab.
export function adjacent(a: Bounds, b: Bounds) {
  const horizontal = Math.max(a[0] - b[0] - b[2], b[0] - a[0] - a[2]);
  const vertical = Math.max(a[1] - b[1] - b[3], b[1] - a[1] - a[3]);
  return (horizontal < 0 && vertical <= 12) || (vertical < 0 && horizontal <= 12);
}

type Axis = ReturnType<typeof spring>;
function at(position: number): Axis {
  return { position, speed: 0 };
}

const selection =
  '[data-glide-to],[data-current],button[aria-current="page"],[aria-selected="true"],button[role="radio"][aria-checked="true"],button[aria-pressed="true"]:not([data-side])';

/** A temporary background behind the real controls. Labels, focus and hit areas never move. */
export function SelectionGlide({
  shape = "pill",
}: {
  shape?: "pill" | "row" | "setting" | "result" | "list";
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
    const next = host.querySelector<HTMLElement>(selection);
    const previous = last.current;
    last.current = next;
    if (previous === next) return;
    const running = flight.current;
    running?.stop();
    if (!previous?.isConnected || !next || reducedMotion()) return;
    const mac = currentPlatform() === "darwin";
    const contrast = mac ? window.matchMedia("(prefers-contrast: more)") : null;
    if (
      contrast?.matches ||
      window.matchMedia("(forced-colors: active)").matches ||
      document.documentElement.hasAttribute("data-resizing")
    )
      return;
    const root = host.getBoundingClientRect();
    const bounds = (row: HTMLElement) => {
      const b = row.getBoundingClientRect();
      // A Mac tab is still springing back from the press: measure it at its resting size.
      const pressed = mac ? Number.parseFloat(getComputedStyle(row).scale) || 1 : 1;
      const width = b.width / pressed;
      const height = b.height / pressed;
      return [
        b.left - (width - b.width) / 2 - root.left + host.scrollLeft - host.clientLeft,
        b.top - (height - b.height) / 2 - root.top + host.scrollTop - host.clientTop,
        width,
        height,
      ] as const;
    };
    const from = bounds(previous),
      to = bounds(next);
    if (!from[2] || !to[2] || !from[3] || !to[3]) return;
    // Distant Mac selections appear in place. Animate the plate only, never its label.
    const materialize = mac && !adjacent(from, to);
    if (!materialize && Math.abs(from[1] - to[1]) > Math.min(root.height, 260)) return;
    const axes = materialize ? to.map(at) : (running?.axes ?? from.map(at));
    let frame = 0;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let clock = performance.now();
    const stop = () => {
      cancelAnimationFrame(frame);
      if (mac) window.removeEventListener("resize", stop);
      el.hidden = true;
      if (shape === "list") {
        // The row's own fill takes over in this frame. Left to its transition it would fade up
        // from nothing, and the selection would blink as the plate lands.
        next.style.transition = "none";
        next.removeAttribute("data-gliding");
        void getComputedStyle(next).backgroundColor;
        next.style.transition = "";
      } else next.removeAttribute("data-gliding");
      flight.current = null;
    };
    const draw = () => {
      const [x, y, w, h] = axes.map((axis) => axis.position);
      el.style.transform = `translate3d(${x}px,${y}px,0) scale(${(w ?? 0) / to[2]},${(h ?? 0) / to[3]})`;
    };
    const materializeAt = (progress: number) => {
      const inset = (1 - progress) ** 3 * 0.04;
      el.style.transform = `translate3d(${to[0] + to[2] * inset}px,${to[1] + to[3] * inset}px,0) scale(${1 - 2 * inset})`;
    };
    const start = clock;
    const tick = (now: number) => {
      if (
        preference.matches ||
        contrast?.matches ||
        document.documentElement.hasAttribute("data-resizing")
      ) {
        stop();
        return;
      }
      const dt = Math.max(0, (now - clock) / 1000);
      clock = now;
      if (materialize) {
        const progress = Math.max(0, (now - start) / 160);
        if (progress >= 1) {
          stop();
          return;
        }
        materializeAt(progress);
        frame = requestAnimationFrame(tick);
        return;
      }
      let done = true;
      to.forEach((goal, i) => {
        const axis = axes[i];
        if (!axis) return;
        const value = spring(axis.position, axis.speed, goal, dt);
        axes[i] = value;
        if (Math.abs(goal - value.position) > 0.18 || Math.abs(value.speed) > 5) done = false;
      });
      if (done) {
        stop();
        return;
      }
      draw();
      frame = requestAnimationFrame(tick);
    };
    // A window resize can reflow the target into a different row.
    if (mac) window.addEventListener("resize", stop);
    flight.current = { axes, stop };
    el.style.width = `${to[2]}px`;
    el.style.height = `${to[3]}px`;
    if (shape === "list") el.style.borderRadius = getComputedStyle(next).borderRadius;
    if (materialize) materializeAt(0);
    else draw();
    next.setAttribute("data-gliding", "");
    el.hidden = false;
    frame = requestAnimationFrame(tick);
  });
  return <span aria-hidden="true" data-selection-glide={shape} hidden ref={plate} />;
}

/**
 * The same plate for a list of rows, on Mac: Sessions, Handoffs, Skills, memories, documents. Put
 * it last inside the box that scrolls with the rows. Where the fill is on a wrapper and not on the
 * selected control itself, mark that wrapper with data-glide-to.
 */
export function ListGlide() {
  return currentPlatform() === "darwin" ? <SelectionGlide shape="list" /> : null;
}
