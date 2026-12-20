import { useQuery, useQueryClient } from "@tanstack/react-query";
import controls from "../../components/controls.module.css";
import { useHostMutation, useLongCall } from "../../data/mutations";
import { rpc } from "../../host";
import { useAppState } from "../../state/app-state";
import { ErrorText, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";

const models = {
  small: {
    name: "DeBERTa v3 small",
    help: "English only. 181 MB download. Allow 8 GB RAM or more. Skips accented text.",
  },
  multi: {
    name: "mDeBERTa v3 base XNLI",
    help: "English and Vietnamese. 355 MB download. 16 GB RAM recommended. Can miss mixed-language conflicts.",
  },
};
export function ConflictSection() {
  const [, dispatch] = useAppState();
  const cache = useQueryClient();
  const refresh = () => void cache.invalidateQueries({ queryKey: ["conflicts"] });
  const state = useQuery({
    queryKey: ["conflicts", "status"],
    queryFn: () => rpc.call("detectorStatus", {}),
    refetchInterval: 3000,
  });
  const select = useLongCall("selectDetector", refresh);
  const cancel = useHostMutation("cancelDetector");
  const status = state.data;
  const running = select.isPending || status?.running;
  const active = status?.model ?? "off";
  const failure = status?.failed || (active !== "off" && !status?.[active]);
  return (
    <Section
      id="conflicts"
      description="Memento flags memories that appear to disagree. You decide which information to keep."
    >
      <ErrorText error={state.error} />
      <Rows>
        <SettingRow
          title="Local contradiction detection"
          help={
            running
              ? "Preparing the selected model. You can leave this page."
              : active === "off"
                ? "Off. Your memories stay on this device."
                : failure
                  ? "Checks paused. Retry to verify the model and restart the scan."
                  : !status?.search
                    ? "Checks paused until the search model is available."
                    : status?.queued
                      ? `Checking memories in the background. ${status.queued} remaining.`
                      : "On. New and edited memories are checked in the background."
          }
        >
          {running ? (
            <button type="button" className={controls.secondary} onClick={() => cancel.mutate({})}>
              Cancel
            </button>
          ) : active !== "off" ? (
            <button
              type="button"
              className={controls.secondary}
              onClick={() => select.mutate({ model: "off" })}
            >
              Turn off
            </button>
          ) : null}
        </SettingRow>
      </Rows>
      <h3 className={styles.subheading}>Detection model</h3>
      <Rows>
        {(["small", "multi"] as const).map((model) => (
          <SettingRow key={model} title={models[model].name} help={models[model].help}>
            {active === model && !failure ? (
              <span className={styles.text}>In use</span>
            ) : (
              <button
                type="button"
                className={controls.secondary}
                disabled={!status?.search || running}
                aria-label={`Use ${models[model].name}`}
                onClick={() => select.mutate({ model })}
              >
                {active === model ? "Retry" : status?.[model] ? "Use model" : "Download and use"}
              </button>
            )}
          </SettingRow>
        ))}
      </Rows>
      <ErrorText error={select.error ?? cancel.error} />
      {status && !status.search && (
        <p className={styles.text}>
          Download the{" "}
          <button
            type="button"
            className={styles.link}
            onClick={() =>
              dispatch({ type: "openSheet", sheet: "settings", target: "search-model" })
            }
          >
            search model
          </button>{" "}
          to find related memories first.
        </p>
      )}
      <p className={styles.text}>
        Model files come from Hugging Face. Memento checks existing memories when you turn detection
        on.
      </p>
    </Section>
  );
}
