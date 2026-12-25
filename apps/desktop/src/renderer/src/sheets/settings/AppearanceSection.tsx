import controls from "../../components/controls.module.css";
import { modifier } from "../../data/platform";
import {
  changeAppearance,
  MAX_SCALE,
  MIN_SCALE,
  useAppearance,
  zoomBy,
} from "../../theme/appearance";
import css from "./AppearanceSection.module.css";
import { Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";

export function AppearanceSection() {
  const { theme, scale, pointer } = useAppearance();
  return (
    <Section id="appearance">
      <Rows>
        <SettingRow
          title="Interface theme"
          titleFor="interface-theme"
          help="System follows your device’s light or dark mode."
        >
          <select
            className={controls.select}
            id="interface-theme"
            value={theme}
            onChange={(event) =>
              changeAppearance({ theme: event.currentTarget.value as typeof theme })
            }
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">System</option>
          </select>
        </SettingRow>
        <SettingRow
          title="Interface size"
          help={`Hold ${modifier} and scroll to resize menus and text. Press ${modifier === "⌘" ? "⌘0" : "Ctrl+0"} to reset.`}
        >
          <div className={css.zoom}>
            <button
              type="button"
              aria-label="Zoom out"
              disabled={scale <= MIN_SCALE}
              onClick={() => zoomBy(-10)}
            >
              −
            </button>
            <button
              type="button"
              title="Reset to 100%"
              aria-label={`${scale}%, reset to 100%`}
              aria-live="polite"
              onClick={() => changeAppearance({ scale: 100 })}
            >
              {scale}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={scale >= MAX_SCALE}
              onClick={() => zoomBy(10)}
            >
              +
            </button>
          </div>
        </SettingRow>
        <SettingRow
          title="Use pointer cursors"
          titleFor="pointer-cursors"
          help="Show a hand when hovering over buttons and links."
        >
          <input
            className={styles.check}
            id="pointer-cursors"
            type="checkbox"
            role="switch"
            aria-checked={pointer}
            checked={pointer}
            onChange={(event) => changeAppearance({ pointer: event.currentTarget.checked })}
          />
        </SettingRow>
      </Rows>
    </Section>
  );
}
