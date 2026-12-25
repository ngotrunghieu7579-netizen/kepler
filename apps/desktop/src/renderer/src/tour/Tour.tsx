// The tour ("Show me around"): five stops (three without the space: no sun, no planet), each a spotlight on one part of the window and a small
// popover beside it that says what it is. The sun, a planet and its moons (the Example planet
// when there is no project yet), search, the rail, and the status chip. It starts from the
// palette, Settings → About, or the end of first-run setup.
//
// While it shows, the rest of the window is inert (Shell.tsx) and every other action waits
// (app-state.ts). Esc ends it (useShortcuts → "escape"); ArrowLeft and ArrowRight step; Tab stays
// in the popover. Focus goes to each stop's title, and back to what had it before the tour (or to
// the title bar's search when that is gone) once the window is live again.

import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { ClearIcon } from "../components/icons";
import { ariaShortcut } from "../data/platform";
import { useSpaceScene } from "../data/queries";
import { useReducedMotion } from "../space/motion";
import { clearestPlanetId, getBodyRect, SUN } from "../space/screen-rects";
import { tourOpen, useAppState } from "../state/app-state";
import { durationMs } from "../theme/tokens";
import { ExamplePlanet } from "./ExamplePlanet";
import { Spotlight, type SpotRect, type SpotTarget, spotFor } from "./Spotlight";
import styles from "./Tour.module.css";
import { TOUR, TOUR_COPY, type TourStop } from "./tour-copy";

/** The popover's width, and its gaps to its target and the window's edges (px). */
const COACH_WIDTH = 300;
const GAP = 16;
const EDGE = 12;
/** The title bar's height (--titlebar-height) plus a gap: the popover stays under it. */
const TOP = 56;
/** How far the target may move from where the popover was placed for it before it is placed again (px). */
const DRIFT = 40;

/** The stops this tour has: without the space (no WebGL, or it stopped) only the window's chrome. */
export function tourStops(webgl: boolean): readonly TourStop[] {
  return webgl ? TOUR : TOUR.filter((s) => s.id !== "sun" && s.id !== "planet");
}

/** What each stop points at. `planet`: the first planet in scene order, or null for the Example. */
export function stopTarget(stop: TourStop, planet: string | null): SpotTarget {
  switch (stop.id) {
    case "sun":
      return { kind: "sun" };
    case "planet":
      return planet ? { kind: "planet", id: planet } : { kind: "example" };
    case "search":
      return { kind: "element", selector: `[aria-keyshortcuts="${ariaShortcut("K")}"]`, radius: 6 };
    case "rail":
      return { kind: "element", selector: 'nav[aria-label="Main"]', radius: 0 };
    case "status":
      // The chip shows only when it has something to say; else the corner it appears in: the
      // title bar's name and the chip's slot.
      return {
        kind: "element",
        selector: ["[data-activity] button", "div:has(> [data-activity])"],
        radius: 6,
      };
  }
}

interface Size {
  width: number;
  height: number;
}

/** Where the popover goes, and the corner it grows from (toward its target). */
export interface CoachPlace {
  x: number;
  y: number;
  origin: string;
}

/**
 * Puts the popover beside its target, inside the window. A body of the space (`body`: the sun, a
 * planet, the Example) gets it on the side away from the sun's centre (`sun`), left or right, so it
 * never covers the system; for the sun itself, beside the whole system (`system`) when there is
 * room, else on the roomier side. The window's chrome (search, rail, status) gets it under a short
 * target with room below, over a target low in the window, else to its right or its left. Its
 * transform origin faces the target, so it grows from it. No target: centred.
 */
export function placeCoach(
  rect: SpotRect | null,
  size: Size,
  window: Size,
  body: { sun?: { x: number; y: number } | null; system?: SpotRect | null } | null = null,
): CoachPlace {
  const { width: cw, height: ch } = size;
  const { width: W, height: H } = window;
  if (!rect) return { x: (W - cw) / 2, y: (H - ch) / 2, origin: "50% 50%" };
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const clampY = (y: number) => Math.max(TOP, Math.min(H - ch - EDGE, y));
  const clampX = (x: number) => Math.max(EDGE, Math.min(W - cw - EDGE, x));
  /** Beside `r` on one side, when it fits in the window. */
  const beside = (r: SpotRect, side: "left" | "right"): CoachPlace | null => {
    const x = side === "right" ? r.x + r.w + GAP : r.x - GAP - cw;
    if (x < EDGE || x + cw > W - EDGE) return null;
    const y = clampY(cy - ch / 2);
    const oy = Math.round(Math.max(0, Math.min(ch, cy - y)));
    return { x, y, origin: `${side === "right" ? "0" : "100%"} ${oy}px` };
  };

  if (body) {
    const sun = body.sun;
    const away: "left" | "right" =
      sun && Math.abs(cx - sun.x) > 1
        ? cx < sun.x
          ? "left"
          : "right"
        : cx < W / 2
          ? "right"
          : "left";
    const other = away === "right" ? "left" : "right";
    const around = body.system ?? null;
    const placed =
      (around && beside(around, away)) ||
      (around && beside(around, other)) ||
      beside(rect, away) ||
      beside(rect, other);
    if (placed) return placed;
  }

  let x: number;
  let y: number;
  if (rect.y + rect.h + GAP + ch < H - 8 && rect.h < 80) {
    x = cx - cw / 2;
    y = rect.y + rect.h + GAP;
  } else if (rect.y - GAP - ch > TOP && rect.y > H / 2) {
    x = cx - cw / 2;
    y = rect.y - GAP - ch;
  } else {
    const side = beside(rect, "right") ?? beside(rect, "left");
    if (side) return side;
    x = rect.x + rect.w + GAP;
    y = cy - ch / 2;
  }
  x = clampX(x);
  y = clampY(y);
  const ox = Math.max(0, Math.min(cw, cx - x));
  const oy = cy > y + ch / 2 ? "100%" : "0";
  return { x, y, origin: `${Math.round(ox)}px ${oy}` };
}

/** The target moved far enough from where the popover was placed for it to place it again. */
function drifted(was: SpotRect | null, now: SpotRect | null): boolean {
  if (!was || !now) return was !== now;
  return (
    Math.abs(was.x + was.w / 2 - (now.x + now.w / 2)) > DRIFT ||
    Math.abs(was.y + was.h / 2 - (now.y + now.h / 2)) > DRIFT ||
    Math.abs(was.w - now.w) > DRIFT ||
    Math.abs(was.h - now.h) > DRIFT
  );
}

/** The tour, when it is showing; and focus put back when it ends. Mounted once, in Shell. */
export function Tour() {
  const [state, dispatch] = useAppState();
  const open = tourOpen(state);
  // What had focus when the tour started: taken while rendering the tour's first frame, before
  // the window under it turns inert.
  const returnTo = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) returnTo.current = document.activeElement;
  wasOpen.current = open;

  const [ended, setEnded] = useState(0);
  const lastOpen = useRef(open);
  useEffect(() => {
    if (lastOpen.current && !open) setEnded((n) => n + 1);
    lastOpen.current = open;
  }, [open]);
  // The window is live again (a passive effect, after inert came off): focus goes back.
  useEffect(() => {
    if (ended === 0) return;
    const el = returnTo.current;
    returnTo.current = null;
    if (
      el instanceof HTMLElement &&
      el !== document.body &&
      el.isConnected &&
      !el.closest("[inert]")
    ) {
      el.focus();
      if (document.activeElement === el) return;
    }
    dispatch({ type: "focusSearch" });
  }, [ended, dispatch]);

  if (!open) return null;
  return <TourShown stop={state.tour ?? 0} webgl={state.webgl} />;
}

function TourShown({ stop, webgl }: { stop: number; webgl: boolean }) {
  const [, dispatch] = useAppState();
  const reduced = useReducedMotion();
  const scene = useSpaceScene();
  const planets = scene.data?.planets;
  // Without the space only the chrome's stops: the count and Done follow this list.
  const stops = tourStops(webgl);
  const total = stops.length;
  const at = Math.min(stop, total - 1);
  // The clearest planet when the stop opens, kept for the stop so the spotlight doesn't hop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: picked again per stop on purpose
  const firstPlanet = useMemo(
    () => clearestPlanetId() ?? planets?.[0]?.projectId ?? null,
    [at, planets],
  );
  // No project yet: the Example planet stands in, only while the tour shows.
  const example = webgl && planets !== undefined && planets.length === 0;

  // The stop on screen: it trails `at` by the text's fade (--dur-fast), so the words change while
  // hidden.
  const [shownAt, setShown] = useState(at);
  const shown = Math.min(shownAt, total - 1);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (at === shown) return;
    if (reduced) {
      setShown(at);
      return;
    }
    setLeaving(true);
    const t = setTimeout(() => {
      setShown(at);
      setLeaving(false);
    }, durationMs("dur-fast"));
    return () => clearTimeout(t);
  }, [at, shown, reduced]);

  const current = stops[shown] as TourStop;
  const last = shown === total - 1;
  const text =
    current.id === "planet" && example ? (current.exampleText ?? current.text) : current.text;
  const target = stopTarget(current, firstPlanet);
  const isBody = current.id === "sun" || current.id === "planet";

  // Each stop's title takes focus, so a screen reader reads where the tour is.
  const heading = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new stop is a reason to focus
  useEffect(() => {
    heading.current?.focus();
  }, [shown]);

  // The popover is placed once per stop, before it is painted, from where its target is; again
  // when the window is resized, or when the target has moved well away from where it was placed
  // for (a planet going round, the Example coming in). Its size is measured then, never per frame.
  const coach = useRef<HTMLDivElement>(null);
  const size = useRef<Size | null>(null);
  const placedFor = useRef<SpotRect | null>(null);
  const place = (rect: SpotRect | null) => {
    const el = coach.current;
    if (!el) return;
    if (!size.current)
      size.current = { width: el.offsetWidth || COACH_WIDTH, height: el.offsetHeight || 150 };
    const sun = webgl ? getBodyRect(SUN) : null;
    const spot = placeCoach(
      rect,
      size.current,
      { width: window.innerWidth, height: window.innerHeight },
      isBody
        ? {
            sun,
            system: current.id === "sun" ? spotFor({ kind: "planets" }, webgl) : null,
          }
        : null,
    );
    el.style.left = `${Math.round(spot.x)}px`;
    el.style.top = `${Math.round(spot.y)}px`;
    el.style.transformOrigin = spot.origin;
    placedFor.current = rect;
  };
  const latestPlace = useRef({ place, target, webgl });
  latestPlace.current = { place, target, webgl };
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again for each stop and target
  useLayoutEffect(() => {
    size.current = null;
    place(spotFor(target, webgl));
  }, [shown, firstPlanet, webgl, example]);
  useEffect(() => {
    const onResize = () => {
      const { place: again, target: t, webgl: b } = latestPlace.current;
      size.current = null;
      again(spotFor(t, b));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const onFrame = (_rect: SpotRect | null, goal: SpotRect | null) => {
    if (drifted(placedFor.current, goal)) place(goal);
  };

  const go = (to: number) => {
    if (to >= total) dispatch({ type: "endTour" });
    else if (to >= 0) dispatch({ type: "tourStep", to });
  };

  // Next, Back and the arrow keys step; not while the text is changing (a quick double-click or a
  // held key would skip a stop).
  // With reduced motion there is no fade to wait for: a step also holds the next for as long as
  // the fade would have taken.
  const moving = useRef(false);
  moving.current = leaving || at !== shown;
  const lastStep = useRef(0);
  const step = (to: number) => {
    const now = performance.now();
    if (moving.current || now - lastStep.current < durationMs("dur-fast")) return;
    moving.current = true;
    lastStep.current = now;
    go(to);
  };
  const latest = useRef({ at, step });
  latest.current = { at, step };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (event.repeat) return;
      const { at: now, step: move } = latest.current;
      if (event.key === "ArrowRight") move(now + 1);
      else if (now > 0) move(now - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tab and Shift+Tab go round the popover's buttons only.
  const trap = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const buttons = [...(coach.current?.querySelectorAll("button") ?? [])];
    if (buttons.length === 0) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      index < 0
        ? event.shiftKey
          ? buttons.length - 1
          : 0
        : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const titleId = useId();
  const textId = useId();
  return (
    // A press outside the popover does nothing, and never takes focus off the stop's title.
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps focus where it is
    <div
      className={styles.layer}
      data-tour=""
      onMouseDown={(event) => {
        if (!coach.current?.contains(event.target as Node)) event.preventDefault();
      }}
    >
      {example && <ExamplePlanet />}
      <Spotlight target={target} bodies={webgl} onFrame={onFrame} />
      <div
        ref={coach}
        className={styles.coach}
        data-stepped={shown > 0 || undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        onKeyDown={trap}
      >
        <div className={styles.body} data-out={leaving ? "" : undefined}>
          <h2 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>
            {current.title}
          </h2>
          <p id={textId} className={styles.text}>
            {text}
          </p>
        </div>
        <div className={styles.row}>
          <span className={styles.count}>{TOUR_COPY.count(shown + 1, total)}</span>
          {shown > 0 && (
            <button type="button" className={controls.button} onClick={() => step(at - 1)}>
              {TOUR_COPY.back}
            </button>
          )}
          <button type="button" className={controls.primary} onClick={() => step(at + 1)}>
            {last ? TOUR_COPY.done : TOUR_COPY.next}
          </button>
        </div>
        <button
          type="button"
          className={`${controls.icon} ${styles.close}`}
          aria-label={TOUR_COPY.close}
          onClick={() => dispatch({ type: "endTour" })}
        >
          <ClearIcon />
        </button>
      </div>
    </div>
  );
}
