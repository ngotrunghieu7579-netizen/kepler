import {
  ActivityIcon,
  CodeIcon,
  SearchIcon,
  SkillsIcon,
  SortedIcon,
  SummariesIcon,
  UpdateIcon,
} from "../../components/icons";
import { useAiSettings, useOutboundLog } from "../../data/queries";
import { ErrorText, formatWhen, MoreOptions, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { COMPANY, OUTBOUND_COPY } from "./settings-copy";

const RECENT = 10;

/**
 * Everything that ever goes over the network, one row each, and the last calls from the network
 * log. The log's lines are the back end's own wording, so they sit under a quiet row that opens in
 * place instead of on the page.
 */
export function OutboundSection() {
  const log = useOutboundLog(RECENT);
  const entries = log.data ?? [];
  const settings = useAiSettings();
  const ai = settings.data;
  const company = ai ? COMPANY[ai.provider] : "the AI you chose";

  return (
    <Section
      id="outbound"
      description="Review when Memento contacts another service and which data it sends."
    >
      <Rows>
        <SettingRow
          icon={<SummariesIcon />}
          title={OUTBOUND_COPY.summaries.title}
          help={OUTBOUND_COPY.summaries.help(company)}
        />
        <SettingRow
          icon={<SortedIcon />}
          title={OUTBOUND_COPY.upkeep.title}
          // "Off" is a promise: it is made only once the settings say so.
          help={
            !ai
              ? OUTBOUND_COPY.upkeep.unknown
              : ai.upkeep
                ? OUTBOUND_COPY.upkeep.on(company)
                : OUTBOUND_COPY.upkeep.off
          }
        />
        <SettingRow
          icon={<SkillsIcon />}
          title={OUTBOUND_COPY.skills.title}
          help={OUTBOUND_COPY.skills.help(company)}
        />
        <SettingRow
          icon={<SearchIcon />}
          title={OUTBOUND_COPY.model.title}
          help={OUTBOUND_COPY.model.help}
        />
      </Rows>
      <h3 className={styles.subheading}>Updates and integrations</h3>
      <Rows>
        <SettingRow
          icon={<UpdateIcon />}
          title={OUTBOUND_COPY.updates.title}
          help={OUTBOUND_COPY.updates.help}
        />
        <SettingRow
          icon={<CodeIcon />}
          title={OUTBOUND_COPY.handoffs.title}
          help={OUTBOUND_COPY.handoffs.help}
        />
        <SettingRow
          icon={<ActivityIcon />}
          title={OUTBOUND_COPY.usage.title}
          help={OUTBOUND_COPY.usage.help}
        />
      </Rows>
      <MoreOptions
        title={OUTBOUND_COPY.recentTitle}
        lazy
        help={log.isSuccess && entries.length === 0 ? OUTBOUND_COPY.nothing : undefined}
      >
        {entries.length > 0 && (
          <ul className={`${styles.listInside} ${styles.outbound}`}>
            {entries.map((e, i) => (
              // Two lines can share a time and text; their place in the log tells them apart.
              // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows at the top
              <li key={`${e.time}-${i}`}>
                <span className={styles.when}>{formatWhen(e.time)}</span>
                <span className={styles.what}>{e.text}</span>
              </li>
            ))}
          </ul>
        )}
      </MoreOptions>
      <ErrorText error={settings.error ?? log.error} />
    </Section>
  );
}
