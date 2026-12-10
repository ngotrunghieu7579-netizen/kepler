import { useId } from "react";

/**
 * The app's mark, "Eclipse": a cool world in front of the Photosphere sun, leaving a lit
 * crescent. The same drawing as the app icon (apps/desktop/build/icon.svg and icon-small.svg),
 * coloured from the tokens. At 24 px and below it uses the small drawing: a heavier edge, a
 * thicker crescent, no halo. Decorative: the name always sits beside it.
 */
export function Logo({ size = 20 }: { size?: number }) {
  // useId gives characters such as ":" or "«", which break url(#…) references.
  const id = `logo${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const sun = `${id}-sun`;
  const night = `${id}-night`;
  const halo = `${id}-halo`;
  const small = size <= 24;
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" focusable="false" aria-hidden="true">
      <defs>
        <radialGradient id={sun} cx="0.5" cy="0.5" r="0.5" fx="0.64" fy="0.36">
          <stop offset="0" style={{ stopColor: "var(--sun)" }} />
          <stop offset="0.45" style={{ stopColor: "var(--sun-bright)" }} />
          <stop offset="0.75" style={{ stopColor: "var(--sun-mid)" }} />
          <stop offset="0.92" style={{ stopColor: "var(--sun-limb)" }} />
          <stop offset="1" style={{ stopColor: "var(--sun-edge)" }} />
        </radialGradient>
        <radialGradient id={night} cx="0.78" cy="0.22" r="0.8">
          <stop offset="0" style={{ stopColor: "var(--ramp-slate-blue-dark)" }} />
          <stop offset="0.45" style={{ stopColor: "var(--sheet)" }} />
          <stop offset="1" style={{ stopColor: "var(--panel)" }} />
        </radialGradient>
        <radialGradient id={halo} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0.8" style={{ stopColor: "var(--sun-halo)" }} />
          <stop offset="1" style={{ stopColor: "var(--sun-halo)", stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      {small ? (
        <>
          <rect
            x="10"
            y="10"
            width="236"
            height="236"
            rx="52"
            style={{ fill: "var(--sheet)", stroke: "var(--hairline)" }}
            strokeWidth="8"
          />
          <circle cx="128" cy="128" r="92" fill={`url(#${sun})`} />
          <circle cx="98" cy="158" r="80" fill={`url(#${night})`} />
        </>
      ) : (
        <>
          <rect
            x="8"
            y="8"
            width="240"
            height="240"
            rx="52"
            style={{ fill: "var(--sheet)", stroke: "var(--hairline)" }}
            strokeWidth="2"
          />
          <circle cx="128" cy="128" r="104" fill={`url(#${halo})`} />
          <circle cx="128" cy="128" r="84" fill={`url(#${sun})`} />
          <circle cx="104" cy="152" r="78" fill={`url(#${night})`} />
        </>
      )}
    </svg>
  );
}
