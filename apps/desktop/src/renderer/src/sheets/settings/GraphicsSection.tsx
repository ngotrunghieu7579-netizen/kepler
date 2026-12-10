import { useEffect, useState } from "react";
import { quality, useQuality } from "../../space/quality-store";
import { useAppState } from "../../state/app-state";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";

/** The space's quality tiers (space spec §11). The space reads the setting; it is only stored here. */
const TIERS: { value: GraphicsQuality; label: string; draws: string }[] = [
  {
    value: "auto",
    label: "Auto",
    draws:
      "Picks a tier from how smoothly the space draws, and steps down if it starts to stutter.",
  },
  {
    value: "high",
    label: "High",
    draws: "Full sharpness on high-resolution screens and the finest moon detail.",
  },
  {
    value: "balanced",
    label: "Balanced",
    draws: "A little less sharpness and lighter moon detail.",
  },
  {
    value: "low",
    label: "Low",
    draws: "Plain resolution and lighter moon detail. Good for a laptop on battery.",
  },
];

export function GraphicsSection() {
  const [{ webgl }] = useAppState();
  const { setting, picked } = useQuality();
  const [error, setError] = useState<unknown>(null);

  // Fresh each time Settings opens, like the other sections.
  useEffect(() => {
    void quality.load();
  }, []);

  const choose = (value: GraphicsQuality) => {
    setError(null);
    window.kepler
      .setGraphicsQuality(value)
      // The space reads the store, so the pick is in effect the moment it is saved.
      .then(() => quality.setSetting(value))
      .catch(setError);
  };

  const current = TIERS.find((t) => t.value === setting);

  const auto = TIERS.find((t) => t.value === picked)?.label;

  return (
    <Section id="graphics">
      <p className={styles.lead}>How the space is drawn on this PC.</p>
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <p className={styles.rowLabel}>Quality</p>
            <p className={styles.rowHelp}>
              {webgl
                ? current?.draws
                : "3D isn't available on this PC, so Kepler shows the List instead of the space."}
            </p>
          </div>
          <fieldset className={styles.segmented} aria-label="Graphics quality" disabled={!webgl}>
            {TIERS.map((t) => (
              <label key={t.value} className={styles.option}>
                <input
                  type="radio"
                  name="graphics-quality"
                  value={t.value}
                  checked={setting === t.value}
                  onChange={() => choose(t.value)}
                />
                <span>{t.label}</span>
              </label>
            ))}
          </fieldset>
        </div>
        {webgl && setting === "auto" && (
          <div className={styles.row}>
            <div className={styles.rowText}>
              <p className={styles.rowLabel}>Drawing now</p>
              <p className={styles.rowHelp}>The tier Auto picked for this PC.</p>
            </div>
            <span className={styles.rowValue} role="status">
              Auto is using {auto}.
            </span>
          </div>
        )}
      </div>
      <ErrorText error={error} />
    </Section>
  );
}
