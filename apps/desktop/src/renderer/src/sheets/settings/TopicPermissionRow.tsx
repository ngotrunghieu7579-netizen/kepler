import { useId } from "react";
import { useHostMutation } from "../../data/mutations";
import { useRefreshSettings, useTopicSettings } from "../../data/queries";
import { ReadError, Rows, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { TOPIC_COPY } from "./settings-copy";

/**
 * The user's permission for agents to create and rename topics (topic governance). Only the app
 * can change it: no agent tool writes it.
 */
export function TopicPermissionRow() {
  const settings = useTopicSettings();
  const refresh = useRefreshSettings();
  const setSettings = useHostMutation("setTopicSettings");
  const id = useId();
  return (
    <>
      <ReadError what="the topic setting" queries={[settings]} />
      {settings.data && (
        <Rows>
          <SettingRow
            title={TOPIC_COPY.title}
            titleFor={id}
            hint={TOPIC_COPY.hint}
            help={
              settings.data.agentsMayCreate
                ? "Connected agents can organize sections and apply project blueprints."
                : TOPIC_COPY.off
            }
          >
            <input
              id={id}
              type="checkbox"
              className={styles.check}
              checked={settings.data.agentsMayCreate}
              aria-disabled={setSettings.isPending || undefined}
              onChange={(event) => {
                if (setSettings.isPending) return;
                setSettings.mutate(
                  { agentsMayCreate: event.target.checked },
                  { onSuccess: () => refresh("topicSettings") },
                );
              }}
            />
          </SettingRow>
        </Rows>
      )}
    </>
  );
}
