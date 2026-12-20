import { useQuery, useQueryClient } from "@tanstack/react-query";
import controls from "../../components/controls.module.css";
import { useHostMutation, useLongCall } from "../../data/mutations";
import { rpc } from "../../host";
import { ErrorText, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";

/**
 * Conflict detection. Memento installs its one detection model by itself (multilingual mDeBERTa v3
 * base XNLI; like the search model, no choice and no download button), so the only setting is on
 * or off. Turn on uses the installed model, or waits for it if it is still downloading.
 */
export function ConflictSection() {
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
  const preparing = select.isPending || status?.running;
  const active = status?.model ?? "off";
  const on = active !== "off";
  const failure = on && (status?.failed || !status?.[active]);
  const help = preparing
    ? "Installing the detection model. You can leave this page."
    : !on
      ? "Off. Turn it on to have new and edited memories checked."
      : failure
        ? "Checks paused. Retry to verify the model and restart the scan."
        : !status?.search
          ? "Checks wait until the search model has finished installing."
          : status?.queued
            ? `Checking memories in the background. ${status.queued} remaining.`
            : "On. New and edited memories are checked in the background.";
  return (
    <Section
      id="conflicts"
      description="Memento flags memories that appear to disagree. You decide which information to keep."
    >
      <ErrorText error={state.error} />
      <Rows>
        <SettingRow title="Local contradiction detection" help={help}>
          {preparing ? (
            select.isPending ? (
              <button
                type="button"
                className={controls.secondary}
                onClick={() => cancel.mutate({})}
              >
                Cancel
              </button>
            ) : null
          ) : failure ? (
            <button
              type="button"
              className={controls.secondary}
              onClick={() => select.mutate({ model: "multi" })}
            >
              Retry
            </button>
          ) : (
            status && (
              <button
                type="button"
                className={controls.secondary}
                onClick={() => select.mutate({ model: on ? "off" : "multi" })}
              >
                {on ? "Turn off" : "Turn on"}
              </button>
            )
          )}
        </SettingRow>
      </Rows>
      <ErrorText error={select.error ?? cancel.error} />
      <p className={styles.text}>
        The detection model is multilingual, tested on English and Vietnamese, and runs on this PC.
        It raises few false alarms but can miss real disagreements. Memento installs it from Hugging
        Face with the search model, and checks existing memories when detection turns on.
      </p>
    </Section>
  );
}
