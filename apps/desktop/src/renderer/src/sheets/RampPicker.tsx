import type { ProjectRamp } from "@kepler/backend/protocol";
import { useId } from "react";
import controls from "../components/controls.module.css";
import { RAMP_NAMES } from "../theme/tokens";
import { PlanetSwatch } from "./PlanetSwatch";
import styles from "./RampPicker.module.css";

/** How each ramp is said aloud and shown: the stored name, in words. */
export const RAMP_LABEL: Record<ProjectRamp, string> = {
  "slate-blue": "Slate blue",
  sage: "Sage",
  mauve: "Mauve",
  "steel-teal": "Steel teal",
  "dusty-rose": "Dusty rose",
  iris: "Iris",
  "deep-ocean": "Deep ocean",
  plum: "Plum",
  moss: "Moss",
  glacier: "Glacier",
};

/**
 * The ten project ramps as small planets, one choice among them. They are native radio
 * buttons, so the arrow keys move the choice. `value` null means nothing is chosen yet.
 */
export function RampPicker({
  value,
  onChange,
  label = "Ramp",
}: {
  value: ProjectRamp | null;
  onChange(ramp: ProjectRamp): void;
  label?: string;
}) {
  const name = useId();
  return (
    <div className={styles.picker} role="radiogroup" aria-label={label}>
      {RAMP_NAMES.map((ramp) => (
        <label key={ramp} className={styles.choice} title={RAMP_LABEL[ramp]}>
          <input
            type="radio"
            className={controls.hidden}
            name={name}
            value={ramp}
            checked={value === ramp}
            onChange={() => onChange(ramp)}
          />
          <PlanetSwatch ramp={ramp} size={26} />
          <span className={controls.hidden}>{RAMP_LABEL[ramp]}</span>
        </label>
      ))}
      <span className={styles.name} aria-hidden="true">
        {value ? RAMP_LABEL[value] : ""}
      </span>
    </div>
  );
}
