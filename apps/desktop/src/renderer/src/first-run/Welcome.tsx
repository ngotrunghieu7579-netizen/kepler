// First run's welcome: the whole window over the live space, the space dimmed by a spotlight that
// cuts out what each beat is about (the sun, the planets, one planet and its moons). The text sits
// in a column on the left; the camera frames the system to its right (SpaceCanvas, `welcome`).
//
// The beats step on by themselves every few seconds, with a thin line filling under the active
// one; hovering the list or moving focus into it holds them. With reduced motion they never step
// on their own and there is no line. Without WebGL there is no spotlight: the dim covers the
// window and the beats are just text.
import { type ReactNode, useEffect, useRef, useState } from "react";
import controls from "../components/controls.module.css";

import { useReducedMotion } from "../space/motion";

import { Spotlight, type SpotTarget } from "../tour/Spotlight";
import styles from "./FirstRun.module.css";
import { BEATS, FIRST_RUN_COPY, WELCOME_COPY } from "./first-run-copy";

/** How long each beat shows before the next, in ms. */
export const BEAT_MS = 4200;

const frame = (cb: (t: number) => void): number =>
  typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame(cb)
    : (setTimeout(() => cb(performance.now()), 16) as unknown as number);
const cancelFrame = (id: number) =>
  typeof window.cancelAnimationFrame === "function"
    ? window.cancelAnimationFrame(id)
    : clearTimeout(id);

/** What the spotlight shows for a beat. `example`: the space has no planet yet. */
export function beatTarget(
  beat: number,
  { webgl, example, firstPlanet }: { webgl: boolean; example: boolean; firstPlanet: string | null },
): SpotTarget | null {
  if (!webgl) return null;
  if (beat === 0) return { kind: "sun" };
  if (example) return { kind: "example" };
  if (beat === 1 || !firstPlanet) return { kind: "planets" };
  return { kind: "planet", id: firstPlanet };
}

export function Welcome({
  titleId,
  leaving,
  saving,
  failure,
  onStart,
  onSkip,
}: {
  webgl: boolean;
  titleId: string;
  /** Get started was pressed: the text fades out before the card comes in. */
  leaving: boolean;
  saving: boolean;
  /** When recording setup failed: shown instead of the buttons. */
  failure: ReactNode;
  onStart(): void;
  onSkip(): void;
}) {
  const reduced = useReducedMotion();
  const [beat, setBeat] = useState(0);
  // The heading takes focus when the welcome shows, so a screen reader starts there.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  // The timer line under the active beat, written each frame; held while the list is hovered or
  // has focus. Each new beat starts it from zero. The beats play once: on the last one (the
  // moons) they stop for good, and a beat picked after that stays put.
  const fill = useRef<HTMLSpanElement>(null);
  const hovered = useRef(false);
  const focused = useRef(false);
  const last = BEATS.length - 1;
  const played = useRef(false);
  if (beat === last) played.current = true;
  const auto = !reduced && !played.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new beat starts the line again
  useEffect(() => {
    if (!auto) return;
    let id = 0;
    let elapsed = 0;
    let then = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - then));
      then = now;
      if (!hovered.current && !focused.current) elapsed += dt;
      const p = Math.min(1, elapsed / BEAT_MS);
      fill.current?.style.setProperty("transform", `scaleX(${p})`);
      if (p >= 1) {
        setBeat((b) => Math.min(b + 1, last));
        return;
      }
      id = frame(step);
    };
    id = frame(step);
    return () => cancelFrame(id);
  }, [beat, auto]);

  return (
    <div className={styles.welcomeLayer} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <Spotlight target={null} bodies={false} className={styles.veil} />
      <div className={styles.welcome} data-leave={leaving ? "" : undefined}>
        {/* The one h1 while setup shows: everything under it is inert. */}
        <h1 id={titleId} ref={heading} className={`${styles.title} ${styles.hero}`} tabIndex={-1}>
          {WELCOME_COPY.title}
        </h1>
        <p className={styles.sub}>{WELCOME_COPY.sub}</p>
        <ol
          className={styles.beats}
          aria-label={WELCOME_COPY.beatsLabel}
          onPointerEnter={() => {
            hovered.current = true;
          }}
          onPointerLeave={() => {
            hovered.current = false;
          }}
          onFocus={() => {
            focused.current = true;
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              focused.current = false;
          }}
        >
          {BEATS.map((b, i) => (
            <li key={b.id}>
              <button
                type="button"
                className={styles.beat}
                aria-current={i === beat ? "step" : undefined}
                onClick={() => setBeat(i)}
              >
                <span className={styles.dot} aria-hidden="true" />
                <span className={styles.beatTitle}>{b.title}</span>
                <span className={styles.beatText}>
                  <span>{b.text}</span>
                </span>
                {i === beat && auto && (
                  <span className={styles.timer} aria-hidden="true">
                    <span ref={fill} className={styles.fill} />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
        {failure ?? (
          <div className={styles.welcomeActions}>
            <button
              type="button"
              className={`${controls.primary} ${styles.large}`}
              data-primary
              aria-disabled={saving || leaving || undefined}
              onClick={() => {
                if (!saving && !leaving) onStart();
              }}
            >
              {WELCOME_COPY.start}
            </button>
            <button
              type="button"
              className={controls.button}
              aria-disabled={saving || leaving || undefined}
              onClick={() => {
                if (!saving && !leaving) onSkip();
              }}
            >
              {FIRST_RUN_COPY.skip}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
