import type { ProjectRamp } from "@kepler/backend/protocol";
import type { CSSProperties } from "react";
import styles from "./PlanetSwatch.module.css";

/**
 * A planet drawn small: a disc in the project's ramp, lit from the upper left the way the sun
 * lights the space. It is a stand-in; milestone 4 replaces it with the real render. `"sun"` is
 * About me.
 */
export function PlanetSwatch({ ramp, size }: { ramp: ProjectRamp | "sun"; size: number }) {
  return (
    <span
      className={styles.disc}
      data-ramp={ramp}
      style={{ "--size": `${size}px`, ...vars(ramp) } as CSSProperties}
      aria-hidden="true"
    />
  );
}

function vars(ramp: ProjectRamp | "sun"): Record<string, string> {
  if (ramp === "sun") return {};
  return {
    "--light": `var(--ramp-${ramp}-light)`,
    "--mid": `var(--ramp-${ramp}-mid)`,
    "--dark": `var(--ramp-${ramp}-dark)`,
  };
}
