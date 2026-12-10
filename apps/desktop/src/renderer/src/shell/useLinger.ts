import { useEffect, useState } from "react";

/** The user asked Windows for less animation, or there is no way to ask (tests). */
export function reducedMotion(): boolean {
  return (
    typeof window.matchMedia !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** No way to ask how much motion is wanted (tests): then nothing lingers. */
function noMotionQuery(): boolean {
  return typeof window.matchMedia !== "function";
}

/**
 * `value`, but when it turns null the last value stays for `ms` more, so what is closing can fold
 * or fade away on screen instead of vanishing. The state itself changes at once: callers mark the
 * lingering content `inert`. Reduced motion still lingers: it keeps the fades (base.css).
 */
export function useLinger<T>(value: T | null, ms: number): T | null {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);

  useEffect(() => {
    if (value !== null || last === null) return;
    if (noMotionQuery()) {
      setLast(null);
      return;
    }
    const timer = setTimeout(() => setLast(null), ms);
    return () => clearTimeout(timer);
  }, [value, last, ms]);

  return value ?? last;
}
